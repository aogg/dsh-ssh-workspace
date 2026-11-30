# Agent 工具参考

> 定位：十一个 `ssh_workspace_*` 工具的用途、参数与返回。

这些工具都不复制文件能力：文件内容由 `ctx.fs`（SFTP）服务，`read` / `write` /
`edit` 已经能在远端工作区工作；会话工作区为 `ssh://` 时，pwsh / bash 工具的
命令也由本插件路由到远端执行，glob / grep 的 ripgrep 与工作区变更追踪的 git
同样（走 `ctx.subprocess` 接管）。工具补齐的是主机发现、挂载/卸载、状态，
以及**不依赖挂载的远端命令执行**。

## ssh_workspace_hosts

列出可用主机：存储条目 + `~/.ssh/config` 的具体 Host 块。

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `query` | 否 | 大小写不敏感，匹配 alias / host / user / description / tags |

返回 `hosts[]`，每项含 `alias`、`host`、`port`、`user`、`auth`
（`key` / `password` / `agent`）、`keyReady`、`source`（`store` / `ssh-config`）、
`description`（无则为空，不会出现 `undefined` 字段）、`tags`、`agentForward`、
`compress`、`os`（主机钉死的操作系统，`win` / `mac` / `linux`；未钉的主机没有
该字段，引擎按连接探测登录 shell——见 [hosts.md](./hosts.md)）、
`bashPath`（主机钉死的 bash 可执行文件路径，win 主机的方言分派用它；未钉则无
该字段）。

## ssh_workspace_bash

**探测或部署** Windows 类型主机的 POSIX bash 运行时。探测是连接时自动发生的，
但只发生在 cmd 登录 shell（钉了 `win` 或探测出 cmd）的主机上——POSIX 登录
shell 的主机（钉了 `mac` / `linux`，或探测出 POSIX 登录 shell）不做任何 bash
探测、直接按 POSIX 分派，cmd 语法的探测命令绝不会发往它（结果按连接缓存）；
这个工具把两件事变成**显式入口**：让模型能问「这台主机现在按什么方言分派」，
以及在探测不到 bash 时**部署**钉版载荷。

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `alias` | 是 | 主机别名 |
| `action` | 是 | `detect`（探测并报告）或 `provision`（部署钉版载荷） |
| `payloadPath` | 否 | 仅 `provision`：本机（DSH 宿主侧）已备好的钉版归档绝对路径（字节必须与 pin 的 sha256 一致，离线 / 镜像场景用）；缺省从钉死的 URL 下载 |
| `force` | 否 | 仅 `provision`：已有的部署即使回执匹配也重建 |

**探测（`detect`）**：解析顺序为 ①主机条目 `bashPath`（面板手填，最高优先）→
②已部署的载荷（`bashProvisioned`）→ ③自动探测（先扫 **Niubash 三级默认放置**
——该主机的项目工作区根逐个、`%USERPROFILE%\.dsh\runtimes\plugins\dsh-ssh-workspace\niubash`、
旧部署根 `%USERPROFILE%\.dsh-ssh-workspace\bash\<版本>`，要求 (`manifest.json` 或
部署回执 `.provisioned.json`) 与 bash.exe 都在；再扫固定候选路径：Git for Windows
两种布局、用户级 Git、scoop
shim、chocolatey、MSYS2 两处，外加 `where bash` 扫 PATH，**排除 WSL 的
`System32\bash.exe` 与 Store 别名**）。每个候选都要**实际执行** `bash --version`
验证（exit 0 且输出含 bash），文件存在不算数。返回
`bash: { path, source: pinned|provisioned|detected, version }` 与
`dialect`（`posix` / `cmd`）；一个都没有时 `dialect` 为 `cmd` 并提示可
`provision`。

