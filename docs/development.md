# 开发、调试与发布

> 定位：从源码到装进 profile 生效的完整流程。

## 源码结构

纯 loader 插件，无构建步骤：宿主半边是原生 ESM，浏览器半边是手写的单文件 bundle（`lib/client.js`，由 DSH 前端的 `window.__ModuleLoader__.load({id, factory})` 约定直接加载，不经打包器）。

| 文件 | 职责 |
| --- | --- |
| `lib/index.js` | 插件入口：`name` / `inject` 声明、引擎装配、`ctx.inject(['fs'])` 接管时序、工具与路由注册、系统提示公告 |
| `lib/engine.js` | SSH 引擎：按别名维护持久连接与 SFTP 通道、连接池、空闲回收、`exec` 远端命令（win 主机有 bash 时经 `"bash" -s` + stdin 喂 POSIX 脚本）；`remoteDialect` / `loginDialect` / `remoteBash` 方言与 bash 解析（按连接缓存）；`withDraftSftp` 草稿探测（一次性连接、不进池、TOFU 只验证不落盘） |
| `lib/remote-fs.js` | SFTP 文件系统后端：实现 `ctx.fs` 的远端方法（stat / 读写 / 列目录 / 原子写 / 流式读 / 变更监视等），`FsError` 语义与本地后端对齐；变更监视优先 `inotifywait` 推送，无则轮询 |
| `lib/protocol.js` | `ssh://` 路径：解析、规范化、`file:` URI、前缀判定、basename / dirname |
| `lib/patch-fs.js` | `ctx.fs` 接管：把远端方法装到部署已有的后端实例上，其余方法原样转发 |
| `lib/patch-shell.js` | `ctx.shell` 接管：`workdir` 为 `ssh://` 的 spec 改在远端执行（复用引擎连接），其余原样转发给本地执行器；实现 seam 的 handle 契约（`done` / `result` / `observed` / `kill` / `onExpiry` / `signal`）；win 主机有 bash 时 POSIX 脚本经 `"bash" -s` + stdin 喂入（stdin 载荷 SFTP 暂存重定向），无 bash 维持原状 |
| `lib/patch-subprocess.js` | `ctx.subprocess` 接管：`cwd` 为 `ssh://` 的 spawn 在远端执行（rg/git 白名单、POSIX 脚本组装、win 主机 bash 化时 `"bash" -s` + stdin 喂脚本、stdin 载荷 SFTP 暂存重定向、seam handle 契约、TERM→KILL 阶梯）；scratch 镜像注册表（env 改写 + 远端 `mkdir -p`），供 fs 桥的 `rm`/`copyFile` 联动 |
| `lib/patch-terminal.js` | 终端接管：会话工作区是 `ssh://` 时把 PTY 开在远端；受停用围栏约束 |
| `lib/fs-shim.js` | 内建桥接：`node:fs/promises` 的 `mkdir`/`stat`/`lstat`/`realpath`/`readdir`/`copyFile`/`open`/`rm` 与 `node:path` 的 `isAbsolute`/`resolve`/`join`/`relative` 对 `ssh://` 拼写单独处理（含 `syncBuiltinESMExports`）；变更追踪的 SFTP 读句柄与 scratch 镜像落盘/联动，`readdir` 服务 `@` 补全 |
| `lib/hosts.js` | 主机解析：存储优先、`~/.ssh/config` 回退、行渲染 |
| `lib/secrets.js` | 凭据存储：密码 / 私钥口令的读写与清除，与 `hosts` 分区分离 |
| `lib/forward.js` | 端口转发引擎：listener 与 `forwardOut` 隧道的建立 / 拆除、按主机拆除（`closeForAlias`）、`holds` 引用计数 |
| `lib/forward-persist.js` | 已存映射：**意图**（`enabled`）与**事实**（`live`）分离、启动时自动开启、`closeById` / `closeAlias` 两条断开路径（后者逐条走前者） |
| `lib/transfer.js` | 文件传输：本机 ↔ 远端的流式 SFTP 拷贝与目录树上传（原子发布） |
| `lib/store.js` | `$DSH_HOME/dsh-ssh.json` 存储：校验、合并（保留未知字段）、原子写 |
| `lib/routes.js` | 浏览器半边的 39 条 HTTP 路由（hosts / save / default-path / delete / forget-key / disconnect / test / probe / ls / status / mount / unmount / enable / agent-prompts ×5 / skill / niubash status + init + cancel / injected / floating ×5 / forward / unforward / forward-save / toggle / delete / remember / forward-probe / settings / transfer / download / upload）；引擎错误的 `routeErrorPayload` 把结构化主机密钥拒绝（`code` + `mismatch` 双指纹）随错误体透传 |
| `lib/access-policy.js` | 浏览器路由的 LAN 开关：`allowLan` 三态（显式 true/false 优先，缺省跟随 `webserver.host === '0.0.0.0'`）；`resolveAllowedHosts` 同款纯函数：`allowedHosts` 显式数组优先，未配置时继承启动参数 `--trusted-host` 的受信任域名（`ctx.webStartup.trustedHosts`）。纯函数、无宿主依赖，所以「忘了写开关」这个最常见的部署状态能被测试直接执行，而不是只能靠一台真机撞上 403 |
| `lib/shell.js` | 远端持久 shell 会话：`cd` / 导出变量 / 后台任务跨调用保留 |
| `lib/tools.js` | 11 个 `ssh_workspace_*` Agent 工具（schema / 渲染 / 执行） |
| `lib/win-bash.js` | Windows 主机 bash 解析：候选清单（Git / scoop / chocolatey / MSYS2，env 占位符远端展开）、Niubash 三级默认放置探测（项目根 / 用户目录 / 旧部署根，`manifest.json` + bash.exe 都在才算）、`where bash` 探测脚本与解析、WSL 启动器排除、`--version` 实测、`bashCwdOf` 盘符拼写、provisioned 载荷的 PATH 前缀；探测命中 Niubash 放置时写入引擎 presence 缓存（注入门控用） |
| `lib/bash-payload.js` | 钉版 bash 载荷与部署器：pin 优先读包内 `runtime/niubash/manifest.json`（打包期生成），缺失回退内置 v1.5.0 常量；载荷来源 `payloadPath` → 包内暂存归档（digest 一致时离线可用）→ 在线下载；下载或本机副本 → 摘要校验 → node zlib+tar 本机解包 → SFTP 整树上传（stage + rename 发布）→ 远端 `--version` 完整性确认 → 回执 `.provisioned.json` + manifest 副本 → 记入主机条目（含 placement / releaseTag）；支持 `installRoot` / `placement` 决定目标根（Niubash 三级放置） |
| `lib/guidance.js` | 注入文本单一来源：`SSH_WORKSPACE_GUIDANCE` 公告全文、Niubash 使用要点段（ops 风格改写）、`sshGuidanceForCwd` 状态门控（会话 cwd → 主机别名 → 条目记录 / presence 缓存，未命中一个字节不加）；`/injected` 路由与面板展示页读同一份 |
| `scripts/stage-niubash.mjs` | 打包期载荷暂存（npm `prepack` / `npm run stage:niubash`）：GitHub 最新 release → win-x64 资产 → 摘要校验 → 形状发现（prefix / bash.exe 相对路径与摘要）→ `runtime/niubash/` + `manifest.json`；幂等、`--dry-run` 绝不联网、`NIUBASH_ARCHIVE` 指本地归档、缺载荷时真实打包明确报错 |
| `lib/local-exec-skill.js` | 自动注入技能 `local-exec`：经宿主 `skills.register` 注册进模型技能目录（`source: 'runtime'`、`userInvocable: false` 不进输入框技能菜单），正文讲清「workdir 决定命令落点」的路由规则、通道辨析、围栏与端口转发；skills 服务缺失只告警跳过，注册结论写入共享 sink 供 `/skill` 路由与面板展示 |
| `lib/peers.js` | 依赖定位与加载：本包 `node_modules` → `DSH_PEER_ROOT` → 各 profile → 部署自带树 |
| `lib/diagnostics.js` | 面向用户的诊断环形缓冲（固定 40 条）：连接 / 连接失败 / 断连 / 重连 / 降级 / 上游补丁结论。宿主无 console exporter 且 `debug` 被默认级别丢弃，所以这些信息只能从这里经由 status 工具与面板路由呈现 |
| `lib/client.js` | 浏览器半边：面板、添加工作区流程、标记装饰、全部样式与中英文案 |
| `lib/patch-projection.js` | **上游临时补丁**（`UPSTREAM-1`）：把 `workingDirectory` 投影单元的 schema 放宽到接受 `ssh://`。上游修好后自动停止生效并报出六态结论，见 [upstream-workarounds.md](./upstream-workarounds.md) 与 [upstream-workaround-pattern.md](./upstream-workaround-pattern.md) |

