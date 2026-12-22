<div align="center">
<img src="https://raw.githubusercontent.com/siqyka/dsh-ssh-workspace/main/docs/assets/header.png" alt="dsh-ssh-workspace header" width="840" />

# dsh-ssh-workspace

**把一台 SSH 主机上的目录，当作 DSH 工作区使用。**

`read` / `write` / `edit` 通过 SFTP 直接读写远端文件——
不需要手动同步、不需要挂载驱动、不需要装任何第三方文件系统。

[![version](https://img.shields.io/github/package-json/v/siqyka/dsh-ssh-workspace)](https://github.com/siqyka/dsh-ssh-workspace)
[![license](https://img.shields.io/github/license/siqyka/dsh-ssh-workspace)](https://github.com/siqyka/dsh-ssh-workspace/blob/main/LICENSE)
![node](https://img.shields.io/badge/node-%3E%3D%2020-brightgreen)
![dsh](https://img.shields.io/badge/DSH-%3E%3D%200.2.0--rc.1-blue)
![ssh2](https://img.shields.io/badge/ssh2-%5E1.17.0-lightgrey)

**已适配 DSH 0.2.2-rc.5**（2026-12-10 完成兼容性核对；支持范围 `>= 0.2.0-rc.1` 向上开放，旧版本继续支持）

**简体中文** · [English](https://github.com/siqyka/dsh-ssh-workspace/blob/main/README.en.md)

</div>

---

<table>
<tr>
<td align="center" width="33%">

**SFTP 直通**

读写编辑全程走 SFTP，
完整错误语义 + 原子写入

</td>
<td align="center" width="33%">

**远端执行**

shell / ripgrep / git
都落在远端主机上跑

</td>
<td align="center" width="33%">

**界面集成**

文件树、`@` 引用、拖拽进任务、
主机管理面板，开箱即用

</td>
</tr>
</table>

## 目录

- [概览](#概览)
- [快速开始](#快速开始)
- [主机管理](#主机管理)
- [配置](#配置)
- [Agent 工具](#agent-工具)
- [能力一览](#能力一览)
- [限制](#限制)
- [实现要点](#实现要点)
- [文档索引](#文档索引)
- [许可证](#许可证)

## 概览

工作区路径语法：

```
ssh://<主机别名>/<远端绝对路径>
例如  ssh://myserver/home/user/project
```

界面里这类路径**显示**为 `ssh://<主机别名>@/<远端绝对路径>`（别名后插入 `@`，
读起来像 SSH 地址）——侧栏工作区行的悬停卡片、右侧栏「文件」面板头部、
文档预览头部等处都是这种显示；复制与一切功能（挂载、文件操作、工具调用）
使用的仍是实际拼写 `ssh://<主机别名>/<远端绝对路径>`。

### 它解决什么问题

DSH 的所有文件操作都走 `ctx.fs`（`@deepseek-ai/dsh-fs`）这一个服务抽象。
本插件在这个抽象上增加了一个「远端半边」：

```
        DSH 工具层（read / write / edit / bash / glob / grep / 变更面板）
                                   │
                              ctx.fs 路由
                                   │
            ┌──────────────────────┴──────────────────────┐
            │                                             │
   ssh://<alias>/<path>                        其他任何路径（E:\…、/home/…）
            │                                             │
   本插件的 SFTP 后端 ──► SSH 主机              部署原有的本地（沙箱）后端
```

因此**本地工作区的一切照旧**，包括沙箱写入围栏、版本守卫、原子写入；
远端工作区则获得同一套工具和同一套错误语义。

## 快速开始

1. **安装**：打开官方桌面客户端，进入「设置」中的「插件」页面（或左侧导航栏的插件入口）；
2. **输入来源**：在插件管理界面的安装输入框中二选一，点击安装：
   - **npm 包**（走 npm 分发，支持锁定版本）：
     `@shiqyka/dsh-ssh-workspace`，或指定版本
     `@shiqyka/dsh-ssh-workspace@0.2.7`
     （[npm 页面](https://www.npmjs.com/package/@shiqyka/dsh-ssh-workspace)）；
   - **仓库地址**（从 Git 取最新代码）：
     `https://github.com/siqyka/dsh-ssh-workspace`
     （这种方式由插件管理器代为安装依赖；手动 clone 后 link 进 profile 才需要看下一节）
3. **重启**：安装完成后重启客户端，即可开始使用。

之后的使用流程：

```
「远程工作区」面板确认主机（首次可添加）
        │
        ▼
「添加工作区 → 新建远程工作区」选主机、浏览远端目录并挂载
        │
        ▼
在该工作区里新建会话 —— 文件读写、shell、搜索、变更追踪自动落到远端
```

### 从源码仓库使用

```bash
git clone https://github.com/siqyka/dsh-ssh-workspace.git
cd dsh-ssh-workspace
npm ci          # ssh2 是直接依赖，不随 clone 到位
```

装完重启客户端即可。

## 主机管理

主机记录存放在 `$DSH_HOME/dsh-ssh.json`；没有该文件时，会退回到读取
`~/.ssh/config` 里具体的 `Host` 块。因此**已经配好的主机无需重复配置**。

「远程工作区」面板里可以直接**添加 / 编辑 / 删除**主机，写回
`$DSH_HOME/dsh-ssh.json`（原子写入，保留文件里本插件不认识的字段）。
`~/.ssh/config` 中的主机是**只读回退**，面板不会修改那个文件；
与存储同名的主机以存储为准。密码 / 私钥口令**加密保存**在 `dsh-ssh.json` 的
`secrets` 段（AES-256-GCM，密钥是 `$DSH_HOME/dsh-ssh.key`，仅本用户可读），
且不会回传到浏览器，编辑时留空表示保持原值。
删除主机不会自动卸载已挂载的工作区，但那些工作区会因主机不存在而无法访问。

> 存储格式、`~/.ssh/config` 解析规则与凭据策略细节见 [docs/hosts.md](https://github.com/siqyka/dsh-ssh-workspace/blob/main/docs/hosts.md)。

### Agent 提示词三级配置

在面板为「全局 → SSH 主机 → 工作区」三级分别配置 glob 模式与脚本，命中的 md 文件
（dsh 本机上的）自动合并为该工作区内所有会话的系统提示词；下一级可按条禁用上一级，
支持「预览展开结果」实时查看将加载的文件清单。配置保存在 `dsh-ssh.json` 的
`agentPrompts` 段，旧文件无需迁移；保存后运行中的会话在下一个模型步自动生效。

四个入口：全局级在面板顶部的「**全局配置**」标签页里内嵌编辑（保存成功出 toast，
切走标签页会丢弃未保存的编辑）；主机级有两处——主机卡片「浏览工作区」之后的
「**Agent 提示词**」按钮（弹窗，标题带主机别名，所有主机都有，含只读的
`~/.ssh/config` 主机），以及主机「添加 / 编辑」对话框的「可选设置 → Agent 提示词」
（随表单保存）；工作区级从「浏览工作区」弹窗里那一行的「提示词」按钮打开弹窗。

> 三级配置、合并 / 禁用语义、脚本协议与刷新时机见 [docs/agent-prompts.md](https://github.com/siqyka/dsh-ssh-workspace/blob/main/docs/agent-prompts.md)。

## 配置

| 字段 | 默认 | 含义 |
| --- | --- | --- |
| `enabled` | `true` | 总开关 |
| `announceToAgent` | `false` | 是否向每个 agent 注入能力说明（系统提示词段落） |
| `allowLan` | 自动 | 局域网部署：**缺省跟随 webserver 绑定**——绑 `0.0.0.0` 时开启，其它（含未配置 webServer）保持仅回环；显式 `true` / `false` 优先 |
| `allowedHosts` | 跟随 `--trusted-host` | 额外放行的 `Host` 值（配合 `allowLan`）；**未配置时继承 DSH 启动参数 `--trusted-host` 的受信任域名**（`ctx.webStartup.trustedHosts`），显式数组（含 `[]` = 刻意不放行额外域名）优先 |
| `engine.idleTimeoutMs` | `1800000` | 连接空闲超过该时长后回收（毫秒） |
| `engine.connectTimeoutMs` | `15000` | 单次 SSH 连接握手超时（毫秒） |
| `engine.keepaliveIntervalMs` | `15000` | keepalive 心跳间隔（毫秒） |
| `engine.sweepIntervalMs` | `60000` | 空闲连接的扫描周期（毫秒） |

> `engine` 下四项均为可选（非法值回落默认），通常无需配置。

### 局域网部署（`allowLan`）

默认只接受**本机回环**访问（`127.0.0.1` / `::1` / `localhost`）。webserver 绑定
`0.0.0.0`、浏览器从局域网另一台机器访问时，请求会被 `forbidden: loopback-only`
拒绝——这是防 DNS-rebinding 的围栏，不是故障。

`allowLan` 是**三态**：显式 `true` / `false` 优先；都不写时**跟随 webserver 的绑定**
（`webserver.host === '0.0.0.0'` 视为开启，因为绑全接口本身就是「允许被别处访问」的
表态；绑回环或没有 webServer 时保持仅回环）。所以只绑 `0.0.0.0` 的部署**不需要**
额外配置就能从局域网打开面板。开启后：

- 来源地址放宽到**私网地址**（IPv4 `10/8`、`172.16/12`、`192.168/16`；IPv6 ULA
  `fc00::/7` 与链路本地 `fe80::/10`），公网地址仍被拒绝；
- `Host` 头接受三类值：**本机真实监听地址**（各网卡地址 + 端口，回环拼写始终有效）、
  `allowedHosts` 里配置的值、以及**私网 IP 字面量**（IPv4 可带端口；IPv6 带方括号，
  可带端口）。第三类是为 Docker 端口映射 / `ssh -L` / 反向代理准备的：浏览器发的是
  它拨号的那个地址（例如宿主的 `172.19.0.199`），而容器只看得见自己的网卡
  （`172.21.0.199`），按「必须是本机网卡地址」判定时这类部署会被全拒；
- **主机名**仍然只认名单里的：显式配置的 `allowedHosts`，或（未配置 `allowedHosts`
  时）DSH 启动参数 `--trusted-host` 登记的受信任域名——同一域名不必在命令行和插件
  两处重复登记。rebinding 攻击必须把攻击者自己的域名当 `Host` 发送，攻击者域名既不
  在启动参数里也不在 `allowedHosts` 里，所以防 rebinding 语义没有变；公网 IP 字面量
  也仍被拒绝；显式配置（含 `[]`）优先于继承；
- 被拒绝时服务端会写一条 warn 日志，带上 `mode`、来源地址、`Host` 与修复建议——
  响应体保持历史措辞不变（`forbidden: loopback-only` / `forbidden: unexpected Host
  header …`），排查请看日志；
- 若面板经一个本机网卡不知道的名字访问（局域网主机名、反代拼写），把它加进
  `allowedHosts`（大小写与首尾空白不敏感，可带端口也可不带）；
- POST 的 JSON content-type 校验、405/415 等其余防护不变。

安全语义的完整说明见 [SECURITY.md](./SECURITY.md)。

## Agent 工具

| 工具 | 用途 |
| --- | --- |
| `ssh_workspace_hosts` | 列出可用主机（store + `~/.ssh/config` 候选） |
| `ssh_workspace_mount` | 把一个远端目录登记为工作区，返回 `ssh://` 路径 |
| `ssh_workspace_unmount` | 停用远端工作区（默认保留记录与会话，可逆；勾选「同时删除记录」才归档会话并删除记录） |
| `ssh_workspace_enable` | 重新挂载被停用的工作区并取消归档其会话 |
| `ssh_workspace_status` | 当前挂载 / 停用列表、连接、转发与持久会话状态 |
| `ssh_workspace_exec` | **在远端**执行 shell 命令（可 `run_in_background`） |
| `ssh_workspace_shell` | 在**持久**远端 shell 里执行命令，状态跨调用保留 |
| `ssh_workspace_bash` | 探测 / 部署 Windows 主机的 POSIX bash（探测候选实测；部署走 SFTP 上传 + 远端自检，不碰远端 Windows 自带程序） |
| `ssh_workspace_transfer` | 本机 ↔ 远端传文件（SFTP，不经对话内容） |
| `ssh_workspace_forward` | 把远端端口映射到本机，返回可打开的 URL |
| `ssh_workspace_unforward` | 关闭端口映射并释放本地端口 |

> 工具的参数、返回字段与错误语义详见 [docs/tools.md](https://github.com/siqyka/dsh-ssh-workspace/blob/main/docs/tools.md)。

## 能力一览

> 完整的按域清单（含依赖、降级与边界）见 [docs/features.md](https://github.com/siqyka/dsh-ssh-workspace/blob/main/docs/features.md)。

### 远端文件

| 能力 | 说明 |
| --- | --- |
| 完整错误语义 | `read` / `write` / `edit` 全程走 SFTP，含 `FS_STALE_VERSION`、`FS_NOT_OBSERVED`、`FS_AMBIGUOUS_EDIT`、`FS_NOT_TEXT`、`FS_TOO_LARGE`、`FS_NOT_FOUND` 等 |
| 原子写入 | 先落同目录暂存文件再替换；优先 `posix-rename@openssh.com`，服务器不支持时退化为「先删后改名」（此时不再原子） |
| 换行符保真 | 编辑 CRLF 文件不会把它改成 LF |
| 二进制与编码 | 文本读取拒绝 NUL / 非法 UTF-8；`readBytes` 原样返回字节 |
| 写入围栏 | 远端写入只允许落在已挂载的远端工作区内，越界返回 `FS_OUTSIDE_WORKSPACE`；**「仅可查看」模式同样会挡住远端写入**（`FS_SANDBOX_DENIED`）。读取不受限制 |
| 大文件流式读取 | 预览与 `read` 按块（256 KiB）流式读取，不再整文件进内存 |
| 远端变更自动刷新 | 优先用远端 `inotifywait` 推送事件（即时、不受 mtime 精度限制）；未安装时回退到轮询——基础约 2 秒一次，空闲目录自适应退避（连续 15 轮无变更退至 5 秒、30 轮至 10 秒封顶），任一变更立即回到 2 秒；轮询路径下 SFTP 元数据无亚秒时间戳，同一秒内等长的连续改写可能不触发刷新，增、删、改名总能感知 |

### 远端执行

| 能力 | 说明 |
| --- | --- |
| shell 命令远端化 | 会话工作区是 `ssh://` 时，`pwsh` / `bash` 工具在远端执行——一次性命令、后台任务、超时与中止都按 DSH 的进程契约工作；本地 `workdir` 的命令不受影响。方言按主机判定：POSIX 主机走 POSIX shell；Windows 主机优先用远端自己的 POSIX bash（探测 → 可用 `ssh_workspace_bash` 部署 → 才回退 cmd.exe） |
| Windows 主机 bash 化 | win 主机按固定候选路径（Git / scoop / chocolatey / MSYS2）加 `where bash` 探测 POSIX bash，候选逐个 `--version` 实测、按连接缓存；探测不到可显式部署钉版载荷（niubash，DSH 侧下载/校验/解包，仅 SFTP 上传 + 远端 `--version` 自检），部署后远端 rg / git 随载荷可用；都没有才回退 cmd.exe（原 cmd 拼法不变） |
| Niubash 载荷化（打包拉取） | 打包期（npm `prepack`）自动向 GitHub 拉取 unixwin/niubash **最新 release** 的 win-x64 便携包，校验后随包分发（`runtime/niubash/` + 生成的 `manifest.json`）；幂等且离线 guard（`npm pack --dry-run` 绝不联网只校验），`NIUBASH_ARCHIVE` 可指向本地归档；运行时优先读包内 manifest 派生 pin，包内归档 digest 一致时部署**完全离线**，裸仓库回退内置 v1.5.0 常量 + 在线下载 |
| Niubash 三级加载路径与初始化弹窗 | win 主机的 Niubash 放置路径三选一：① `<远端项目目录>\.dsh\runtimes\plugins\dsh-ssh-workspace\niubash\`（挂载了项目工作区时可选）② `<远端用户目录>\.dsh\runtimes\plugins\dsh-ssh-workspace\niubash\`（默认推荐）③ 用户选择的目录（弹窗自定义输入）；解析已有 Niubash 时条目记录的路径优先，未记录则按 ①→②→③ 探测（`manifest.json` + bash.exe 都在且实测可用才算），旧部署根 `~/.dsh-ssh-workspace/bash/<版本>` 的既有条目继续兼容（记录路径仍被信任）。win 主机卡片有「初始化 Niubash」按钮：弹窗显示当前状态（未初始化 / 初始化中… / 已初始化：远端路径+版本+时间）、三选一放置路径、初始化结果（上传文件数/字节/远端校验）。部署是**服务端后台任务**：`niubash/init` 立刻返回任务快照，关弹窗 / 刷新页面都不取消它，只有 `niubash/cancel` 会；同一主机同一时刻只有一个任务，运行中的弹窗与面板主机卡片都显示进度，任务 settle 即停轮询 |
| Niubash 状态门控注入 | 会话工作区所在主机已初始化（或探测到三级路径之一可用）时，系统提示词公告后追加该主机的「Niubash 已初始化」段：远端目录地址、版本，与 ops 风格使用要点（本机 MSYS Bash 而非 Linux/WSL/PowerShell、workdir 接受 `D:/repo` 与 `/d/repo`、drive-less `/tmp` 不是合法 workdir、MSYS 路径拼写、空格引号、Bash 而非 PowerShell 语法、载荷自带 git/rg/awk 已入 PATH、远端不碰 Windows 自带程序）；**未初始化的主机一个字节都不加** |
| Niubash 自动部署勾选框 | win 主机编辑器新增「自动部署 Niubash」复选框（新建主机默认勾选，存量主机缺省不勾，已初始化置灰）：保存后与该主机每次新连接建立后，若无部署记录则在后台自动部署一次到默认目标 `<用户目录>\.dsh\runtimes\plugins\dsh-ssh-workspace\niubash\`（放置路径可在「初始化 Niubash」弹窗更改，弹窗三选一默认选中用户目录）；两处触发共享 in-flight 守卫，HTTP 响应与挂载流程都不等待，失败记诊断、不重试风暴 |
| 自动注入内容标签页 | 「自动注入内容」是面板的**独立标签页**，且是**左侧分组菜单 + 右侧单块内容**（一次只显示一块，不再整页平铺）：菜单两组——「注入内容」下是「工具公告」（`SSH_WORKSPACE_GUIDANCE` 全文）与「local-exec 技能」，「Niubash 使用要点」下每台 win 主机一项（别名 + 命中/未命中徽标，点开看该主机的 Niubash 注入段或未命中说明）；默认选中工具公告，当前项带 `aria-current`，窄容器靠 flex-wrap 把面板落到菜单下方。数据来自 `GET /api/dsh-ssh-workspace/injected`，首次切到该标签页才请求，失败显示错误 + 「重试」且不顶掉已显示内容 |
| 主机工作区清单 | 主机卡片的「浏览工作区」按主机列出已挂载与已停用的工作区：已挂载行可「提示词」「卸载」（两步确认 + 「同时删除工作区记录」），已停用行可「启用」，底部「挂载新目录…」转交该主机的目录浏览器；面板不再单列「已挂载 / 已停用」两个分区。主机被删除或改名后，失去归属的工作区由「配置」页新增的「未归属主机的工作区」分组兜底（同样可卸载 / 启用，但没有可转交的主机，因此没有「挂载新目录…」） |
| 主机级 Agent 提示词按钮 | 主机卡片「浏览工作区」之后的「**Agent 提示词**」按钮打开主机级提示词弹窗（复用同一个 `AgentPromptsEditor`，标题「Agent 提示词 · 别名」，保存走 `/agent-prompts/host`）；**所有主机都有**，含只读的 `~/.ssh/config` 主机——提示词配置按别名存在本机 `dsh-ssh.json`，与主机条目是否可编辑无关。按钮不进危险组，复用同一弹窗，遮罩 / 对话框总数仍是 10 |
| 主机表单必填 / 可选分区 | 编辑器分四组：连接 / 认证 / 操作系统（常显的必填项）与**默认折叠的「可选设置」**（备注、口令、Agent 地址、Bash 路径、Niubash 自动部署、默认目录、转发 ssh-agent、压缩传输、别名标签、主机级 Agent 提示词）。必填字段 label 文本一字不改、在其后追加 `*`，控件带 `aria-required`；折叠头是真 `button`（`aria-expanded` / `aria-controls`）并带「已填 N 项」徽标，内容区只在展开时渲染。操作系统留在常显区：它决定远端命令方言，藏起来会让新建 Windows 主机静默钉成 Linux |
| glob / grep 远端搜索 | 调用**远端主机上的 ripgrep（`rg`）**返回真实远端结果；远端未安装 ripgrep 时得到带安装提示的明确失败（退出码 127） |
| 变更追踪远端化 | 「变更」（deliverables）面板用**远端 git** 做回合快照与 diff——远端 shell 改的文件也会出现在变更列表（+N/−N、点开看 diff）；远端未装 git 时自动降级关闭，其余功能不受影响 |
| `local-exec` 技能自动注入 | 插件向**模型技能目录**自动注册 `local-exec` 技能（`userInvocable: false`，不进输入框技能菜单）：讲清「命令落点由 bash / pwsh 的 workdir 决定」——会话工作区是 `ssh://` 时显式传本地 workdir（如 `/tmp`）即在本机执行、不过 SSH，并覆盖通道辨析（exec / shell / glob-grep 桥 / 终端）、沙箱围栏与端口转发方向；面板「自动注入内容」标签页可只读查看全文 |

### 界面集成

| 能力 | 说明 |
| --- | --- |
| 新建会话可用 | 宿主机自带的 `node:fs/promises`（会话控制器 `mkdir`、注册表 `realpath` / `stat`）对 `ssh://` 路径同样走 SFTP，`node:path.isAbsolute` 判为绝对路径——可直接在远端工作区新建会话 |
| 重启后自动重新挂载 | 已登记的 `ssh://` 工作区在下次启动时从持久化 registry 恢复挂载 |
| 「工作区文件」侧边栏 | 文件树直接列出远端目录，文本预览经 SFTP 读取；`fs.fileUrl` 按契约返回远端执行世界的规范 `file:` URI |
| `@` 远程文件引用 | 聊天输入框的 `@` 补全候选来自**远端**目录（递归索引 + 模糊排名，含 `/` 逐级下钻，目录符号链接不跟随），选中插入 `@相对路径`，模型 `read` 读取的正是所选远端文件 |
| 拖拽 / 右键把文件加入任务 | 文件树的文件与文件夹可**直接拖到聊天输入框**（悬停显示虚线高亮，松开插入引用 chip），或**右键「添加到任务」**——与 `@` 补全选中效果完全一致 |
| 「添加工作区」远程入口 | 「添加工作区」按钮替换为锚定菜单：「新建本地工作区」（DSH 原生选择器；宿主只提供应用内浏览后端时自动降级为应用内「选择本地目录」对话框——逐级浏览、就地新建文件夹、确认选择，且能力类型会被记住，后续打开不再先失败一次）或「新建远程工作区」（选主机 → 逐级浏览远端目录 → 确认挂载；目录不可写时警告并拒绝创建） |
| 远程工作区专用标记 | 本插件创建的远程工作区在侧栏行、工作区选择器与会话页工作区按钮处显示远端标记图标，而不是普通文件夹图标；主机钉了 `os` 时标记随之分形（win 四窗格 / mac ⌘ / linux 终端提示符），未钉的保持通用标记 |
| 浮动远端工作区 | 一个项目需要多条 SSH 远端时，在它的工作区行 ⋯ 菜单里配置「SSH 远程工作区」：条目挂在**该项目**名下，不占固定工作区行；选中后一个不透明卡片从左侧滑入盖住侧栏列表，卡内是该工作区的**原生行**（新建会话、重命名、删除、归档、收藏、拖拽与其它插件注入的菜单项全部照旧）。名称自动生成（`目录名 · 主机别名`），另有添加 / 管理对话框（改名、排序、测试连接、删除时可同时注销工作区、清理失效条目）。详见 [docs/floating-workspaces.md](https://github.com/siqyka/dsh-ssh-workspace/blob/main/docs/floating-workspaces.md) |
| 「远程工作区」面板标签页 | 面板分**三个标签页**，一次只显示一个：「配置」（主机 / 端口转发 / 持久远端会话）、「全局配置」（全局级 Agent 提示词的内嵌编辑表单，保存按钮在表单底部、保存成功出 toast）与「自动注入内容」；后两页切过去才加载 |
| 主机管理面板 | 添加 / 编辑 / 删除主机（私钥路径、认证方式、操作系统 win/mac/linux、Windows 主机的 Bash 路径、备注等），改动立即生效并丢弃该别名旧连接；表单按**必填 / 可选**两段式分组，可选字段收在默认折叠的「可选设置」里并带「已填 N 项」徽标，必填项标 `*`；工作区名称下方的别名小标签**默认开启**（`aliasTag`，取消勾选即不再显示、并把这个选择落盘记住），多主机工作区分辨归属；`~/.ssh/config` 主机只读展示、不受该开关影响（不画标签）；「测试连接」只探测可达性（连上即释放，不会留下连接），结果以顶部 toast 弹出，数秒自动消失（点击可提前关闭）；「已连接」状态内联在主机名后，断开时连带拆除该主机的端口转发 |
| 浏览目录对话框 | 主机卡片的「浏览目录」逐级浏览远端目录、上传文件到当前目录、逐行下载文件，并可就地「挂载此目录」 |
| 文件面板上传 / 下载 | 「工作区文件」面板头部有「上传文件到此目录」，文件树行右键菜单另有「下载到本机」/「上传文件到此目录」（仅远端行） |

### 连接模型

每个别名一条长连接——一个常开 SFTP 通道，shell 命令在同一条连接上另开
exec 通道；空闲 30 分钟回收（有操作在飞的连接不回收）。

首次连接记录服务器主机密钥指纹（TOFU），之后指纹变更会被**拒绝连接**并提示
新旧指纹——防止中间人攻击；主机重装后可在面板里「忘记主机密钥」重新信任。

## 限制

明确**不支持**的：

- **跳板机 / ProxyCommand**：引擎只直连目标主机（`ssh2` 客户端未接 `proxyJump`）。
  带 `proxyJump` / `ProxyCommand` 的主机会在解析时被**明确拒绝**并说明原因，
  而不是悄悄按直连去试；需要跳板时请改用别的工具连接。
- **shell 命令的落点由 `workdir` 决定**。会话工作区为 `ssh://` 时，
  `pwsh` / `bash` 的命令在远端主机执行——按主机方言（POSIX 主机走 POSIX shell；
  Windows 主机优先用远端自己的 bash、都没有才回退 cmd.exe）、不受本机文件
  沙箱约束（以远端登录用户的完整权限运行）；本地 `workdir` 的命令仍在本机
  沙箱内。未挂载的路径、主机巡检等场景仍用 `ssh_workspace_exec`。

## 实现要点

<details>
<summary><b>展开查看：四条核心实现路径</b>（不注册第二个 fs 服务、桥接宿主内建模块、接管 ctx.subprocess、工作区登记绕过 realpath）</summary>

<br>

- **不注册第二个 `fs` 服务**：直接给部署已挂载的 `ctx.fs` 实例装上远端方法
  （自有属性），其余方法原样转发给原后端（绑定原始 receiver），安装顺序无关。
- **桥接宿主内建模块**：`node:fs/promises` 的 `mkdir` / `stat` / `lstat` /
  `realpath` / `readdir` 与 `node:path.isAbsolute` 对 `ssh://` 拼写单独处理（含
  `syncBuiltinESMExports`），让创建会话、登记工作区等发生在 agent 之前的调用也走 SFTP；
  `node:path` 的 `resolve` / `join` / `relative` 同样理解 `ssh://`（变更追踪用
  它们折叠 git 输出的仓库路径），`copyFile` / `open` / `rm` 服务快照与捕获，
  `readdir` 服务 `@` 补全的远端目录扫描。
- **接管 `ctx.subprocess`**：`cwd` 为 `ssh://` 的子进程在远端执行——glob / grep
  的 ripgrep 与变更追踪的 git 都走这条路（其余 spawn 原样转发）；命令白名单、
  POSIX 脚本组装、handle 契约（`done` / `collected` / `terminate` 阶梯）与本地一致。
- **工作区登记绕过 `realpath`**：走 `createCanonical()`，保留完整的持久化与
  顺序写入，绕过宿主机 `realpath` 断言。

</details>

## 文档索引

| 文档 | 内容 |
| --- | --- |
| [features.md](https://github.com/siqyka/dsh-ssh-workspace/blob/main/docs/features.md) | **功能说明**：按能力域列出的完整功能清单（工作区 / 文件 / 执行 / 传输 / 转发 / 界面 / 安全 / 配置 / 降级矩阵 / 边界） |
| [architecture.md](https://github.com/siqyka/dsh-ssh-workspace/blob/main/docs/architecture.md) | 架构与实现：`ctx.fs` / `ctx.shell` / `ctx.subprocess` 接管、变更监视与流式读取、内建桥接、引擎与连接模型 |
| [protocol.md](https://github.com/siqyka/dsh-ssh-workspace/blob/main/docs/protocol.md) | `ssh://` 路径协议：语法、规范化、显示规则、`file:` URI、写入围栏与停用围栏 |
| [hosts.md](https://github.com/siqyka/dsh-ssh-workspace/blob/main/docs/hosts.md) | 主机配置与认证：存储格式、`~/.ssh/config` 回退、面板管理 |
| [agent-prompts.md](https://github.com/siqyka/dsh-ssh-workspace/blob/main/docs/agent-prompts.md) | Agent 提示词三级配置：全局 → 主机 → 工作区的合并、禁用语义、脚本协议、注入机制与刷新时机 |
| [tools.md](https://github.com/siqyka/dsh-ssh-workspace/blob/main/docs/tools.md) | Agent 工具参考：十一个 `ssh_workspace_*` 工具 |
| [ui.md](https://github.com/siqyka/dsh-ssh-workspace/blob/main/docs/ui.md) | 界面指南：面板、添加工作区双入口、远程工作区标记、浮动远端、端口转发与持久会话区 |
| [floating-workspaces.md](https://github.com/siqyka/dsh-ssh-workspace/blob/main/docs/floating-workspaces.md) | 浮动远端工作区：⋯ 菜单二级菜单、浮动卡片、添加 / 管理对话框、存储与路由、降级点 |
| [被扩展说明.md](https://github.com/siqyka/dsh-ssh-workspace/blob/main/docs/被扩展说明.md) | 对 DSH 官方工作区 ⋯ 菜单与工作区树的 DOM 扩展：与 ao-local / better-sidebar 的共存契约、降级矩阵 |
| [forward-persistence.md](https://github.com/siqyka/dsh-ssh-workspace/blob/main/docs/forward-persistence.md) | 端口转发持久化：意图与事实的分离、两条断开路径的一致性、自动开启 |
| [unmount-modes.md](https://github.com/siqyka/dsh-ssh-workspace/blob/main/docs/unmount-modes.md) | 卸载的两种模式：`detach`（可逆）与 `deregister`、会话归档、停用围栏 |
| [development.md](https://github.com/siqyka/dsh-ssh-workspace/blob/main/docs/development.md) | 开发、调试与发布：源码结构、依赖解析、打包流程 |
| [upstream-workarounds.md](https://github.com/siqyka/dsh-ssh-workspace/blob/main/docs/upstream-workarounds.md) | 上游临时补丁登记：宿主缺陷、一行修法、自动退役信号与删除步骤 |
| [upstream-workaround-pattern.md](https://github.com/siqyka/dsh-ssh-workspace/blob/main/docs/upstream-workaround-pattern.md) | **上游补丁的退役模式**：可复用的方法——适用判定、七件套、三态探测、可达的信号通道、反模式与成本边界 |
| [troubleshooting.md](https://github.com/siqyka/dsh-ssh-workspace/blob/main/docs/troubleshooting.md) | 排查与常见问题：错误语义、连接问题、已知限制 |
| [CONTRIBUTING.md](https://github.com/siqyka/dsh-ssh-workspace/blob/main/CONTRIBUTING.md) | 参与开发：环境、三种测试、代码约定、改完之后 |
| [SECURITY.md](https://github.com/siqyka/dsh-ssh-workspace/blob/main/SECURITY.md) | 安全策略：凭据如何存储、主机密钥校验、已知边界、漏洞报告 |
| [CHANGELOG.md](https://github.com/siqyka/dsh-ssh-workspace/blob/main/CHANGELOG.md) | 更新日志：各版本的新增、修复与变更 |

---

## 许可证

<div align="center">

**[MIT](https://github.com/siqyka/dsh-ssh-workspace/blob/main/LICENSE) © 2026 siqyka**

<sub>用 SSH 的距离，换来本地的手感。</sub>

</div>