**最近校验（`verify`）**：detect 输出还带 `verify`——本进程最近一次解析的
实测记录：`ran`（没解析过就如实 false）、`hit`（最终命中的 source / 路径 /
耗时）、`tried`（按序尝试过的候选及各自成败）、`failures`（最近几次失败的
结构化明细：路径、rung 来源、退出码、stderr 末尾 ≤200 字符、耗时、是否超时）。
此前一次验证失败只在内部变成一个 `undefined`，主机静默回落 cmd.exe 毫无痕迹；
现在「为什么落到 cmd」可以直接读出来。面板「初始化 Niubash」弹窗的
`/niubash/status` 回答里的 `lastVerify` 是同一份事实（内存缓存，不进主机
库；rung2 主机记录实测失败时同步发一条 `degraded` 诊断）。

**部署（`provision`）**：DSH 宿主侧取得钉版归档——来源顺序为 `payloadPath`
本机副本 → **包内暂存归档**（打包期 `prepack` 从 GitHub 最新 release 拉取并
暂存进 `runtime/niubash/`，digest 与包内 `manifest.json` 一致时直接使用，
**完全离线**）→ 从钉版 URL 下载 → node:crypto 校验 sha256 与字节数 →
**本机**解包（node 内建 zlib + tar 解析，支持普通文件 / 目录 / 硬链接三类
成员；绝对路径、`..`、盘符、ADS 等危险成员名直接拒绝）→ 经插件现有 SFTP
通道把解包后的目录树整棵上传到远端部署根（先传 `.stage-…` 兄弟目录再
rename 发布，中断不会留半个版本）→ 远端执行 `<bash> --version` 做完整性
确认 → 回执 `.provisioned.json` 与 `manifest.json` 副本写在树内 → 版本与
路径记入主机条目（`bashProvisioned`）。**红线：远端侧全程只接触 SFTP 写入
与 bash 自身**，不用远端 tar.exe / PowerShell Expand-Archive / bitsadmin /
curl。部署成功后该主机立刻按 POSIX 分派，且载荷自带的 rg / git 随之进入
PATH（远端搜索与变更追踪也随可用）。

这个工具部署到**旧部署根** `<HOME>\.dsh-ssh-workspace\bash\<版本>`（历史
形状不变）；面板「初始化 Niubash」弹窗走的是 **Niubash 三级放置路径**
（项目工作区 / 用户目录 / 自定义，见 [hosts.md](./hosts.md)），二者共用
同一部署器与记录字段。

pin 的来源：打包期脚本（`scripts/stage-niubash.mjs`，npm `prepack`）拉取
unixwin/niubash 的**最新 release** win-x64 便携包，校验后暂存进
`runtime/niubash/` 并生成 `manifest.json`（url / releaseTag / version /
assetFile / sha256 / bytes / stagedAt + executableRelativePath /
executableSha256）；运行时**优先读包内 manifest** 派生 pin，manifest 缺失
（开发者裸仓库）才回退内置 v1.5.0 常量 + 在线下载。`npm pack --dry-run`
（含 `npm run check`）自带离线 guard：绝不联网，只校验已暂存内容。

返回 `ok`、`action`、`alias`、`dialect`、`bash?`、
`provisioned?`（`reused` / `path` / `root` / `version` / `files` / `bytes` /
`verify`）、`error`。已有匹配版本的部署时重复 `provision` 直接复用（仍会
`--version` 实测）；回执不匹配又没给 `force` 时明确报错。

两个动作都执行远端命令（探测跑 `--version`、部署写树并执行 bash），因此与
`ssh_workspace_exec` 共用同一套远端命令模式门禁（`read-only` 拒绝）。

## ssh_workspace_mount

把远端目录挂载为工作区。挂载前会先 `stat` 验证目录**真实存在且是目录**，
失败返回明确错误（`no such directory on <alias>: <path>`）。

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `alias` | 是 | 来自 `ssh_workspace_hosts` |
| `remotePath` | 是 | 远端绝对目录路径，如 `/home/user/project` |
| `title` | 否 | 工作区显示名（默认取目录名） |
| `register` | 否 | 是否同时登记为持久工作区（默认 `true`） |