## 上游临时补丁

有些改动不是「插件在这个接缝上接管」，而是「绕开宿主自身的缺陷」。两者的生命周期不同：
接管随插件存在，绕开随宿主升级失去意义。后者一律登记在
[upstream-workarounds.md](./upstream-workarounds.md)，并且必须满足三条：

1. **可 grep 的稳定 id**（`UPSTREAM-<n>-<package>-<subject>`），出现在代码框注、文档与 CHANGELOG；
2. **自动退役**：宿主修好后补丁自己不再生效，并把结论送到一个**人能看到的地方**——靠「探测宿主的
   行为」而不是「比对版本号」，因为版本号在 patch 级别不可靠，而行为是合同；
3. **测试信号**：对应套件在宿主修好的那次升级上变红，且变红的语义是「删掉我」而不是「回归」。

第 2 条里的「人能看到的地方」有讲究：**不是 `ctx.logger`**。本部署没有 console exporter，
`info` 进一个无人读取的环形缓冲，`debug` 低于所有默认级别。所以补丁的结论走
`engine.noteUpstreamWorkaround()` → `ssh_workspace_status` 的 `upstreamWorkarounds` 字段，
以及一条 `upstream` 事件。同理，探测结论是**六态状态而不是布尔**：
"探不到宿主" 与 "宿主仍然是坏的" 必须能分开，否则补丁静默失效时没有任何信号。

第 3 条最容易被写反。`tests/projection-real-smoke.mjs` 的第一节断言「缺陷仍然存在」，
就是在替这条规则站岗：它红的那天，正确的动作是删代码，不是修测试。为此那条断言的失败信息
**自带五步删除清单**（`DELETE_THE_WORKAROUND`）——看到红的人不一定是读过文件头注释的人。

完整的方法论（适用判定、七件套、四条反模式、成本边界）见
[upstream-workaround-pattern.md](./upstream-workaround-pattern.md)。

用一个环境变量可以在不装新版本的情况下验证某条补丁是否仍承重：

```
DSH_SSH_WORKSPACE_DISABLE_UPSTREAM_WORKAROUNDS=1
```

它只跳过上游 workaround，不影响插件的任何其它接管。

## 依赖解析

