# 功能说明

> 定位：把插件提供的**全部功能**按能力域列成一张可核对的清单——每项写清「做什么、
> 怎么用、依赖什么、缺依赖时退化成什么样」。想快速了解看[根 README](../README.md)，
> 想知道某项具体参数看对应专题页。

## 概述

插件把一台 SSH 主机上的目录变成 DSH 工作区，使 DSH 原有的文件、搜索、命令、变更
追踪、终端与界面能力**原样作用于远端**，再补上远端特有的主机管理、端口转发与文件
传输。

规模：

| 项 | 数值 |
| --- | --- |
| Agent 工具 | 11 个 `ssh_workspace_*` |
| 浏览器 HTTP 路由 | 39 条（前缀 `/api/dsh-ssh-workspace/`，默认仅回环 + Host 头校验；webserver 绑 `0.0.0.0` 时 `allowLan` 缺省自动放宽到私网，见 [allowLan](../README.md#局域网部署allowlan)） |
| 接管的服务 seam | 4 个：`ctx.fs`、`ctx.shell`、`ctx.subprocess`、`ctx.subprocess.spawnTerminal` |
| 桥接的宿主内建模块 | 2 个：`node:fs/promises`、`node:path` |
| 冒烟测试套件 | 44 个（6 个需真实主机 / 完整 DSH 树，未配置时整段 SKIP） |

设计前提：**不注册第二个 fs 服务**。远端方法装在部署已挂载的那一个 `ctx.fs` 实例上，
`ssh://` 路径走 SFTP，其余路径原样转发给原后端——因此本地工作区的一切行为不受影响。

## 一、工作区

| 功能 | 说明 |
| --- | --- |
| 挂载远端目录 | 把一个远端绝对目录登记为 DSH 工作区，返回 `ssh://<别名>/<路径>` 供会话使用；挂载前 `stat` 验证目录真实存在且是目录 |
| 持久登记 | 登记进 DSH 工作区 registry，出现在侧栏工作区列表；登记失败仍保留进程内挂载并回报原因 |
| 重启自动重挂 | 已登记的 `ssh://` 工作区在下次启动时从持久化 registry 恢复挂载 |
| 停用（可逆） | 默认 `detach`：保留工作区记录（侧栏那一行仍在、置灰），**会话也不归档**——保留分组却归档内容等于留一个点开是空的标题 |
| 注销 | `deregister`：删除工作区记录并归档会话；归档走 DSH 原生 `archiveSession`，会话文件与记账槽位都不动，可 `unarchiveSession` 放回 |
| 重新启用 | 再挂载并取消归档；启用前用**原始连接**（绕开围栏）`stat` 验证远端目录仍存在，避免得到一个「看着在服务、实际 ENOENT」的工作区 |
| 停用即全局停机 | 停用后该工作区**除 SSH 连接外的一切操作**都被拒绝：读写、列目录、变更监视、执行命令、开终端、glob / grep / git、文件传输。围栏挂在 `engine.disabledWorkspaces`，在 `ctx.fs`、内建 fs 桥、`ctx.shell`、`ctx.subprocess`、终端接管层与三条传输路由（`transfer` / `download` / `upload`）里同时生效，且都在**建立连接之前**拒绝 |
| 刻意保留的例外 | 内建桥的 `stat` / `lstat` / `realpath` 不挡——DSH 的 registry 用它们做会话身份探针，在那里制造失败会让它把会话从工作区记账里剪掉 |

详见 [unmount-modes.md](./unmount-modes.md)。

## 二、文件读写

会话工作区是 `ssh://` 时，`read` / `write` / `edit` 经 SFTP 直接读写远端文件。

| 功能 | 说明 |
| --- | --- |
| 完整错误语义 | 与本地同一套 `FS_*` 码，另加一个远端专用的 `FS_OUTSIDE_WORKSPACE`（详见下文与 [troubleshooting.md](./troubleshooting.md)） |
| 原子写入 | 先落**同目录**暂存文件再 `rename` 发布；优先 `posix-rename@openssh.com`，服务器不支持时退化为「先删后改名」（此时不再原子） |
| 符号链接裁决 | 写入围栏在词法前缀之外补一次**父目录 `realpath`** 裁决，堵住「中间目录或末级是 symlink 指向围栏外」的绕过；读取不加此限制 |
| 换行符保真 | 编辑 CRLF 文件不会把它改写成 LF |
| 二进制检测 | 文本读写先采样前 8 KiB，含 NUL 即拒绝（`FS_NOT_TEXT`）；非法 UTF-8 用 `TextDecoder(fatal)` 判定 |
| 字节原样读写 | `readBytes` 不做文本判定，原样返回字节 |
| 大文件流式读取 | 预览与 `read` 按 **256 KiB** 分块流式读取，不再整文件进内存；超出调用方 `maxBytes` 时报 `FS_TOO_LARGE` |
| `apply_patch` 全操作 | 宿主的 `apply_patch` 工具（`update`/`delete`/`move` 操作）经 `ctx.fs.patchText` / `deleteFile` / `moveFile` 落盘，三个接缝同样被远端半边接管：hunk 用宿主自己的匹配器应用到 LF 归一化文本、落盘还原存量 CRLF，守卫 / 错误码 / `before` 基准上限与本地后端同口径（2026-12-10 随 DSH 0.2.2-rc.5 兼容性核对补齐） |
| 变更自动刷新 | 优先走远端 `inotifywait` 推送事件（即时、不受 mtime 精度限制）；未安装时回退轮询 |
| 轮询自适应退避 | 基础 **2 s**；连续 **15** 轮无变更退至 **5 s**，**30** 轮退至 **10 s** 封顶；任一变更立即回到 2 s |
| 元数据缓存 | 读路径元数据缓存 TTL **1.5 s**、上限 **1024** 条（刻意低于轮询间隔，避免把缓存快照当成新快照） |
| 轮询的已知盲区 | SFTP 元数据无亚秒时间戳，同一秒内**等长**的连续改写可能不触发刷新；增、删、改名总能感知 |

详见 [architecture.md](./architecture.md) 的「接管 ctx.fs」。

### 写入的两道围栏是两件事

| 围栏 | 回答的问题 | 拒绝时的码 |
| --- | --- | --- |
| 沙箱模式 | 「这个会话允许写吗」——`read-only` / `workspace-write` / `danger-full-access` | `FS_SANDBOX_DENIED`（宿主会改写成 `[sandbox: …]` 标记 + 升权提示） |
| 挂载根 | 「这个目录被服务吗」——目标是否在某个已挂载 `ssh://` 根之下 | `FS_OUTSIDE_WORKSPACE`（原文直达模型） |

**为什么要在远端重做模式判定**：本机沙箱的实现是 `SandboxedFileSystem.checkedTarget`，一个原型方法；
插件用同名自有属性接管了 `writeText` / `editText`，远端分支根本不调用它。所以不加这一步，`read-only`
会话照样能改远端文件，且全程无任何提示——模型的系统提示还明确要求它「不要仅凭策略就拒绝，先试」，
于是它试成功了，从模型视角看完全合规。

**工作区内的修改算不算数？** 算。`workspace-write` 要求目标落在**会话自己的**工作区之内，
与本地同一条规则（本地是 `writableRoots(policy)`，第一项为 `policy.workspaceRoot`）。
这个 root 不是「本机上的路径」——实测 `SandboxPolicyService.resolve({ session })` 返回的是
`session.header.cwd` 原样，远端会话拿到的就是 `ssh://qiyk/home/dev/proj` 这种拼写，可以直接
比较。此前文档说「不比较，因为那是本机路径」，是**错的**；不比较的后果是一个会话能写同一
主机上的兄弟根、甚至另一台主机上的已挂载根，而本地会话做不到这些。

| 目标 | `workspace-write` 的结果 |
| --- | --- |
| 会话工作区内 | 允许 |
| **该主机的 `/tmp`**（会话工作区外） | **允许**——与本地一致，见下 |
| 同一主机的兄弟目录（即使已挂载） | 拒绝，`FS_SANDBOX_DENIED`，文案点名会话工作区 |
| 另一台主机的已挂载根 | 拒绝，文案点名两个主机 |
| 未挂载路径（`/tmp` 之外） | 拒绝，`FS_OUTSIDE_WORKSPACE`（挂载围栏，另一道） |

**为什么远端也允许 `/tmp`**：本地的 `writableRoots(policy)` 除 `workspaceRoot` 外还列了常量
`/tmp` 与 `os.tmpdir()`（`dsh-sandbox/lib/index.js`，注释明写「漏掉它就会拒绝这个模式本来承诺
允许的写入」）。远端此前把 `/tmp` 判成「工作区外」而拒绝，于是**远端构建全部写不了暂存文件，而本地
同一份构建正常**——这正是本地注释里点名的那种偏差。现在 `/tmp` 与它的子目录算作可达，判定仍是
词法的（不探测 `$TMPDIR`），且**只对已经有挂载根的主机生效**：只知别名、什么都没挂载的主机仍然
不可达，「先挂载」这条没有变松。`danger-full-access` 同样受益——否则会出现「更宽的模式反而更窄」
的非单调结果。

**模式读不懂时按最严格处理**：`read-only` / `workspace-write` / `danger-full-access` 之外的任何
字符串（未来新增的模式名、fold 损坏出的值）现在**拒绝**，写入与命令都是。本地后端对同样的输入走的
是 containment 分支且 `writableRoots` 返回 `[]`，即一律拒绝；远端此前会同时跳过模式围栏与范围围栏，
只剩挂载根——同一个输入「本地收紧、远端放开」。拒绝文案**不会**谎称这是你选的「仅可查看」：切换模式
修不好一个读不懂的字符串，文案会列出被认可的三个模式。策略服务**完全缺席**仍是「不受限」而非拒绝，
这条没有变。

**命令则不然**：`workspace-write` 下远端命令仍以远端登录用户权限运行，无法收窄到工作区——
限制**进程**需要内核边界，而它跨不过 SSH。文件写入被收窄，命令没有被收窄，这个差别是
如实的，不是遗漏。

**一条隐含依赖，必须知道**：上面说的「会话 root 可以直接比较」依赖 `fs-shim.js` 对
`node:path.isAbsolute` 的补丁（让 `ssh://…` 读作绝对路径）。`SandboxPolicyService.resolve`
会对 `session.header.cwd` 调用它，缺了这个补丁就会抛
`workspace root must be an absolute execution-world path`，于是**每个远端会话**的策略解析
都失败。插件对这种失败的做法是 fail-closed（拒绝），但拒绝文案会明确说这是**接线问题**、
切换模式无用，并引述底层错误——不会谎称你选了「仅可查看」。这条依赖的脆弱性已实测确认：
裸 `node:path` 下 `isAbsolute('ssh://qiyk/home/qiyk/test')` 为 `false`，打上补丁后为 `true`。

`node:fs` 桥接（`fs-shim.js`）**不看模式**，这是刻意的：它服务的是宿主自己的记账调用
（新建会话 cwd 的 `mkdir`、注册表的 `stat`/`realpath`、变更追踪的快照拷贝），本地同一批调用同样不受
`ctx.fs` 沙箱约束。而且它只看得到部署默认模式、看不到会话级覆盖，按它判定会得出错误结论。
模型面向的写路径走 `ctx.fs` 与插件自己的工具，那条路上模式是生效的。插件自己的工具不经 `ctx.fs`，
所以它们**各自解析** `ctx.sandboxPolicy.resolve({ session })`：`ssh_workspace_transfer` 的上传
（写入远端）在 `read-only` 下被拒，下载（只读远端）照常可用。上传现在**四条围栏全部与 `write` / `edit`
一致**——模式（`writeModeRefusal`）、工作区范围（`workspaceWriteScopeRefusal`）、挂载根
（`assertWithinRemoteRoots`）、符号链接真实落点（`assertFencedRealpath`），所以两条写路径不会分叉：
一个 `write` 会拒绝的落点，上传同样拒绝，且**在写入任何字节之前**拒绝。此前上传缺后两条围栏，实测能
把字节落到未挂载的 `/etc/cron.d/…`（而 `write` 到同一拼写报 `FS_OUTSIDE_WORKSPACE`）——那正是
「两条写路径不会分叉」这句话当时的反例，现已由 `transfer-smoke` 的失败反证钉死。策略服务
缺席＝不受限，但**策略解析失败按拒绝处理**——拒绝一次可重试的上传，好过在「仅可查看」会话里静默写入；
文案会区分这两种情况。浏览器面板的上传/下载走 HTTP 路由，是**用户自己的动作**，只受挂载根与停用围栏
约束，**不受会话模式约束**（与本地文件面板同理：模式管的是 agent，不是用户）。


### 命令执行是另一条独立的写路径

只堵文件写入是不够的。插件有**六条**改远端的路，它们不共享调用链：

| 表面 | 到达远端的方式 | 模式的判定位置 |
| --- | --- | --- |
| `write` / `edit` | `ctx.fs` 路由 | `remote-fs.js`（每次调用带 policy） |
| `ssh_workspace_transfer` | SFTP 暂存 + 原子改名 | 工具自己解析 policy |
| `ssh_workspace_exec` | `engine.exec` | `mode-gate.js` |
| `ssh_workspace_shell` | PTY 通道 | `mode-gate.js` |
| `bash` / `pwsh`（workdir 为 `ssh://`） | `ctx.shell` → `patch-shell.js` | 读 spec 上的 `sandboxPolicy` |
| `terminal_open` / `terminal_send`（cwd 为 `ssh://`） | `ctx.subprocess.spawnTerminal` | `patch-terminal.js`：开 PTY 时拒绝，且**每次写入**重新判定 |

这六条读的是**同一个** `sandboxPolicy.mode`，而且模式判定本身**共用同一份代码**：`write` / `edit`
与 `ssh_workspace_transfer` 的上传都调用 `mode-gate.js` 的 `writeModeRefusal`，四条命令表面共用同一模块
的 `assertRemoteCommandAllowed`。分歧的风险因此只剩下「模式取自哪里」——六条的主判据都是会话级策略
（`write` / `edit` 用宿主传入的第五个参数 `sandboxPolicy`，其余五条自己 `resolve({ session })`）；
只有 `write` / `edit` 在策略缺席时回落到部署默认，那是无 agent 的调用，本地后端对同样的调用也用部署默认。
（`FS_SANDBOX_DENIED` 由宿主改写成 `[sandbox: …]`，与本地一致。）


这不是预防性设计：曾有一个 `read-only` 会话执行
`ssh_workspace_exec { command: "rm /home/qiyk/test/test.py" }` 并拿到 `[exit code: 0]`，而同会话的
`write` 是会被拒的。

**为什么是「拒绝」而不是「过滤」**：本机沙箱回答「这条命令能不能写」的方式，是把**进程**用内核边界
（bwrap / seatbelt / 受限 ACL 令牌）限制在工作区根内。这些机制一个也跨不过 SSH——远端命令以远端登录
用户的完整权限运行。没有哪个 seam 能接收一个 `workspaceRoot`，而用文本匹配去猜一条命令是否会写也不是
边界：`sh -c 'rm -rf ~'`、`find -delete`、`python -c ...` 读起来都像纯文本。

所以只有两个选项：允许任意远端命令、让模式成为一句空话；或者拒绝、让模式说真话。插件选后者，并在
拒绝文案里写明原因与出路（切到 `workspace-write` / `danger-full-access`），因为一条模型没预料到的拒绝
会被当成 bug 反复重试。

**读不受影响**：`read` / `glob` / `grep` / `ops_*` 走 SFTP，不需要执行命令。代价是失去任意命令执行
（远端 `git status`、构建），这需要用户显式切换模式来解锁。

**终端为什么有两道判定**：`ctx.subprocess.spawnTerminal` 的 spec 里没有 owner（只有 `cwd` / `argv` /
`env`），所以门禁不能装在那里；而它也不是单一入口——宿主有**两条**路会走到它：

| 路径 | 经过 |
| --- | --- |
| `terminal_open` / `terminal_send` | `ctx.terminals.spawn` → `dsh-terminal-bash` → `spawnTerminal` |
| 侧边栏的内建终端（`dsh-api-terminal-controller`） | **直接**调用 `spawnTerminal`，完全不经过 `ctx.terminals` |

因此把门禁装在 `ctx.terminals` 上会漏掉第二条——而只测工具路径的用例仍会通过。门禁装在
`patch-terminal.js` 的路由里（两条路唯一的汇合点），会话身份取自 `spec.env.DSH_SESSION_ID`
（两个调用方都会写它），再用 `ctx.get('agents').get(id)` 换成 session。

判定分**两半**，因为只拒「打开」只能保护本来就处于 `read-only` 的会话：

- 开 PTY 时拒绝，且**没有任何通道被打开**；
- handle 的每次 `write` 重新读一次模式——在 `workspace-write` 下开的 shell 被切成 `read-only` 后
  立刻停止接受命令。这是实际更常见的顺序：先开终端干活，再收窄模式。

控制字节是例外：SIGINT（`\x03`）与关闭路径必须继续可用，否则「仅可查看」会变成「连你已经启动的
命令都停不掉」。

`node:fs` 桥接（`fs-shim.js`）同样**不看模式**，原因见上：它服务宿主自己的记账调用，本地同一批调用也不受
`ctx.fs` 沙箱约束，而且它看不到会话级覆盖。

## 三、远端执行

| 功能 | 说明 |
| --- | --- |
| `pwsh` / `bash` 远端化 | 会话工作区是 `ssh://` 时，这两个工具的命令**在远端执行**；一次性命令、后台任务、超时与中止都按 DSH 的进程契约工作；本地 `workdir` 的命令仍在本机沙箱内。方言按主机判定（见下行） |
| Windows 主机 bash 化 | Windows 类型主机（钉 `win` 或探测出 cmd 登录 shell）**优先用远端已有的 POSIX bash**：`bashPath`（手填）→ 已部署载荷（`bashProvisioned`）→ 自动探测（Git / scoop / chocolatey / MSYS2 固定候选 + `where bash`，排除 WSL 启动器），候选逐个 `--version` 实测、按连接缓存；有 bash 即按 POSIX 派发（exec 命令经 `bash -s` 从 stdin 喂入，绕开 cmd→bash 双层引号；持久 shell 与终端直接以该 bash 启动），**都没有才回退 cmd.exe**（原 cmd 拼法一字未改）。详见 [tools.md](./tools.md) |
| `ssh_workspace_bash` | 显式探测（`action=detect`：当前 bash 与方言）与部署（`action=provision`：DSH 宿主侧下载 → sha256 校验 → 本机解包 → SFTP 整树上传到 `~/.dsh-ssh-workspace/bash/<版本>` → 远端 `--version` 实测 → 远端回执 `.provisioned.json` → 版本/路径记入主机条目；远端侧全程只有 SFTP 写入与 bash 自身，不碰 Windows 自带程序；载荷自带的 rg / git 随 PATH 前缀生效） |
| Niubash 载荷化（打包拉取） | npm `prepack`（`scripts/stage-niubash.mjs`，可 `npm run stage:niubash` 手动执行）向 GitHub 拉取 unixwin/niubash **最新 release** 的 win-x64 便携包（资产名 `niubash-v*-win-x64.tar.gz`），校验后暂存进包内 `runtime/niubash/` 并生成 `manifest.json`（url / releaseTag / version / assetFile / sha256 / bytes / stagedAt + executableRelativePath + executableSha256）。幂等（已暂存且 digest 一致即跳过）、离线安全（`--dry-run` / `npm pack --dry-run` 绝不联网，只校验已暂存内容）、`NIUBASH_ARCHIVE` 可指向本地归档跳过下载；缺归档且不能下载时真实打包**明确报错**，绝不静默出空包。运行时优先读包内 manifest 派生 pin，裸仓库回退内置 v1.5.0 常量 + 在线下载；包内暂存归档 digest 一致时部署**完全离线**。详见 [tools.md](./tools.md) |
| Niubash 三级加载路径 | 远端 win 主机上 Niubash 的放置 / 加载路径按序三选一：① `<远端项目目录>\.dsh\runtimes\plugins\dsh-ssh-workspace\niubash\`（挂载了项目工作区时可选）② `<远端用户目录>\.dsh\runtimes\plugins\dsh-ssh-workspace\niubash\`（默认推荐）③ 用户选择的目录（弹窗自定义输入）。解析已有 Niubash：主机条目记录的路径**优先**；未记录时按 ①→②→③ 默认位置探测（`manifest.json` + bash.exe 都在且 `--version` 实测才算）；旧部署根 `~/.dsh-ssh-workspace/bash/<版本>` 的既有条目继续兼容（记录路径仍被信任），新初始化一律走新路径约定。详见 [hosts.md](./hosts.md) |
| 初始化 Niubash（面板弹窗） | `os === 'win'` 的主机卡片有「初始化 Niubash」按钮：弹窗分「当前状态」与「上次初始化结果」两块——前者是「未初始化 / 初始化中… / 已初始化：远端路径 + 版本 + 时间 / 探测到已有部署」徽标，后者带**来源 + 时间**（保存时自动部署 / 手动初始化）、路径 / 校验、取消或失败原因；`reused: true` 时不显示上传文件数 / 字节（0/0 会误读成什么都没做），旧版本「复用成功但没写记录」的矛盾态另有一条兜底说明。运行中显示 spinner + 不确定进度条 + 已用时长（1 s 刷新），整句后台提示保留；footer 里「取消」是次位、「关闭」是主位。放置路径三选一（**默认选中用户目录**）。**部署是服务端后台任务**：`POST /niubash/init` 立刻返回 `{started, job}`，关弹窗 / 刷新页面 / 重新打开都不取消它（只有 `POST /niubash/cancel` 会，且**答复里的 job 已同步落定为 running:false**）；同一主机同一时刻只有一个任务，重复发起幂等。**任务有 15 分钟总超时看门狗**：到点落定为失败、写 degraded 诊断并 abort，UI 不会永远「初始化中…」；取消 / 超时后同一主机可立刻重试；晚到的部署 promise 不能覆盖已落定的判定。弹窗仅在 `job.running` 时约 1.8 s 轮询一次（单请求、settle 即停、卸载清 timer），面板在存在运行中任务时约 2 s 轻量读 `/status`（任务清空即停）并在 settle 时 toast；运行中 chip 在主机卡片的别名行内。已初始化的主机可查看详情、可重新初始化（换路径或升级版本，复用 force / 原子替换）。**reuse 也写记录**（采纳既有树，`provisionedAt` = 采纳时间），否则「有可用的树但状态仍是未初始化」。后端三条路由：`GET /niubash/status`（状态 + 任务快照）+ `POST /niubash/init`（发起）+ `POST /niubash/cancel`（取消）。详见 [ui.md](./ui.md) 与 [hosts.md](./hosts.md) |
| Niubash 自动部署勾选框 | win 主机编辑器新增「自动部署 Niubash」复选框（存储字段 `niubashAutoDeploy`，三态：新建默认勾选 / 存量主机缺省不勾 / 已初始化置灰）：保存条目后与该主机每次**新连接建立**后，若无部署记录则后台自动部署一次到 `<用户目录>\.dsh\runtimes\plugins\dsh-ssh-workspace\niubash\`（条目已记录目标优先，否则用户目录默认）；自动部署与手动初始化走**同一个任务入口与同一把按 alias 的守卫**（不能并发部署两棵树），启动的任务在 `/status` 的 `niubashJobs`、弹窗与取消路由里和手动任务一致可见，HTTP 响应与挂载流程都不等待，失败记诊断不重试风暴，结果（含 reuse 采纳写记录）走既有状态查询与注入门控。任务的生命周期由引擎统一兜底：取消同步落定、15 分钟总超时、旧树删除与 stage 残留清扫都在后台完成、绝不阻塞结果。详见 [hosts.md](./hosts.md) 的「自动部署」与「任务生命周期」 |
| Niubash 状态门控注入 | 会话工作区所在主机**已初始化**（条目有 `bashProvisioned` 记录，或探测到三级路径之一存在且 `--version` 可用）时，`SSH_WORKSPACE_GUIDANCE` 公告后追加该主机的「Niubash 已初始化」段：远端目录地址、版本，以及 ops 风格使用要点（本机 MSYS Bash 而非 Linux/WSL/PowerShell；workdir 接受 `D:/repo` 与 `/d/repo`、drive-less `/tmp` 不是合法 workdir；MSYS 路径拼写、空格加引号；用 Bash 而非 PowerShell 语法；载荷自带 git/rg/awk 已入 PATH；远端不碰 Windows 自带程序）。**未初始化的主机一个字节都不加**。门控判定是同步的：读条目记录 + 引擎内存 presence 缓存（初始化完成与探测命中时写入），绝不在注入点发网络探测 |
| 自动注入内容全局展示页 | 面板第三个标签页「自动注入内容」（好设计条款：插件有自动注入提示词/技能必须有全局页面展示）：**左侧分组菜单 + 右侧单块内容**，一次只显示一块——「注入内容」组下是「工具公告」（`SSH_WORKSPACE_GUIDANCE` 全文）与「local-exec 技能」，「Niubash 使用要点」组下每台 win 主机一项（别名 + 命中/未命中徽标；点开看该主机的 Niubash 注入段，未命中时给一句说明），默认选中工具公告、当前项带 `aria-current`；数据来自 `GET /api/dsh-ssh-workspace/injected`；**首次切到该标签页才请求**，失败显示错误 + 「重试」且不顶掉已显示内容。详见 [ui.md](./ui.md) |
| 无沙箱约束 | 远端命令以远端登录用户的**完整权限**运行，不受本机文件沙箱限制——正因如此，`read-only` 会话的命令执行由插件**直接拒绝**（见上节「命令执行是另一条独立的写路径」），而不是尝试围栏 |
| `ssh_workspace_exec` | 不依赖挂载即可在远端跑命令（主机巡检、挂载根之外的路径、装机脚本），支持 `run_in_background` 与 `timeoutMs` |
| `ssh_workspace_shell` | **持久**远端 shell：`cd`、导出的变量、后台任务跨调用保留，像一直开着的一个终端；可按名字并存多个会话；PTY 通道，退出码由命令行末尾的标记行取回 |
| glob / grep 远端化 | 调用**远端主机上的 ripgrep**，返回真实远端路径；`rg` 缺失时以退出码 **127** + 安装提示失败 |
| 命令白名单 | `cwd` 为 `ssh://` 的子进程只放行 `git` 与 `rg`（全 asar 扫描确认只有搜索工具与变更追踪两个消费方）；其余本机可执行文件**同步抛**错，不上传二进制 |
| 变更追踪远端化 | 「变更」面板用**远端 git** 做回合快照与 diff，远端 shell 改的文件也会出现在列表（+N/−N、可看 diff）；未装 git 时按「无仓库」降级，每回合一条 warn，不阻断会话 |
| 快照目录镜像 | 本机 `mkdtemp` 的 git 快照目录（`GIT_OBJECT_DIRECTORY` / `GIT_INDEX_FILE`）改写成远端 `/tmp` 下同后缀并 `mkdir -p`——远端 git 看不到本机路径 |
| 持久终端 | 接管 `ctx.subprocess.spawnTerminal`：`cwd` 为 `ssh://` 时开 SSH PTY 通道而非本地进程，handle 满足宿主的 `output` / `write` / `resize` / `done` / `inspectForeground` / `signalForeground` / `terminate` 契约；默认 **80×24**，按 spec 调整 |
| 方言不用本机的 | 远端 PTY 启动远端自己的交互式 POSIX shell，**忽略**宿主的 PowerShell argv——把 PowerShell 命令行丢给 POSIX 主机会以「像插件 bug」的方式失败 |
| `inspectForeground` 的取舍 | 本地 handle 靠本机进程表回答，单条 SSH 通道无法廉价等价；宁可回答「未知」也不猜（错误答案会让宿主以为还有前台进程、白等整个超时） |
| UTF-8 跨块正确性 | 输出用 `StringDecoder` 拼接，多字节字符跨 chunk 边界不再变成两个替换符；截断按**字节**记账并回退到完整字符边界 |

详见 [architecture.md](./architecture.md) 与 [tools.md](./tools.md)。

## 四、本机 ↔ 远端传输

| 功能 | 说明 |
| --- | --- |
| `ssh_workspace_transfer` | 经 SFTP 双向拷贝，字节**不经过对话内容**；适合推构建产物、拉日志 |
| 目录树上传 | `recursive: true` 上传整个本地目录树（仅 upload） |
| 上传原子发布 | 先写同级暂存名再 `rename`；目标在被替换前读到的始终是旧内容或完整新内容，不会是半截文件；失败清暂存并保留原内容 |
| 下载读至 EOF | 不依赖 stat 时的长度，因此传输期间变长的文件会被完整取回 |
| 分块流式 | 每块 **256 KiB**，大文件只占有限内存 |
| 单文件上限 | **1 GiB**（超出直接拒绝，不静默截断） |
| 浏览器内上传 / 下载 | 三处入口：文件面板头部的「上传文件到此目录」按钮、文件树行的右键菜单（「下载到本机」/「上传文件到此目录」）、目录浏览器对话框里的逐行下载。下载走 `GET /download` 把字节**直接写进响应**（不是 JSON，避免膨胀与被 body 上限截断），上传走 `POST /upload` 以 `application/octet-stream` 发原始字节（单文件一请求，省掉客户端里的 multipart 解析器） |
| 下载失败带真实状态码 | 响应头未发出时按 `FsError` 码答复（`FS_NOT_FOUND` → 404、权限类 → 403、类型不符 → 400、其余 → 500）；**不能答 200**——浏览器只认状态码，2xx 的 JSON 错误体会被存成文件 |
| 上传的路径加固 | 文件名必须**单个路径段**（含 `/`、`\`、`.`、`..` 一律 400），否则一个请求就能跳出用户正在看的目录 |
| 下载目录不支持 | 「暂不支持下载整个目录」——需要整棵树时用工具版的 `recursive` 上传或 `ssh_workspace_exec` 打包 |

## 五、端口转发

| 功能 | 说明 |
| --- | --- |
| 正向映射 | 等价 `ssh -L`：远端 dev server 变成可打开的 `http://localhost:<port>` |
| 骑在连接池上 | 映射复用池化的 SSH 连接；连接断开即自动关闭，再次调用可重开 |
| 重复映射去重 | 同一目标再次映射返回已有条目，不叠加 listener |
| 监听地址可选 | 默认 `127.0.0.1`（仅本机）；`0.0.0.0` 暴露到局域网 |
| 拨号目标可选 | `remoteHost` 默认 `127.0.0.1`（远端服务自身），可指向远端可达的其他主机 |
| 持久化 | 映射写入 `dsh-ssh.json` 的 `forwards` 分区，重启后仍在列表里 |
| 意图与事实分离 | `enabled`（用户想要什么）与 `live`（当前是否真有 listener）分开存：按钮文案由事实决定，启动行为由意图决定——否则重启后连接未建立、按钮却写着「断开」就是谎报 |
| 已存映射严格端口 | 本地端口被占用就报错，**不静默漂移**到临时端口，否则保存的 URL 下次启动就失真 |
| 启动自动开启 | 面板有总开关（`autoStart`）；在稍后的 tick 上执行、从不抛出——不可达的主机不该拖慢或拖垮插件自身的激活 |
| 端口预检 | `GET /forward/probe` 提前告知 `EADDRINUSE` / `EACCES` 及不同文案；但**权威仍是 `open()` 抛出的绑定错误**，预检只是提前说明原因 |
| 断开两条路径一致 | 端口行「断开」与主机「断开连接」走同一个 `closeAlias()`：映射保留、意图置 `false`、**不记失败原因**——主动断开不是故障，面板不该亮红字 |
| 远端应用白名单 | 远端应用可能自带 host / 回调校验（Vite `server.allowedHosts`、Next `allowedDevOrigins`、OAuth redirect URI），需一并放行 localhost |

详见 [forward-persistence.md](./forward-persistence.md)。

## 六、界面集成

| 功能 | 说明 |
| --- | --- |
| 「远程工作区」面板 | 注册在 `sidebar.panellist`，标题「远程工作区」，服务器图标；面板分**三个标签页**——「配置」（主机 / 端口转发 / 持久远端会话）、「全局配置」（全局级 Agent 提示词的内嵌编辑表单，保存成功出 toast）与「自动注入内容」，一次只显示一个，后两页切过去才加载 |
| 主机工作区清单弹窗 | 主机卡片「浏览目录」旁的**「浏览工作区」**按主机列出已挂载与已停用的工作区：已挂载行给「提示词」与「卸载」（两步确认 + 「同时删除工作区记录」），已停用行只给「启用」；底部「挂载新目录…」关掉弹窗、转交该主机的目录浏览器。面板不再单列「已挂载 / 已停用」两个分区，这里是工作区级操作的唯一入口 |
| 主机增删改 | 面板内添加 / 编辑 / 删除主机，写回 `$DSH_HOME/dsh-ssh.json`（原子写入，保留不认识的字段），改动立即生效并丢弃该别名旧连接 |
| 主机级 Agent 提示词入口 | 主机卡片「浏览工作区」之后的**「Agent 提示词」**按钮以 `scope: 'host'` 打开同一个 `AgentPromptsEditor` 弹窗（标题「Agent 提示词 · `<别名>`」，保存走 `/agent-prompts/host`）；所有主机都有，含只读的 `~/.ssh/config` 主机——提示词配置按别名存在本机 `dsh-ssh.json`，与主机条目是否可编辑无关。同一级别也可从主机编辑器「可选设置 → Agent 提示词」编辑；复用同一弹窗，遮罩 / 对话框总数仍是 10 |
| 主机表单必填 / 可选分区 | 编辑器分四组：连接 / 认证 / 操作系统（常显的必填项）与**默认折叠的「可选设置」**（备注、口令、Agent 地址、Bash 路径、Niubash 自动部署、默认目录、转发 ssh-agent、压缩传输、别名标签、主机级 Agent 提示词）。必填字段 label 文本不变、文本后追加 `*`，控件带 `aria-required`；折叠头是真 `button`（`aria-expanded` / `aria-controls`）并带「已填 N 项」徽标，内容区只在展开时渲染。操作系统不折叠：它决定远端命令方言 |
| 测试连接 | 实连一次**然后释放**——「测试」回答的是「是否可达」，不是「替我连上」；结果以顶部 toast 呈现（附往返毫秒数）、约 3.5 s 自动消失、点击可提前关闭。主机编辑器也有自己的「测试连接」（新建与编辑都有）：按**表单当前值**经草稿探测通道（`POST /probe`，一次性连接、不碰池与存储）实连，新建未保存的主机也能测 |
| 主机密钥不匹配就地恢复 | 凡可能吃到密钥拒绝的界面（新建远程工作区、目录浏览器、默认目录选择器、两处「测试连接」）错误态就地展开双指纹（`code: 'hostKeyMismatch'` + 结构化 `mismatch` 字段，不解析文案）与「忘记此主机密钥并重试」——确认（含中间人警示）后清记录并自动重试刚才的操作，不再指回面板当死路 |
| 编辑器内选默认目录 | 「选择…」不再要求先保存主机：表单填好连接信息即可打开目录选择器，经草稿通道浏览（浏览即实连），选完写回输入框、保存时规范化不变 |
| 连接指示 | 「已连接」状态内联在主机名之后；连接上有操作在飞时「断开」按钮禁用并给出提示 |
| 列表滚动视口 | 主机、端口转发、主机工作区清单**三个**列表超过 **5** 条即改为滚动（其中工作区清单在「浏览工作区」弹窗里，同样走 `CappedList`）；上限高度按**前 5 行实测高度**求和，不写死行高（行高会随描述、错误行、确认行与面板宽度变化）；无溢出时不预留滚动条位置 |
| 添加工作区双入口 | 占用两个 `directoryFlow` 插槽（侧栏与会话页 hero），以负优先级 `-100` 遮蔽部署自带的本地选择器而不卸载它 |
| 锚定菜单 | 「本地」（转交 DSH 原生选择器）与「远程」（新建远程工作区对话框）两行 |
| 新建远程工作区 | 选主机 → 逐级浏览远端目录 → 命名 → 挂载，一次完成；**先注册、后接纳**，避免以派生标题重复建条目。名称默认自动跟随当前文件夹名（根目录留空由服务端派生标题），手填非空即停止跟随，清空恢复 |
| 浏览目录对话框 | 主机卡片的「浏览目录」打开 `DirectoryBrowser`：逐级浏览、上传文件到当前目录、逐行下载文件、「挂载此目录」；成功后附能力提示。与「新建远程工作区」（`RemoteWorkspaceDialog`）是**两个组件**——后者只列目录、只为选路径 |
| 可写探测 | 浏览只做 realpath + readdir（**2 次往返**，`writable: null`）；可写性是**第二次请求**（`/ls?withWritable=1`）补上的：实测在同一条 SFTP 通道上建一个探针文件（**5–6 次串行往返**，故不进浏览路径、也不做 TTL 缓存）。三态渲染：可写无提示、不可写红字并**禁止创建 / 保存**、未判定「正在确认写入权限…」同样禁用（探测失败给原因 + 重试）——写入能力是 Agent 工作的前提，新建 / 保存不骑在猜测上 |
| 远程工作区标记 | 侧栏行、工作区选择器、会话页工作区按钮显示远端标记图标而非普通文件夹 |
| 主机别名标签 | `aliasTag`（**默认开启**）保持勾选时，挂载自该主机的侧栏工作区行在**名称下方**显示一枚小标签（内容为主机别名；小号字体、超宽省略、悬停完整别名、行自然长高不裁字），多主机工作区混杂时分辨归属；取消勾选保存即落盘 `false`、标签与行高放开一并撤除，重新勾上则删键回到默认。`~/.ssh/config` 回退主机不出现该字段、不画标签 |
| 停用置灰 | `/status` 下发 `workspaces[].sessionIds`，停用工作区的**会话行**也一并置灰且整行不可点（`pointer-events: none` + `setElementInert`）；工作区标题行只让按钮失效、标题本身仍可展开——那是看清「保留了哪些会话」的唯一途径 |
| 文件树与预览 | 「工作区文件」侧栏直接列出远端目录，文本预览经 SFTP 读取 |
| `@` 远程引用 | 补全候选来自**远端**目录（递归索引 + 模糊排名，含 `/` 逐级下钻，目录符号链接不跟随），选中插入 `@相对路径` |
| 拖拽 / 右键进任务 | 文件与文件夹可直接拖到聊天输入框（悬停虚线高亮，松开插入引用 chip），或右键「添加到任务」 |
| 浮动远端工作区 | 项目自己的 SSH 远端配置在该项目的 ⋯ 菜单里（不占固定行）；选中后不透明卡片从左侧滑入、盖住侧栏列表，卡内是该工作区的**原生行**，全部原生交互与其它插件注入的菜单项照旧；另有添加 / 管理对话框、自动命名、排序、测试连接、清理失效条目 |
| 持久远端会话区 | 只读列出当前打开的持久 shell；列表为空时整区不渲染 |
| HMR 幂等 | 拖入一个文件只生成一个 chip：已处理事件集合挂在全局并以事件对象为键，一次派发只被消费一次 |

详见 [ui.md](./ui.md)。

## 七、主机与安全

| 功能 | 说明 |
| --- | --- |
| 主机来源 | `$DSH_HOME/dsh-ssh.json` 优先，缺失时回退读取 `~/.ssh/config` 的具体 `Host` 块；已配好的主机无需重复配置 |
| `~/.ssh/config` 只读 | 面板不改写 `~/.ssh/config`；与存储同名的主机以存储为准；带 `proxyJump` / `ProxyCommand` 的主机在解析时**明确拒绝**并说明原因 |
| 认证方式 | `key`（含 `keyPath` 与口令）/ `password` / `agent`（含 `agentPath`） |
| 凭据加密 | 密码与私钥口令存进 `dsh-ssh.json` 的 `secrets` 段，AES-256-GCM，密钥为 `$DSH_HOME/dsh-ssh.key`（仅本用户可读）；**从不回传浏览器**，编辑时留空表示保留原值 |
| 明文迁移 | 老版本留在共享存储里的明文凭据在启动时一次性搬进加密段，best-effort——读不懂的存储原样放过而不是覆盖 |
| 主机密钥 TOFU | 首连记录服务器主机密钥 SHA256 指纹；之后指纹变更**拒绝连接**并提示新旧指纹（结构化随错误响应传递），防中间人；主机重装后就地「忘记此主机密钥并重试」（各对话框 / 卡片 / 编辑器错误态内）或面板「忘记主机密钥」重新信任。草稿探测连接只验证不记录（不写 TOFU，防孤儿指纹） |
| 文件权限 | 存储文件 0600、目录 0700（POSIX）；旧文件补一次 `chmod`（best-effort，win32 上 mode 语义有限，不能因此阻断） |
| 并发写 | `mutateHosts` 原子读改写 + 零依赖文件锁，避免面板与工具同时改存储时丢更新 |
| 路由加固 | 默认仅回环来源 + `Host` 头必须是本端口的回环拼写（堵 DNS rebinding）+ 写操作要求 JSON `Content-Type`；`allowLan` 生效（显式 true，或 webserver 绑 `0.0.0.0` 时的缺省）后来源放宽到私网、`Host` 接受本机地址 / `allowedHosts` / 私网 IP 字面量，主机名只认名单（未配置 `allowedHosts` 时继承启动参数 `--trusted-host` 的受信任域名，显式配置优先）；`/download` `/upload` 另行各自施加双重校验 |
| 连接复用与回收 | 每别名一条长连接；空闲 **30 分钟**回收，有操作在飞的连接不回收；握手超时 **15 s**、keepalive **15 s**、扫描周期 **60 s** |
| 能力探测 | 挂载时一次往返探测 `rg` / `git` / `inotifywait`，只把**已知缺失**的项报成提示（探测不出来不算失败）；经**原始连接**探测，绕开停用围栏 |

详见 [hosts.md](./hosts.md) 与 [protocol.md](./protocol.md)。

## 八、配置项

| 字段 | 默认 | 含义 |
| --- | --- | --- |
| `enabled` | `true` | 总开关；`false` 时插件完全不安装 |
| `announceToAgent` | `false` | 是否向每个 agent 注入能力说明（系统提示词段落） |
| `engine.idleTimeoutMs` | `1800000` | 连接空闲超过该时长后回收（毫秒） |
| `engine.connectTimeoutMs` | `15000` | 单次 SSH 握手超时（毫秒） |
| `engine.keepaliveIntervalMs` | `15000` | keepalive 心跳间隔（毫秒） |
| `engine.sweepIntervalMs` | `60000` | 空闲连接扫描周期（毫秒） |

`engine` 下四项均为可选，非法值回落默认，通常无需配置。

面板里另有 `forwards.autoStart`（启动时自动开启已存隧道），写在存储里而非插件配置。

## 九、依赖与降级矩阵

远端主机**不需要**装任何本插件的东西，但有三项工具决定部分能力是否满血：

| 远端依赖 | 影响的能力 | 缺失时的表现 |
| --- | --- | --- |
| `ripgrep`（`rg`） | `glob` / `grep` | 命令以退出码 **127** 失败，附安装提示（`sudo apt install ripgrep` / `brew install ripgrep`）；工具层呈现为带提示的失败 |
| `git` | 「变更」面板的回合快照与 diff | 按「无仓库」降级：只列文件工具改动，每回合一条 warn，**不阻断会话** |
| `inotifywait` | 文件树 / 预览的变更自动刷新 | 回退到轮询（基础 2 s，空闲退避至 10 s），几秒延迟 |
| `posix-rename@openssh.com`（服务器扩展） | 原子写入 | 退化为「先删后改名」，此时写入不再原子 |

前三项在挂载时探测，缺失项在挂载结果与面板里直接提示。全部**本地**工作区不受任何影响。

## 十、明确的边界

不支持的，以及为什么：

| 边界 | 说明 |
| --- | --- |
| 跳板机 / `ProxyCommand` | 引擎只直连目标主机（`ssh2` 未接 `proxyJump`）。带 `proxyJump` / `ProxyCommand` 的主机在解析时**明确拒绝并说明原因**，而不是悄悄按直连去试 |
| 文件名编码 | SFTP 只给字节，`readdir` 默认按 UTF-8 解出名字；传 `encoding: 'buffer'` 或具体编码时按该编码转换。非 UTF-8 文件名（如 GBK 主机的历史文件）在所有显示路径上都按 UTF-8 解读，可能出现乱码 |
| 远端命令的沙箱 | 远端命令以远端登录用户权限运行，**本机沙箱策略不适用**——这是设计取舍，不是缺口 |
| 下载整个目录 | 浏览器端只支持单文件下载；整棵树用 `recursive` 上传或 `ssh_workspace_exec` 打包 |
| 读取不受围栏限制 | 写入围栏只约束写与删；读取任何路径都允许（与部署本地后端的口径一致） |
| `inspectForeground` 精度 | 远端 PTY 无法廉价读等价信息，宁可答「未知」也不猜 |

## 相关

- [architecture.md](./architecture.md) — 这些功能是怎么实现的
- [tools.md](./tools.md) — 十一个工具的参数与返回
- [ui.md](./ui.md) — 界面上的出入口与交互
- [hosts.md](./hosts.md) — 主机配置与认证
- [troubleshooting.md](./troubleshooting.md) — 出问题时怎么查
- [根 README](../README.md)