返回 `ok`、`workspacePath`（`ssh://` 拼写，可直接用作会话工作区）、`title`、
`registered`、`workspaceId`、`entryCount`、`error`。
登记失败时仍挂载在进程内，`error` 给出登记失败的原因。

## ssh_workspace_unmount

停用一个已挂载的远端目录。**默认不删除任何东西**：工作区记录保留（侧边栏那一行
仍在，置灰且按钮不可点），会话也**保留不归档**——记录还在，那个分组就还在，把会话藏起来
等于把用户特意保留的分组清空。

停用后该工作区内的**所有操作都被拒绝**——读文件、列目录、写、变更监视、执行命令、
开终端、跑 glob / grep / git、传输文件；SSH 连接本身保留（主机面板、
不带 cwd 的 `ssh_workspace_exec`、端口转发都照常可用）。

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `workspacePath` | 是 | `ssh_workspace_mount` 返回的 `ssh://` 路径 |
| `mode` | 否 | `detach`（默认，保留工作区记录）或 `deregister`（同时删除记录） |
| `archiveSessions` | 否 | 是否归档会话。**默认跟随模式**：`detach` 为 `false`，`deregister` 为 `true`。显式传值优先 |

返回 `ok`、`mode`、`wasMounted`、`deregistered`、`archived[]`（成功归档的会话 id）、
`archiveFailed[{ sessionId, error }]`、`error`。

**两个模式的作用范围**（这是最容易搞错的一点）：

| 模式 | 工作区记录 | 侧栏那一行 | 主机工作区对话框里那一行 | 会话 |
| --- | --- | --- | --- | --- |
| `detach`（默认） | 保留 | 保留，置灰且按钮不可点 | 保留，可「启用」 | **保留，不归档** |
| `deregister` | 删除 | 消失 | **消失** | 归档 |

「保留记录却不保留会话」是自相矛盾的：`detach` 留住侧栏那个分组，就是为了让用户还能
点开它；归档等于把分组内容清空——行还在，点开却是空的，比删掉更让人困惑。所以归档
跟随「删除记录」，而不是一个独立开关。

`deregister` 会同时清掉**持久停用清单**与**运行时围栏**两处标记。只删记录而不清
标记，会留下一个「弹窗里还挂着启用按钮、实际任何地方都不存在」的工作区，而这个
路径的运行时围栏又拒绝一切操作——用户无从恢复。`forget` 作为旧拼写被接受并归一化
为 `deregister`，两者不会各自漂移。

**归档是逐个进行的，失败不中断**：有正在跑回合 / 子智能体 / 后台任务的会话会被
registry 拒绝（这是它的文档化行为，本工具不传 `stopActivity`，因为卸载工作区不等于
要求中止正在进行的对话）。被拒的会话留在列表里，并逐条出现在 `archiveFailed`。

> 本工具**没有**「删除会话」选项。DSH 没有公开的会话删除 API，绕过服务层直接
> unlink 会话日志会留下孤儿数据，所以归档是这里能给出的最强且可恢复的语义。

## ssh_workspace_enable

把一个被停用的工作区重新挂载，并取消归档它的会话。这是 `detach` 的逆操作。

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `workspacePath` | 是 | 之前停用的 `ssh://` 路径 |
| `unarchiveSessions` | 否 | 是否取消归档会话（默认 `true`） |

返回 `ok`、`workspacePath`、`registered`、`unarchived[]`、
`unarchiveFailed[{ sessionId, error }]`、`error`。

启用前会先 `stat` 验证远端目录仍然存在——否则会得到一个「看起来在服务、实际
ENOENT」的工作区。工作区记录若已被 `deregister` 模式删掉，会重新
`createCanonical` 建一条。

## ssh_workspace_status

无参数。返回当前挂载点 `mounted[]`、**已停用**的工作区 `disabled[]`、活动连接
`connections[{ alias, state, inFlight }]`（`state` 为 `connected` / `broken`）、
打开中的端口转发 `forwards[]`、持久会话 `shells[{ alias, session, alive }]`、
最近的诊断事件 `events[{ at, kind, message, alias? }]`，
以及 `fsPatched`（远端服务是否在役）。