`ssh2` 是本包的直接依赖（随 `npm install` 安装）；`@deepseek-ai/cordis`、`@deepseek-ai/dsh-fs`、`@deepseek-ai/dsh-tools` 声明为 peer，插件运行时由 `lib/peers.js` 按以下顺序定位（每处先找 `node_modules/<pkg>`，再直接按包名 require；结果按目录记忆化）：

1. 本包自身依赖树（总是先试，覆盖一切其它来源）；
2. 环境变量 `DSH_PEER_ROOT`（支持多路径，以 PATH 分隔符分隔）；
3. `DSH_PROFILE_DIR`（profile 目录）/ `DSH_PROFILE`（profile 名）；
4. `$DSH_HOME/profiles/<name>/node_modules`，profile 名依次取 `desktop`、`default`、`web`；
5. 应用内回退：`process.resourcesPath` 与 `process.execPath` 下的 `resources/app.asar/dsh/node_modules`、`resources/app/dsh/node_modules` 等，兼容 Electron 打包布局。

上面的顺序只适用于**被 `requirePeer` 加载的那三个 peer**。三点补充：

- 四个 peer 必须同时标 `peerDependenciesMeta.<name>.optional: true`，否则 npm 7+ 会自动把它们下载成一份私有宿主副本（实测见 `peers-smoke` 一行）。
- `@deepseek-ai/dsh` **不被 `requirePeer` 加载**（本包运行期从不 `require` 它），它保留的理由是 npm 依赖语义与宿主的第二个消费方：标 `optional` 防止 npm 7+ 自动装出一份私有宿主副本；宿主 `routeLinked` 的 `readPeerNames` 仍按清单的 peer 列表决定 linked 安装路由到宿主哪一份依赖。**版本门禁不再走它**：清单已有顶层 `engines.dsh`（`>=0.2.0-rc.1`），宿主 `app-boot` 的 `unmetRequirements` 看到顶层 `engines.dsh` 就让它**单独决定**（`semver.satisfies` + `includePrerelease`），peer 不参与版本判定——所以删掉 peer 不会失去版本门禁，但会失去上面两条；反过来，版本支持声明的唯一位置就是顶层 `engines.dsh`。
- **维护约定：DSH 升级时同步评估 `engines.dsh` 支持范围**。范围是向上开放的 `>=` 下限，本意是多版本支持（0.2.0-rc.1、0.2.1、0.2.2-rc.5 都在覆盖内；**2026-12-10 增加 0.2.2-rc.5 支持，已标注适配**——宿主当日升级到 0.2.2-rc.5，本插件同日完成兼容性核对，见下节）：新版本落在范围内就无需改动；确需收窄（比如依赖了更高版本才有的宿主能力）时只抬高下限、保持开放形态，**不要写成单版本钉死**，并同步 `peers-smoke` 的多版本断言与两份 README 的 DSH 徽标。`peers-smoke` 会用「范围必须同时覆盖原下限 / 历史稳定版 / 当前运行版本」和「单版本钉死必然丢掉其余受支持版本」两头来守这条约定。
- `@deepseek-ai/cordis` 只在 JSDoc 的 `import('@deepseek-ai/cordis').Context` 里出现（`ctx` 是参数传进来的），保留它是为了类型提示；它不以 `dsh-` 前缀开头，本来就不参与上面那道版本门禁。

### DSH 0.2.2-rc.5 兼容性核对（2026-12-10）

对照 0.2.2-rc.5 的 `docs/` 与源码逐面核对后的结论与遗留，供下次升级对照：

- **未变（无需动作）**：`client.inject` 的 5 个 `@deepseek-ai/dsh-client-*` 模块（locale / ui-renderer / ui-sidebar / ui-layout / ui-workspace，均 0.2.2-rc.5）与 `dsh.client` 清单装载契约；`locale.register/bind`、`slots.inject/register`、`remote.directoryPicker.pick`、`__DSH_DIRECTORY_PICKER__`、全部在用槽位名（`sidebar.panellist` / `main` / `sidebar.right.tab.files.actions` / `shell.overlay` / `conversation.hero.workspace.directoryFlow` / `sidebar.workspaces.directoryFlow`）；`cordis.patch.yml` 的 `- insert` 行与 `dsh.bundle.patch` 层序；`dsh-fs` 导出面、`dsh-tools` `defineTool`/`tools.register`、`shell`/`subprocess`（含 `spawnTerminal`）spec 形状、`webServer.register`/`WebRoute`/`webServer.host`、`workspaceRegistry.list`、`systemPrompt.section` 与 assembly 的 `agent.session.header.cwd`、`skills.register` 与 `'runtime'` 来源、`sessionProjections.register` 的 `workingDirectory` 单元（放宽补丁照常生效；上游 `refine(isAbsolute)` 缺陷在 rc.5 仍在）；版本门禁 `engines.dsh`（`semver.satisfies` + `includePrerelease`，存在即单独决定）与 `readPeerNames`/`routeLinked`。
- **已修复（升级暴露的「已坏」，本轮修掉）**：`apply_patch` 工具（0.2.0-rc.2 之后新增）使用的 `ctx.fs.patchText` / `deleteFile` / `moveFile` 三个接缝此前未被远端半边接管，远端工作区上这三个操作会落进本机后端报错——已在 `patch-fs.js` 接管清单与 `remote-fs.js` 路由补齐（hunk 匹配器 `@deepseek-ai/dsh-fs-patch` 惰性加载，保住旧宿主兼容）；顺带修掉 `editText` 版本守卫误比意图信封（应为 `{version}` 字段）的存量缺陷。见 CHANGELOG 的「修复」节与 `tests/fs-apply-ops-smoke.mjs`。
- **存疑（行为面新增，无需改动，留观即可）**：① ui-workspace 新增第三个目录流槽位 `workspace.picker.directoryFlow`（`workspace.picker` 工厂产出物的「添加工作区…」入口）——本插件只遮蔽 hero 与 sidebar 两个既有槽位；该新槽位空缺时工厂入口本就不显示「添加工作区…」（按设计），官方 hero / 侧栏入口仍由本插件接管，远程选项不会丢；若日后官方界面改走工厂入口，需要把同名 occupant 补进第三个槽位。② v0.2.2-alpha.2 起 `fs` 观察策略面（`fs/observed`、写/改/删意图瀑布）默认关闭但可被启用——启用后守卫意图会真实到达远端半边，本轮已按 `{version}` 契约实现，建议在启用策略的部署上做一次远端写/改/删实测。

profile 安装（`pnpm install`）会让第 1 步命中 profile 内的解析链；直接从源码检出处加载时，依赖不在本包树下，需显式给 `DSH_PEER_ROOT` 指向加载器的 `node_modules`。

## 调试

两个半边都无编译步骤，"改完即所测"：

- **宿主半边**（`lib/*.js`，除 client）与 `client.js` 的**样式/文案**：改动进入已安装位置后重启 DSH 生效。调试源码检出的宿主半边可用 DSH 自带的 Electron 运行时：以 `ELECTRON_RUN_AS_NODE=1` 运行宿主源码脚本，并设 `DSH_PEER_ROOT` 指向 DSH 安装目录的 `node_modules`（参考 [architecture.md](./architecture.md) 的「peer 解析」顺序）。
- **浏览器半边**：`client.js` 由 DSH 前端按单文件包加载，改动需重装进 profile 并重启 DSH，再重载页面；文件头注释里写明其加载协议，无独立构建管线。

### 日志与诊断

**先说一个反直觉的事实**：这个部署里 `ctx.logger.debug(...)` 是**不可观测的**，不要用它做诊断。

- 宿主没有安装任何 console exporter；
- `ctx.logger` 的消息进的是一个环形缓冲（`LoggerService.buffer`），而全仓**没有任何读取它的地方**；
- `debug` 的级别是 3，所有 exporter 的默认级别是 1，所以它在进入那个缓冲之前就被丢弃了。

也就是说，写一行 `debug()` 在 review 里像"加了日志"，实际效果与写一行注释等价。`info` / `warn` / `error` 比 `debug` 好一点（能进缓冲），但同样没有出口——除了启动失败时 `app-boot` 会把 warn/error 附在 `StartupError` 上。

**真正能被用户看到的是两处**：

| 出口 | 内容 |
| --- | --- |
| `ssh_workspace_status` 工具 | 挂载、连接、转发、持久 shell，以及最近的 `events`（连接 / 断连 / 重连 / 降级） |
| 面板的 status 路由（`/api/dsh-ssh-workspace/status`） | 同上，供浏览器半边使用 |

这些事件记在 `lib/diagnostics.js`：一个固定容量（40 条）的环形缓冲，由引擎在状态转换处写入。要加新的诊断信息，往这里记，而不是 `logger.debug`。容量有上限是有意的——长期开着的会话会反复重连，无界的日志就是 Host 进程里的内存泄漏。

`ctx.logger` 仍然用于启动期的一次性信息（例如"注册了 N 条路由"），那些是给人看的、且只在启动时出现一次。

面向模型的能力公告见 `lib/index.js` 的 `SSH_WORKSPACE_GUIDANCE`；随会话自动注册进模型技能目录的 `local-exec` 技能（workdir 路由判定）见 `lib/local-exec-skill.js`，注册结论经 `/skill` 路由在面板展示。

## 冒烟测试与 CI

`tests/` 下是一组按依赖分层的冒烟套件；`npm test`（即 `node tests/run.mjs`）依次以子进程运行
全部套件（也可 `node tests/run.mjs live acceptance` 只跑指定套件）。共 54 个套件，
断言数按套件打印的 `PASS` 行数计（下表数字为裸检出实测；`DSH_CORE_ROOT` /
`DSH_WS_TEST_ALIAS` 未设置时 6 个套件整体 SKIP——`projection-real`、`lifecycle`、
`boot`、`tool-schemas`、`live`、`acceptance`；`boot` 本身仍在运行并贡献断言，
另有 3 条 SKIP 行来自它内部需要真实主机的远端检查）。下表的项数不要与末尾
`=== N passed` 那行相加——`locale-register` 与 `secrets` 的收尾格式不同。