`mounted` 与 `disabled` 是互斥的两个集合：停用会把路径从前者移到后者。

`events` 是最多 10 条、最新的在后的状态转换记录（`kind` 为 `connect` / `disconnect` /
`reconnect` / `degraded` / `forward`）。它存在的理由是这个部署里 `ctx.logger` 没有出口：
宿主不装 console exporter，`debug` 级别又低于所有 exporter 的默认级别，所以**这是唯一
能被用户读到的连接历史**。排查「为什么刚才断了」「为什么文件树不刷新」先看这里——
`degraded` 表示 `inotifywait` 推送失效退回轮询，或大文件读取退回了共享 SFTP 通道。

## ssh_workspace_exec

**在远端**执行 shell 命令，不依赖工作区挂载：主机巡检、挂载前查看目录、
会话工作区之外的路径都走它（工作区内的日常命令直接用 pwsh / bash 工具，
`ssh://` workdir 已被路由到远端）。

每次调用是一个**全新进程**：`cd`、导出的变量、后台任务都不会保留。需要保留
状态时用 `ssh_workspace_shell`。

命令按**主机的命令方言**执行。方言判定顺序：主机条目 `os` 字段（面板编辑器
可选 win / mac / linux，见 [hosts.md](./hosts.md)）先定操作系统；`mac` /
`linux` 直接按 POSIX；`win`（或探测出 cmd 登录 shell 的主机）**先看有没有
POSIX bash**——解析顺序为 `bashPath`（手填）→ 已部署载荷（`bashProvisioned`）
→ 自动探测（固定候选路径 + `where bash`，排除 WSL 启动器），每个候选都要
`--version` 实测——有 bash 就按 POSIX 派发（命令经 `bash -s` 从 stdin 喂入，
POSIX 语法：`ls`、`grep`、`|` 管道都可用），一个都没有才回退 cmd.exe（命令按
cmd 语法写：`where`、`if not exist … mkdir`、`set "K=V"`；带 `cwd` 时插件用
`cd /d "D:\path" &&` 切目录）。可以用 `ssh_workspace_bash action=detect` 随时
确认当前生效的方言与 bash 路径。登录 shell 被改成 PowerShell 的主机**当前
不适配**：钉了 `win` 也好、探测也罢，cmd 语法到 PowerShell 登录 shell 里都会
失败——把该主机默认 shell 改回 cmd.exe 即可恢复。

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `alias` | 是 | 主机别名 |
| `command` | 是 | 远端 shell 命令（主机方言） |
| `cwd` | 否 | 远端工作目录 |
| `timeoutMs` | 否 | 超时毫秒（默认 60000）；`run_in_background` 时忽略 |
| `run_in_background` | 否 | 作为后台任务启动，立即返回 job id |

返回 `success`、`exitCode`（整数或 null）、`timedOut`、`stdout`、`stderr`、
`truncated`、`durationMs`、`error`；后台模式下额外返回 `jobId`，用
`job_output` / `job_kill` 收集与终止。部署没有 `ctx.jobs`（或该 owner 无控制器）
时自动内联执行，不会返回无人能读的 id。

**`cwd` 落在已停用的工作区内时调用被拒绝**；不带 `cwd`（登录目录）或 cwd 在工作区
之外照常执行——这正是「停用工作区但保留 SSH 连接」的含义。

## ssh_workspace_shell

在**持久**的远端 shell 里执行命令：同一 (主机, 会话名) 上维持一个登录 shell，
`cd`、导出的变量与后台任务跨调用保留，等同于一直使用同一个终端。