| 套件 | 前置 | 项数 | 覆盖 |
| --- | --- | --- | --- |
| `protocol-smoke` | 无 | 27 | `ssh://` 语法、规范化、前缀判定、basename / dirname、`file:` URI |
| `peers-smoke` | 无 | 24 | 依赖声明本身：宿主包必须是 `peerDependencies`（不能是普通依赖），且每个都标 `peerDependenciesMeta.<name>.optional`——否则 npm 7+ 会把它们装成一份私有宿主副本，正是「服务实例分裂」的来源；meta 表不得出现非 peer 项；`ssh2` 必须留在 `dependencies`；真实解析路径可用且按名记忆化，缺失时错误信息点名 specifier 并列出搜过的根。**失败文案按角色分流**：缺宿主 peer 与缺本包自己的依赖是两种不同的修复，前者归宿主、后者归装本包的包管理器，因此 `requirePeer` 收 `kind` 参数，且 `engine.js` 加载 `ssh2` 时必须传 `'dependency'`——否则用户会被引去查 `peerDependencies`，那里没有错也没有修法。**DSH 版本支持声明也在这里钉住**：顶层 `engines.dsh`（`>=0.2.0-rc.1`）存在且为非空字符串、是向上开放的 `>=` 下限；本仓没有 semver 依赖，套件自实现只认 `>=X` / 裸版本两种形态的小比较器（宿主门禁用 `semver.satisfies` + `includePrerelease`），并以其证明范围同时覆盖 `0.2.0-rc.1`（原下限）/ `0.2.1`（历史稳定版）/ `0.2.2-rc.5`（本机实测的运行版本），且单版本钉死必然丢掉其余受支持版本——范围只能加宽不能收窄。peer 声明仍是宿主读取的数据，但不再做版本门禁：顶层 `engines.dsh` 存在时由它单独决定，peer 列表由 `routeLinked` 的 `readPeerNames` 决定 linked 安装路由到宿主哪一份依赖 |
| `peer-mode-smoke` | 无 | 24 | 检测器本身。它是所有 peer 套件的信任根，答错时没有别的套件会发现，所以用四态合成树单独驱动：生成根必须整棵报 `stub` 且每个包都带 `__dshStub`（漏标的 stub 会被当成 REAL，比没有 stub 更糟）；真包与替身并存必须报 `mixed` 而非 `real`（旧检测器只看 `dsh-fs`，随后套件在没看过的那个 stub 上崩）；**解析到但加载抛错必须是 `broken` 并保留解析路径与错误**（旧代码把它报成「没装」，把人引向一次改变不了任何东西的安装）；`absent` 真的缺席；只查套件声明的包（缺无关 peer 不得连带跳过）；端到端两种结局——装坏的树让套件 **FAIL(1)** 且打印真实原因、stub 树 SKIP(0)，两者都不得执行到断言；未设置 `DSH_CORE_ROOT` 报 `absent` |
| `diagnostics-smoke` | 无 | 36 | 面向用户的诊断环形缓冲：条目字段与毫秒时间戳、无别名时不写空字段、**容量上限丢最旧留最新**（含"恰好等于容量"的边界）、`list()` 交出副本因而调用方改不动历史、`list(n)` 取最新 n 条、`clear()`、记录永不抛（循环引用 / Symbol / 非法 kind / 坏容量都不得让被观测的操作失败）、kind 词表封闭且覆盖连接 / 断连 / 重连 / 降级 / 转发。还钉住上游补丁结论必须一路送到状态面（引擎字段 + 事件 + 两个 status 出口 + `index.js` 的接线），因为"算出来了但没人接手"正是这轮修掉的缺陷形态。最后三条钉住"为什么要这个模块"：引擎必须往这里记连接事件，且不得改用 `logger.debug`——本宿主没有 console exporter、`debug` 级别低于所有 exporter 默认级别，写进去等于没写 |
| `client-shape-smoke` | 无 | 139 | package.json 的 `dsh.client` / `exports` / `files`、bundle 装载约定、`node --check` 解析、停用工作区的会话收集行为、悬停提示文案、**对话框滚动契约**（dialog 裁切、body 可滚且 `min-height:0`、footer 不压缩、HostEditor / NiubashDialog 的标题 + body + footer 结构）与 **Niubash 后台任务接线**（关闭不取消、只有 running 才轮询且单请求、settle 到 toast + 刷新、面板轻量轮询的门禁与主机卡片 chip） |
| `backdrop-dismiss-smoke` | 无 | 38 | 对话框遮罩的关闭判据：按下与松开都必须落在遮罩（拖选文字松开在遮罩不得关闭）、主键-only（副键 / 中键只弹菜单）、触屏 `pointerup` 报 `button: -1` 仍可关闭、按下出窗松手不留残留标志、各对话框的忙碌门禁（**Niubash 弹窗例外：运行中也必须可关，关闭不取消**）、源码接线不得退回 `onClick` |
| `projection-relax-smoke` | 无 | 66 | `UPSTREAM-1` 上游补丁的逻辑层：放宽后 `ssh://` 通过而空串 / 相对路径仍被拒、`null` 照旧、其它投影单元不动、`register` 包装覆盖两种加载顺序、幂等、卸载只摘包装不动 schema、**退役探测三种结局**（`upstreamFixed` 不打补丁 / 生产顺序就地放宽 / 未注册时挂包装）与 `DSH_SSH_WORKSPACE_DISABLE_UPSTREAM_WORKAROUNDS` 的跳过语义 |
| `tree-transfer-smoke` | 无 | 40 | 目录树上传、原子发布、递归与失败路径 |
| `insert-once-smoke` | 无 | 18 | 拖入文件的 chip 只插入一次（HMR 重复插入的回归） |
| `locale-register-smoke` | 无 | 83 | 中英词典注册、重复注册不污染、`translate` 回落 |
| `detach-smoke` | 无 | 73 | 停用清单读写与脏数据退化、路径包含判定、`ctx.fs` 十个方法逐个断言被拒、重新启用两条路径、shell / terminal 拒绝且不拨号、工作区外照常可用、跨分区写入隔离、启用不得经过围栏探测、**沙箱模式围栏（`read-only` 拒写且不拨号）、三个围栏错误码的可分性、`/tmp` 对写围栏可达而对停用 / 探针仍按原始挂载根** |
| `probe-smoke` | 无 | 21 | 内建桥三条身份探针无活连接时不拨号、挂载根外必须 `ENOENT`、有连接时取真实属性、broken 记录不算连接（直接数 `withSftp` / `acquire` 次数） |
| `phase6-smoke` | 无（有真框架时更全） | 36 | 失败与规模路径的回归：断连 close 不误判完成、rename 回退不误删目标、`listDir` 无 N+1 stat、`StreamTail` join 缓存 |
| `store-lock-smoke` | 无 | 15 | 主机存储的跨进程写锁：互斥与降级、死锁接管、并发 `mutateHosts` 不丢条目、`save()` 的替换语义 |
| `transfer-smoke` | 无 | 38 | 单文件传输的流式拷贝、原子替换、失败清理、`ssh_workspace_transfer` 的模式门禁（上传被拒 / 下载放行 / 无策略服务 / 策略解析失败 / **读不懂的模式也拒**）、**上传的范围判定**（会话工作区内放行 / 工作区外拒绝 / `danger-full-access` 放行）与**上传的可达性围栏**（挂载根外拒绝且不落一字节 / 父目录 symlink 逃逸拒绝 / 服务内放行 / `/tmp` 放行 / 工具把 `router.roots` 真正传下去） |
| `fs-apply-ops-smoke` | `DSH_CORE_ROOT`（纯桩即可；hunk 应用类断言另需真实 `@deepseek-ai/dsh-fs-patch`，桩根下自动跳过这 7 项） | 34 | `apply_patch` 的三个 `ctx.fs` 接缝在远端半边的接管与语义：接管清单安装 / 卸载、旧宿主（无三接缝的基座）可装且本地调用如实报缺、远端目标走 SFTP；`patchText`（hunk 应用与发布、CRLF 还原、`{version}` 守卫、`FS_STALE_VERSION`/`FS_PATCH_MISMATCH`/`FS_NOT_REGULAR_FILE`）；`deleteFile`（LF 基准、守卫、目录拒绝、二进制 `before:null`）；`moveFile`（create/update、同目标 `FS_SAME_TARGET`、跨世界 `FS_IO_ERROR`、源过期、`createIfAbsent` 占用 `FS_NOT_OBSERVED`、源删除失败回报 `sourceDeleted:false` 且目的地保持发布、hunk 带入）；`editText` 守卫读 `{version}` 字段（信封误比的正反两向） |
| `mode-gate-smoke` | 无 | 115 | 远端写入的沙箱模式门禁：`sessionPolicyOf` 的三个解析结果与「解析失败 ≠ 用户选了 read-only」的文案可分性、六条命令 / 终端路径的放行与拒绝、**拒绝时未触达主机**（直接数 `exec` / `acquire` / `openChannel`）、持久 shell 的 `close` 例外、终端开 PTY 与逐次写入两道门禁、控制字节例外、`workspace-write` 收窄到会话工作区（会话内 / 兄弟根 / 跨主机根 / `..` 拼写 / 本地 root 不参与比较）、**主机 `/tmp` 在范围内的同一主机上放行、换主机不跟**、**读不懂的模式在写入与命令两面都拒**、路由层真的读这份判定、公告与实际一致 |
| `skill-local-exec-smoke` | 无 | 53 | 自动注入技能 `local-exec`：payload 六字段契约（name / description / `source: 'runtime'` / whenToUse 点名本机目标 / 正文覆盖路由规则与写法、通道辨析、围栏、端口转发、易错点 / `invocation` 恰为 `{ modelInvocable: true, userInvocable: false }`）、注册成功落 sink 且 info 留痕、disposer 注销并复位 sink、**skills 服务缺失 / register 抛错只 warn 不炸加载**、无 disposer 返回值与抛错 disposer 的降级、以及 index / routes / client / run.mjs 的接线源码审计 |
| `shell-smoke` | 无 | 18 | 远端持久会话：`cd` / 变量 / 后台任务跨调用保留、关闭与超时 |
| `terminal-smoke` | 无 | 26 | 终端接管：`ssh://` cwd 的 PTY 开在远端、围栏拒绝、还原 |
| `transport-smoke` | 无 | 40 | 传输路由与流式通道（第二条 SFTP 通道、退化路径） |
| `forward-smoke` | 无 | 34 | 隧道本身：建立 / 拆除、`closeForAlias` 按主机拆除且**只拆该主机**、`holds` 引用计数、关闭转发不得断开主机 |
| `forward-persist-smoke` | 无 | 102 | 已存映射：意图 / 事实分离、端口预检三态、占用端口不落盘、自动开启幂等、连接断开留痕、**主动断开主机与端口行「断开」逐字段一致**（`live` / `enabled` / `error` 三元组） |
| `capabilities-smoke` | 无 | 19 | 主机能力探测（rg / git / inotifywait）与提示渲染 |
| `floating-store-smoke` | 无（路由段需 peer 树） | 59 | 浮动远端的存储与路由：段归一化（坏条目只丢自己、`hosts` 不受影响）、自动命名与同父去重、改名/排序/删除、五条路由的 join 状态（mounted / registered / hostMissing / parentMissing）、幂等 save、`deregister` 走与「卸载」同一条 teardown |
| `floating-menu-smoke` | 无 | 72 | ⋯ 菜单注入：只认官方 aria 模板、未分组桶跳过、**只追加在已有项之后**、marker 防重、注入后视口夹取、二级菜单按配置出条（含状态徽标）、空态与刷新重绘、Esc/外点收起、aria 失配时菜单原样、disposer 摘监听与卡片 |
| `floating-display-smoke` | 无 | 50 | 浮动显示的两个纯判定（非浮动 = 隐藏配置项；浮动 = 只留目标）+ CSS 契约：不透明 `bg-layer` 背景、`min-height: 100%` 覆盖、头部 46px 与树偏移、3px 强调色带、`translateX(-100%)` 140ms 滑入、`!important` 行隐藏规则、reduced-motion 关闭动画 |
| `routes-smoke` | 无 | 182 | 35 条路由的请求 / 响应契约、两种卸载模式、归档、停用围栏、`sessionIds` 强制转字符串、断开必须连带拆除转发且走 `closeAlias`、下载失败必须是非 2xx |
| `probe-route-smoke` | 无（需 peer 树） | 52 | 草稿探测通道 `POST /probe`（编辑器「测试连接」与新建模式选目录）：回环 / POST / JSON 三道围栏、草稿形状校验九连拒、**探测不落盘**（草稿密文不进 dsh-ssh.json、不留主机条目、同名已存主机的池化连接不动）、`action: 'ls'` 与 `GET /ls` 同形（登录目录起步 / 路径回显 / 相对路径拒绝）、**留空密文从存储回填**（密码与口令、显式值优先、未知别名留白交引擎拒绝）、**结构化密钥拒绝穿透三条路由**（`/probe` 400、`/test` ok:false、`/ls` 400 都带 `code` + 双指纹）、forget-key 清记录、**验证器 pin / 不 pin 语义**（草稿不写记录、真实连接 TOFU、草稿撞变更密钥被拒且不动记录、草稿呈报已钉密钥放行） |
| `niubash-payload-smoke` | 无 | 51 | Niubash 载荷解析与部署器：离线解析、摘要校验、tar 形状、回执、reuse/fresh 分区 |
| `niubash-engine-smoke` | 无 | 103 | Niubash 三级探测、presence 缓存、自动部署门槛、后台任务注册表（取消立即落定 / 15 分钟超时 / 晚到 settle 不覆盖 / reuse 采纳写记录 / stage 清扫） |
| `niubash-routes-smoke` | 无 | 70 | `GET /niubash/status` / `POST /niubash/init` / `POST /niubash/cancel` 与 `GET /injected`：init 立即返回、重复发起幂等、cancel 答复已落定、reuse 采纳写记录、快照字段白名单 |
| `host-key-recovery-ui-smoke` | 无 | 51 | 客户端半边的就地恢复：`fetchJson` 转发结构化字段（错误体 `code`/`mismatch` 不丢）、`mismatchOf` 是唯一的「是不是密钥拒绝」判据、恢复卡**确认门禁**（先展示双指纹与中间人警示，arming 不得直跳 onConfirm）、三个对话框 + 主机卡片 + 编辑器五处接线（拒绝路由到卡片、普通失败保留重试、确认后 forget 且重试刚才的操作、忘记失败必须浮出）、`fetchRemoteListing` / `forgetHostKeyFor` 两个共享助手、15 个新文案中英成对 |
| `secrets-smoke` | 无 | 27 | 凭据存储与加密、迁移、`~/.ssh/config` 明文兼容、密钥文件按需创建 |
| `lifecycle-smoke` | `DSH_CORE_ROOT` | SKIP | 真实 Cordis 下 5 种服务装配顺序的接管 / 路由 / 工具注册（期望 35 路由 / 10 工具） |
| `boot-smoke` | `DSH_CORE_ROOT`（远端段另需 `DSH_WS_TEST_ALIAS`） | SKIP | 生产顺序引导、`ctx.fs` 接管与还原、工具端到端、挂载 → 停用 → 读被拒 → 启用往返 |
| `tool-schemas-smoke` | `DSH_CORE_ROOT` | SKIP | 工具 schema 过真实 `assertSupportedJsonSchema` + render 冒烟（160 项） |
| `projection-real-smoke` | `DSH_CORE_ROOT` | SKIP | `UPSTREAM-1` 补丁对**真实** `SessionProjectionRegistry` + `WorkingDirectoryService` + 真实 zod，按生产顺序装配：复现 `Invalid input` → 打补丁后 `restore` / `viewCheckpoint` 双双通过 → 报告 `probe: 'broken'` → 卸载后已打开的 ssh:// 会话仍可读。第一节断言的是**缺陷仍然存在**，红 = 删补丁（失败信息自带删除清单） |
| `live-smoke` | `DSH_WS_TEST_ALIAS`（peers 可解析） | SKIP | 远端 SFTP 全量契约、写围栏、错误语义、原子写、symlink |
| `acceptance-smoke` | `DSH_CORE_ROOT` + `DSH_WS_TEST_ALIAS` | SKIP | 经补丁后 `ctx.fs` 的端到端验收（挂载 → 读写 → 围栏 → 卸载） |

环境变量（全部可选；未设置时对应套件 SKIP 并以 0 退出）：

- `DSH_CORE_ROOT`：含 `@deepseek-ai/*` 与 `ssh2` 的 `node_modules` 树（可从已安装应用组装）。套件从中取真 Cordis / dsh-fs / dsh-tools，并把同一路径转告 `DSH_PEER_ROOT` 供插件解析 peers。
- `DSH_WS_TEST_ALIAS`：存储 / `~/.ssh/config` 里可用的主机别名（不内置任何真实主机）。
- `DSH_WS_TEST_DIR`：远端暂存父目录（默认 `/tmp/dsh-ssh-workspace-test`）。

裸检出（无任何环境变量）`node tests/run.mjs` 会跑**依赖 `routes.js` / `remote-fs.js`
的那些套件**——`tests/peer-stubs.mjs` 自动生成最小 peer stub 根，让它们真正运行而不是
跳过（跳过的套件无法失败，正是这样一次跳过让一个调用了未导入函数的 upload 处理器
绿着发了出去）。只有需要**真实框架**的四个套件（`lifecycle` / `boot` / `tool-schemas` /
`projection-real`）与需要真实主机的两个（`live` / `acceptance`）仍 SKIP 并给出原因。
这正是 CI 的形态，54/54 报告成功（54 套件 − 6 个 SKIP）。并发相关的 `store-lock` 有既有的偶发失败（本轮一次全量运行中命中 `concurrent mutateHosts` 少 1 条），单跑复验连续三次全绿；它不是本轮改动引入的。