shell 方言**跟随主机**：主机条目钉了 `os` 就按它定（mac / linux → POSIX），
没钉则连接时探测并缓存——Linux/macOS 主机是 POSIX `sh`（`sh -l` 登录 shell）；
Windows 类型主机**有 POSIX bash 时直接以该 bash 启动会话**
（`bash --noprofile --norc`，win 没有登录 shell 概念、进程直接启动；`cd` 用
POSIX 拼写，盘符路径写作 `D:/code`；探测顺序与 exec 一致，可用
`ssh_workspace_bash action=detect` 确认），**没有 bash 时是 `cmd.exe`**（没有
login shell 概念，直接启动；给 `cwd` 时用 `cmd /k cd /d "D:\path"` 先切盘符目录
再保持交互，命令按 cmd 语法写）。即使本机是 Windows 也请按**远端**方言写命令：
POSIX 主机与有 bash 的 win 主机写 POSIX 语法，没有 bash 的 win 主机写 cmd 语法。
部署自带的 persistent bash / pwsh 工具按本机方言构造命令行（Windows 上是
PowerShell），无法驱动远端主机，因此本插件单独提供这个工具而不是接管它们。

退出码的取回方式方言各自处理：POSIX 用 `$?`，cmd 用 `%ERRORLEVEL%`
（标记行单独成行——cmd 按行解析并展开 `%VAR%`，标记行展开时上一行命令已跑完）。

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `alias` | 是 | 主机别名 |
| `command` | 否 | 远端方言的 shell 命令；`close: true` 时可省 |
| `session` | 否 | 会话名（默认 `default`），不同名字互不干扰 |
| `close` | 否 | 关闭该会话并释放，而不是执行命令 |
| `timeoutMs` | 否 | 等待命令结束的毫秒（默认 60000） |

返回 `ok`、`output`、`exitCode`、`session`、`reused`（本次调用是否复用了已有
会话）；关闭时返回 `closed`（关闭的会话数）。

退出码通过命令行末尾追加的标记行取回：PTY 没有独立退出通道，退出码被立即
捕获并随标记一起打印，因此输出里的标记行不会混进 `output`。

### Windows 主机上哪些能力可用

Windows OpenSSH 默认登录 shell 是 cmd.exe，本插件按主机条目的 `os`（钉了就
按它）或连接探测分派方言：**有 POSIX bash 就按 POSIX 派发**（探测顺序
`bashPath` → 已部署载荷 → 自动探测，候选逐个 `--version` 实测；结果有连接级
缓存），**一个都没有才按 cmd 派发**（探测失败一律按 POSIX 兜底，不会炸通道）。
部署了钉版载荷的主机，载荷自带的 rg / git 会随 PATH 前缀生效：

| 能力 | Windows 主机（有 bash） | Windows 主机（无 bash，cmd） | 说明 |
| --- | --- | --- | --- |
| read / write / edit / stat / 列目录 / 传输 | 可用 | 可用 | 纯 SFTP，与 shell 方言无关 |
| 挂载 / 卸载 / 状态 / 端口转发 | 可用 | 可用 | 同上 |
| ssh_workspace_exec / shell / 终端 | 可用（POSIX 语法） | 可用（cmd 语法） | 有 bash 时命令经 `bash -s`（stdin 喂脚本）执行；无 bash 时 `cd /d` 切盘符 |
| glob / grep（远端 rg） | 可用（部署载荷后随载荷可用；否则需远端自装 rg） | 可用（需远端装 rg） | 子进程桥按对应方言拼脚本 |
| 工作区变更追踪（远端 git） | 可用（部署载荷后随载荷可用；否则需远端自装 git） | 可用（需远端装 git） | scratch 暂存镜像固定用 POSIX `/tmp`，Windows 主机上该镜像目录不可用——git 本体可用，宿主 scratch 的镜像 staging 不生效 |
| 变更监视（inotifywait） | 不可用 | 不可用 | Windows 无 inotifywait，自动回退轮询 |
| 登录 shell 改成 PowerShell 的主机 | **不适配** | **不适配** | 钉 `win` 或探测都会按 cmd 派发，但 cmd 语法进 PowerShell 登录 shell 仍会失败 |

限制的根因写一句就够：PowerShell 既不认 `export` / `command -v` 也不认
`set "K=V"` / `where` 的 cmd 语义，暂不为它出第三套拼法；需要时把主机默认
shell 改回 cmd.exe（注册表 `DefaultShell`）。

## ssh_workspace_transfer

在**本机与远端**之间经 SFTP 双向拷贝文件，字节不经过对话内容。适合推送构建
产物、拉取日志；**不**用于编辑文件（挂载工作区里的 read / write / edit 已经
直接读写远端）。

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `alias` | 是 | 主机别名 |
| `direction` | 是 | `upload`（本机 → 远端）或 `download`（远端 → 本机） |
| `localPath` | 是 | 本机绝对路径（上传的源 / 下载的目标） |
| `remotePath` | 是 | 远端绝对路径（上传的目标 / 下载的源） |
| `recursive` | 否 | 上传整个本地目录树（仅 `upload`） |
| `stallTimeoutMs` | 否 | 停滞超时毫秒：连续这么久**没有任何 SFTP 响应**即失败（默认 30000） |
| `timeoutMs` | 否 | 单文件传输总超时毫秒，硬上限（默认 600000；递归上传按**每个文件**各算一份） |

返回 `ok`、`bytes`、`files`（递归时）、`error`。

### 双超时语义

每个传输受**两道超时**约束，先到者先报错：

- **停滞超时（`stallTimeoutMs`，默认 30 秒）**：每一次 SFTP 操作（open / read /
  write / close / rename）都单独计时，任何 SFTP 响应（成功或报错都算）都证明
  链路活着并重置计时。它存在的原因是实测：连接死亡**不会**让挂起的 SFTP
  promise 落定——曾有一个 420MB 的下载在传了 5MB 后永远卡住（连接早已恢复、
  调用仍悬挂 13 小时）。停滞报错形如
  `transfer stalled: no progress for 30s on "win" /tmp/x.tar (copied 5242880 bytes)`，
  带别名、远端路径与已传字节数。
- **总超时（`timeoutMs`，默认 10 分钟）**：无论有无进展，单文件超过即失败，报
  `transfer timed out: exceeded the 600s ceiling …`。递归上传对每个文件各给一份
  预算，不是整棵树共用一个。

超时等于一次**中止**：报错沿正常异常路径上抛，上传的暂存文件被清理、目标保持
旧内容，下载的本地暂存文件被删除；清理动作（关句柄、删暂存）本身也有 5 秒上限，
死链上收尾不再悬挂。非法取值（非正数、非数字）直接报错而不是静默回退默认值。
浏览器面板的 `POST /upload` 与 `GET /download` 流式路径受同样两道约束，可用同名
查询参数覆盖，缺省同上。

上传**先写同级暂存名再 rename 发布**：目标文件在被替换之前，读到的始终是旧
内容或完整新内容，不会是半截文件。上传失败会清掉暂存文件并保留目标原内容。
下载读至 EOF 而非依赖 stat 时的长度，因此传输期间变长的文件会被完整取回。
单文件上限 1 GiB。

上传的落点与 `write` 工具受**同一套**围栏约束，且在任何字节发出之前判定：

| 判定 | 依据 | 结果 |
| --- | --- | --- |
| 沙箱模式 | `mode-gate.js` 的 `writeModeRefusal`（与 `write` / `edit` 同一份代码） | `read-only` 与任何读不懂的模式一律拒绝 |
| 会话范围 | `workspaceWriteScopeRefusal`（同一份） | `workspace-write` 只允许会话工作区内（或该主机 `/tmp`） |
| 挂载根 | `assertWithinRemoteRoots`（同一份） | 未挂载路径拒绝 |
| 符号链接落点 | `assertFencedRealpath`（同一份） | 父目录经 symlink 逃逸到挂载根外时拒绝 |

也就是说：`write` 会拒绝的落点，上传同样拒绝，措辞与错误码一致。此前上传缺后两道，
实测能把字节写到未挂载的 `/etc/cron.d/…`，而 `write` 到同一拼写报
`FS_OUTSIDE_WORKSPACE`——那个分叉已经不存在。递归上传（`recursive: true`）对**每一个
创建的目录**也做同样判定，所以一个空目录树也不会先落下一个越界的空目录。
`roots` 未提供时围栏跳过：那意味着调用方无法回答「本部署服务哪些目录」，此时按
纯字节搬运对待（单元测试用的就是这一形态）；生产调用方（工具与浏览器上传路由）都
传 `router.roots`。