这些套件靠 `tests/support/peer-mode.mjs` 判断手上这棵树能不能证明它们要证明的事。
它对每个包给出四态，其中两态的差别很关键：

| 状态 | 含义 | 套件行为 |
| --- | --- | --- |
| `real` | 宿主自己的包 | 运行，证据有效 |
| `stub` | `tests/peer-stubs.mjs` 生成的形似替身 | SKIP（exit 0） |
| `absent` | 该 specifier 解析不到 | SKIP（exit 0） |
| `broken` | 解析到了，但加载时抛错（通常是它自己的传递 peer 缺失） | **FAIL（exit 1）** |

`broken` 不跳过是刻意的：跳过一棵装坏的树，等于给一个确实出错的环境发绿；而把它报成
「没装」（旧代码的做法）会把读者引向一次改变不了任何东西的安装。整树判定为 `real`
要求所查的每个包都是真的，真包与替身并存报 `mixed`。每个套件只声明自己真正需要的包
（`{ requires: [...] }`），所以一棵缺了无关 peer 的树不会连带跳过本可运行的套件。
检测器自身由 `tests/peer-mode-smoke.mjs` 用四态合成树覆盖——它是所有 peer 套件的信任根，
答错时没有别的套件会发现。
CI（`.github/workflows/ci.yml`）在 push / PR 上执行：`npm ci --ignore-scripts`
（`.npmrc` 的 `legacy-peer-deps` 使锁文件只含 ssh2 运行时树，`@deepseek-ai/*`
peer 由宿主提供）→ `npm run lint` → `npm test` → `npm run check:docs` →
`npm pack --dry-run`，与本地 `npm run check` 是同一组命令。

## 文档链接

`node scripts/check-doc-links.mjs` 校验三类目标，它们坏掉的方式各不相同：

| 类型 | 校验 | 为什么会坏 |
| --- | --- | --- |
| 相对路径 | 能从该文件所在目录解析到磁盘上的文件 | 改名或删除页面 |
| `#锚点` | 能在**同文件**（跨文件时在目标文件）的标题里找到 | 改了标题却忘了目录里那一条 |
| 仓库内的绝对 GitHub URL | 路径部分能落到工作树 | 重命名 `docs/` 下的文件 |

第三类是根 README 才有的形态，且**不能改回相对路径**：`package.json` 的 `files`
只发 `lib/`、`cordis.patch.yml` 与 `README.md`，而 npm 的包页面与仓库文件树没有
对应关系，`./docs/features.md` 在那里会解析成 `npmjs.com/package/…/docs/features.md`
——十篇文档、`CHANGELOG.md` 与头图全部 404。绝对 URL 在 npm 与 GitHub 上都能解析，
所以根 README 用绝对拼写，`docs/` 内部仍用相对拼写（只在仓库里阅读）。

CI 与 Release 都跑这个脚本：它守的是「已发布到 npm 的 README 不会指向 404」，
而那正是本地 `github.com` 上看起来一切正常、在 npm 上却全是死链的一类问题。

## 打包与安装

```
npm pack                                    # 生成 shiqyka-dsh-ssh-workspace-<version>.tgz
# 编辑 profile 的 package.json：@shiqyka/dsh-ssh-workspace 的依赖改为 file:<tgz 绝对路径>，并同步版本号
# 在 profile 目录执行 pnpm install             # 解包进 profile 的 node_modules
# 重启 DSH
```

要点：

- 包内容由 `package.json` 的 `files` 白名单控制：`lib/`、`runtime/`（prepack 暂存的
  Niubash 载荷 + manifest.json）、`cordis.patch.yml`、`README.md`。
- **prepack 自动拉取载荷**：`npm pack` 会先跑 `scripts/stage-niubash.mjs`（npm
  `prepack` 生命周期；也可 `npm run stage:niubash` 手动执行）——向 GitHub 拉取
  unixwin/niubash **最新 release** 的 `niubash-v*-win-x64.tar.gz`，校验后暂存进
  `runtime/niubash/` 并生成 `manifest.json`。幂等（已暂存且 sha256 一致即跳过）；
  `NIUBASH_ARCHIVE=<本地归档>` 跳过下载（镜像 / 预先下载场景）。缺归档且无法下载时
  真实打包**明确报错**退出——绝不会静默出一个没有载荷的包。
- **离线 guard**：`npm pack --dry-run`（含 `npm run check`）下脚本**绝不联网**，
  只校验已暂存内容；什么都没暂存时打印提示并以 0 退出（运行时回退内置 v1.5.0
  pin + 在线下载），保证 `npm run check` 在离线环境可过。
- 每批改动**升一个 patch 版本号**，tgz 文件名随之变化，profile 依赖指向也要同步。
- 客户端接管依赖 `dsh.bundle.patch`（`cordis.patch.yml`）与 `dsh.client.platform: web` 声明，改动这些元数据同样需要重装。
- 不打包、不安装时，源码改动不影响已安装副本——已安装版本始终以 profile 内 `node_modules` 为准。

## 相关

- [architecture.md](./architecture.md) — 机制与 peer 解析细节
- [根 README](../README.md) — 安装与能力概览