浏览器端另有 `GET /download?alias=&path=` 流式路由：文件选择对话框里每个文件行
有下载按钮，走这条路由把字节直接写进响应（不是 JSON），交给浏览器保存。它自行
施加回环来源与 `Host` 头双重校验，只接受 GET。
浏览器面板的**上传**走 `POST /upload`：它过挂载根与符号链接落点两道围栏（与
`write` 相同的判定），但**不过**会话模式与范围——那是用户自己在面板上的动作，模式约束的是
agent。用户把会话切成「仅可查看」不会让面板的上传按钮失效，这与本地文件面板不受
`ctx.fs` 沙箱约束是同一件事。

## ssh_workspace_forward

把远端端口映射到本机（等价 `ssh -L`）：远端 dev server 变成可打开的
`http://localhost:<port>`。映射骑在连接池里的 SSH 连接上，连接断开即自动关闭；
重复映射同一目标返回已有条目。注意远端应用可能有自己的 host / 回调白名单
（Vite 的 `server.allowedHosts`、Next 的 `allowedDevOrigins`、OAuth 的
redirect URI），需要一并放行 localhost。

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `alias` | 是 | 主机别名 |
| `remotePort` | 是 | 远端端口 |
| `localPort` | 否 | 本地端口，默认同远端；被占用时自动另选，传 0 由系统分配 |
| `remoteHost` | 否 | SSH 服务端拨号的目标（默认 `127.0.0.1`） |
| `localHost` | 否 | 本地监听地址（默认 `127.0.0.1`，仅本机；`0.0.0.0` 暴露到局域网） |

## ssh_workspace_unforward

关闭一条端口转发并释放本地端口。

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `id` | 是 | 来自 `ssh_workspace_forward` 或 `ssh_workspace_status` |

## 通用约定

- 路径一律使用 `ssh://` 实际拼写（不含显示用的 `@`）；
- 错误语义与 `ctx.fs` 同一套（`FS_*` 码，另加远端专用的 `FS_OUTSIDE_WORKSPACE`），
  写入围栏对工具触发的写同样生效；`read-only` 会话会拒绝远端 `write` / `edit`
  （`FS_SANDBOX_DENIED`），`ssh_workspace_transfer` 的**上传同样是写入**，也受该模式约束
  （工具自己从会话解析 `sandboxPolicy`，因为它不经 `ctx.fs`）；下载只读远端、写本机，
  因此在 `read-only` 下照常可用；
- **命令执行同样受模式约束**：`ssh_workspace_exec`、`ssh_workspace_shell` 在 `read-only`
  下直接拒绝（返回 `success: false` / `ok: false`，文案自述原因与出路），因为本机沙箱跨不过
  SSH，没有可用的围栏手段。`ssh_workspace_shell` 的 `close: true` 不受限——关闭不改变远端任何东西。
  这三处与 `write` / `edit` / 上传共用 `lib/mode-gate.js` 的判定，不会各自漂移；
- glob / grep 在远端工作区调用**远端主机的 ripgrep**（需远端已安装 `rg`，
  缺失时命令以退出码 127 失败并附安装提示）；工作区变更追踪用**远端 git**
  （未安装时该功能自动降级，不阻断会话）。本地工作区不受影响。
- 挂载时探测 `rg` / `git` / `inotifywait`，缺失项在挂载结果与面板里直接提示；
  远端有 `inotifywait` 时变更监视走事件推送，否则回落到轮询。
- **已停用的工作区**对所有读写 / 命令 / 传输一律拒绝，错误信息会点名
  "the remote workspace is detached"；详见 [unmount-modes.md](./unmount-modes.md)。

## 相关

- [protocol.md](./protocol.md)
- [unmount-modes.md](./unmount-modes.md)
- [根 README](../README.md)
