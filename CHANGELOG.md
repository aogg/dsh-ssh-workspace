# 更新日志

本文件记录 dsh-ssh-workspace 的版本变更。0.1.16 之前的版本为未公开的本地迭代，未收录。

## [未发布]

### 改进

- **未配置 `allowedHosts` 时自动继承启动参数的受信任域名（`ctx.webStartup.trustedHosts`），同一域名不再要登记两次**：此前一个部署里，浏览器经「DSH 启动参数已信任的名字」访问时，会先通过 DSH 主程序的 `/api` 围栏（`--trusted-host` 启动参数经 `ctx.webStartup.trustedHosts` 注入 connection 围栏），再撞上本插件自己的浏览器围栏（`lib/routes.js` 的 `accessRefusal`）——它要求同一个名字在 `allowedHosts` 里**再**登记一次，而缺省名单为空：反代改写 `Host` 头的部署（如把 `Host` 改写成 `*.proxy_sslip.<ip>.sslip.io` 这类可路由名）面板所有 `/api/dsh-ssh-workspace/*` 请求一律 `403 {"error":"forbidden: unexpected Host header …"}`，「新建远程工作区」弹窗即报「无法获取主机列表」。现在补上缺省链：`allowedHosts` **未配置（不是数组）时继承** `ctx.webStartup.trustedHosts`；**显式数组优先**——含 `[]`（刻意「不继承、不放行额外域名」）。实现走 `lib/access-policy.js` 新增纯函数 `resolveAllowedHosts({configAllowedHosts, startupTrustedHosts})`（与 `resolveAllowLan` 同风格的「显式优先、缺省跟随部署事实」），`lib/index.js` 在路由 effect 里以**守卫式读取** `scoped.get('webStartup')` 接入——**刻意不加进 inject 数组**：没有 web CLI 的部署（非 web profile、`dsh --help`）永远不会提供 webStartup，声明成依赖会让插件在那里挂起；而 webServer 自身的创建配置就先读了 webStartup（绑定地址 / 端口都来自它），所以「webServer 存在 ⇒ webStartup 已提供」，守卫读不存在竞态，`undefined` 单纯表示本次调用没登记域名。围栏判定本身（`isLanHostHeader` 的「本机地址 / 名单 / 私网 IP 字面量」三类）与两处 403 措辞**一个字节不变**；名单条目的匹配规则不变（原样或加 `:端口` 后缀）。测试：`tests/routes-smoke.mjs` 纯函数段新增 6 例（显式数组逐字优先、显式 `[]` = 刻意全关、缺省继承启动域名、双缺省为空、非数组配置按未配置、非数组启动值降级为空）+ 2 条源码契约（接线必须走 `resolveAllowedHosts`；webStartup 必须守卫式 get 且**不得**进 inject 列表）。文档同步：`README.md` / `README.en.md`（配置表 `allowedHosts` 行与「局域网部署」两节）、`docs/architecture.md`（路由围栏段）、`docs/features.md`（路由加固行）、`docs/development.md`（access-policy 行）、`docs/troubleshooting.md`（403 排查第 7 条改为「先确认是否已被启动参数信任」）。

### 修复

- **「添加工作区」三处浮层 portal 到 body：弹窗里的滚轮不再被侧栏滚轮接管劫持**：现象是「选择本地目录」弹窗里滚轮滚不动——官方侧栏自 0.2.2-rc.5 起带滚轮交接（`dsh-client-ui-sidebar` 的 scroll-handoff 在 `[data-sidebar-scrollport]` 滚动视口上挂 `passive:false` 的 wheel 监听，`event.preventDefault()` 后改滚侧栏），而本插件以 `FLOW_PRIORITY = -100` 占用 `sidebar.workspaces.directoryFlow` 槽位，三处浮层（「添加」锚定菜单 `AddChooser`、「新建远程工作区」`RemoteWorkspaceDialog`、「选择本地目录」`LocalDirectoryBrowser`）都渲染在该滚动视口的 DOM 子树内（此前全文件 0 处 createPortal），三方叠加：弹窗上滚滚轮 → 被官方监听 preventDefault → 滚的是身后的侧栏。修法与官方 Modal 组件自己的做法对齐（Modal.tsx 即 createPortal 到 document.body，遮罩同为 z-index 1000）：三处浮层**原样**外包 `createPortal(..., document.body)`——类名、role、aria、`backdropDismiss`、点外关闭 / Esc / 快捷键全部不变，样式类名与主题变量零漂移（`sshwsp-backdrop` 仍 10 处、`...backdropDismiss(` 仍 10 处）。只 portal 侧栏这三处：main 页七个对话框在侧栏滚动视口之外本就没有劫持，且双层遮罩（如 `DefaultPathPicker` 叠在 `HostEditor` 上）靠同一父级的 DOM 顺序堆叠，嵌套层若也 portal 会破坏层级——若未来 portal 化 main 页，必须「每个顶层弹窗一个 portal、嵌套层留在父 portal 内」；`shell.overlay` 浮层与浮动二级菜单不受本条影响（后者必须是入口行的 DOM 子节点）。**教训与提醒**：今后升级 DSH，把「侧栏滚轮交接（scroll-handoff）」列入兼容核对清单；官方若给对话框子树加滚轮豁免，本修法依然成立（portal 到 body 本就是官方对话框约定）。

## [0.4.1] - 2026-11-23

### 改进

- **主机别名标签改为「默认开启、显式关闭」（`aliasTag` 语义反转）**：旧语义是 opt-in——缺省=关、只有 `true` 落盘、`false` 不落盘，新建主机默认不勾，所以新装的插件看不到任何别名标签。现在反过来：**缺省即开**，只有用户显式取消勾选才记下来。存储形状随之反转——`buildEntry` 只在 `payload.aliasTag === false` 时写 `aliasTag: false`，`true` / 缺字段都不写键（缺省即开、`true` 等于「回到默认」，老条目字节级兼容）；`mergeEntry` 把 `aliasTag` 从通用「布尔 false 删键」循环里拆出来单独处理——`true` → 删键、`false` → 落盘 `false`，**非布尔 / 缺字段保留已存值**（旧客户端的保存绝不能把用户关掉的标签又打开）；`validateHostEntry` 的「存在时必须是 boolean」校验保留。路由：`GET /hosts` 的存储行改回**生效值** `entry.aliasTag !== false`（编辑器回显与侧栏标记都读它，`~/.ssh/config` 回退主机仍不出现该字段、不画标签），`hostSave` 的 payload 改成 `typeof body?.aliasTag === 'boolean' ? body.aliasTag : undefined`（缺字段不再被当成 `false`）。UI：`HostEditor` 的 state 改 `editing ? host.aliasTag !== false : true`（新建默认勾选），复选框文案说明「默认开启，取消勾选后不再显示」，「已填 N 项」的计数从 `aliasTag === true` 改成 `aliasTag === false`（默认开，关掉才算偏离）；`syncHostOsMarks` 仍只认 `=== true`（`/hosts` 已回生效布尔），只同步过时注释。测试：`host-os-smoke` 的 store / routes 两段按新语义重写（缺字段=默认开不落键、`false` 落盘、`true` 不落键、update `true` 清掉 `false`、update `false` 落盘、update 缺字段保留已存 `false`、非布尔仍按原消息报错、`/hosts` 缺字段回 `true` / 存 `false` 回 `false`、旧客户端保存不清掉已存 `false`），`os-marks-smoke` 与 `host-editor-optional-smoke` 的注释与计数断言同步（后者新增一条「新建默认勾选、存量按 `host.aliasTag !== false` 回显」的 state 源码断言）。文档：`docs/hosts.md`（字段表 + 可选字段段 + `~/.ssh/config` 回退段）、`docs/ui.md`（可选设置开关、「已填 N 项」口径、主机别名标签一节）、`docs/features.md`、`README.md` / `README.en.md` 全量改写为「默认开启」并写清回退主机不受影响。验证：`npm run lint` **93 模块**解析通过、`npm run check:docs` **34 个** markdown 文件链接全通、`npm test` **57/57 套件**通过（**2993 项 PASS、0 失败**，6 个套件因环境跳过：assembled DSH tree / 真实 dsh-tools / 未设 `DSH_WS_TEST_ALIAS` 的 live 与 acceptance）；本轮改动的套件项数：`host-os-smoke` **69**、`os-marks-smoke` **53**、`host-editor-optional-smoke` **53**。
- **「自动注入内容」标签页改成侧边菜单组（一次只显示一块）**：旧页面把三块内容（工具公告全文 / local-exec 技能 / 每台 win 主机的 Niubash 段与门控结论）平铺在同一屏，越长越难对照。现在改成**左侧分组菜单 + 右侧单块内容**：`nav` 两组——「注入内容」（工具公告 / local-exec 技能）与「Niubash 使用要点」（每台主机一项：等宽省略的别名 + 命中 / 未命中徽标；没有主机时是一行不可点的静态文字），默认选中工具公告，点击切换右侧内容；主机列表刷新后当前选中项失效时**渲染期**回落工具公告（派生值而非 effect，不闪烁）。菜单项是真 `<button>`（不是 `div` onClick）、当前项带 `aria-current="true"`、`:focus-visible` 走主题色焦点环，右侧面板容器带 `role="region"` + `aria-label`。布局用 `.sshwsp-injected-split`（`flex-wrap: wrap` + `gap: 12px`）、左列 `flex: 0 0 132px`、右列 `flex: 1 1 220px; min-width: 0`——容器窄时靠 flex-wrap 把面板落到菜单下方，**不加视口媒体查询**（面板宽度由侧栏决定，与视口无关）；新增 `.sshwsp-injected-nav*` / `-pane*` 一族样式，颜色全部走 `--dsw-*` 变量（带 fallback，暗色随宿主）。三块内容本身逐字保留（公告标题 + 说明 + 全文；技能注册态 / description / whenToUse / 正文；主机别名 + 徽标 + 版本 + `injectedAt` 全文，未命中给新键 `injected.missHint`），顶部 hint、错误横幅 + 重试、加载态与懒加载（切到标签页才请求、失败不顶掉已显示内容）全部不变。文案：新增 `injected.groupContent` / `injected.navGuidance` / `injected.navLabel` / `injected.groupNiubash` / `injected.missHint`（中英各一份），删除已无引用的 `injected.niubash`（区块标题，中英各一行）。测试：`panel-tabs-smoke` 按新结构改写并新增断言（两组菜单与项顺序、每主机一项、无主机静态空态、默认选中公告、点击 setState、`aria-current`、三块互斥只渲染一块、新键中英各一行、CSS 契约含 flex-wrap / 132px / 主题变量 / focus-visible 与「无裸 hex」扫描），旧的「三块内容同页渲染」「三块共享同一返回分支」断言按新实现改写。文档：`docs/ui.md` 的「面板：自动注入内容」整节改写、`docs/features.md` 对应行、`README.md` / `README.en.md` 该标签页描述同步。验证：`panel-tabs-smoke` 由 176 项增至 **208 项**（两组菜单与项顺序、每主机一项、无主机静态空态、默认选中、点击 setState、`aria-current`、三块互斥、新键中英各一行、新增 CSS 契约与注入区「无裸 hex」扫描）；全量 `npm test` **57/57 套件通过、2993 项 PASS、0 失败**（6 个套件因环境跳过），`npm run lint` 93 模块、`npm run check:docs` 34 个 markdown 文件链接全通。

- **列目录不再在浏览路径上付写探针的钱（`/ls` 默认 2 次往返，可写性改成第二步）**：`GET /ls` 此前把 realpath + readdir + 一次写探针（open / write / close / unlink 四步，服务器拒绝 `wx` 独占 flag 时再加 open / write / close 三步）串在同一个应答里，于是一次目录浏览 = **7–8 次串行 SFTP 往返**；实测单次 readdir 5–45 ms、冷连接 1.6–3.7 秒，经代理访问时目录选择器每进一级都要付这份钱，而这一步用户**只需要看见目录内容**（可写性要到「挂载 / 保存」前才有意义）。改成**方案 A（可选参数 + 客户端补判定）**而不是方案 B（宿主侧 TTL 缓存）：A 不引入缓存，「能不能写」永远现场实测，同一路径不会有 60 秒内的旧答案，客户端也无需为「未知 vs 不可写」造第二套语义；B 还得回答缓存失效与跨会话一致的边界。服务端：`listRemoteDirectory(sftp, path, {probeWritable})` 默认**只做 realpath + readdir（2 次往返）**并回报 `writable: null`（= 这次未判定，**不等义于不可写**），`GET /ls?withWritable=1` / 草稿通道 `POST /probe {action:'ls', withWritable:true}` 才追加探针；新增 `isTruthyFlag` 只认 `1 / true / yes / on`（含 JSON boolean），拼错一律当作 OFF——写错的参数不可能悄悄把探针重新挂回浏览路径。客户端：`fetchRemoteListing(target, who, {withWritable})` 增加第三参（`&withWritable=1` / 请求体字段），新增 `listingWritable(data)`（三态读取：`true` / `false` / `null`）与 `probeRemoteWritability(target, who)`（**永不抛**，返回 `{writable, error}`，由各调用方决定喊多大声）；`DefaultPathPicker`、`RemoteWorkspaceDialog`、`FloatingAddDialog` 三处列举都改成「先渲染条目 → 再 fire-and-forget 补一次判定」，补判定沿用 `loadSeq` 序号守卫（过期的判定被丢弃），**没有新增任何定时器 / 轮询**，每次列举最多一次额外请求；`writable` state 从「默认 true 的 boolean」改成**三态 `null | true | false`**（`null` = 未判定），「创建 / 保存」的禁用条件从 `!writable` 改成 `writable !== true`——新建 / 保存不骑在猜测上，而老宿主（列举里就带 boolean）仍是一条应答搞定、不会多这一次请求；未判定时列表下方是一行安静的「正在确认写入权限…」，探测请求本身失败则给红字原因 +「重试」（否则会留下一个没有解释的死按钮）；`FloatingAddDialog` 的列举顺带改用共享的 `fetchRemoteListing`（原先自己拼 `/ls` URL），两个对话框的可写性语义这才真正同源。文案新增 `remote.writableChecking` / `remote.writableUnknown`（中英各一份）。**写探针本身语义不变**：上传 / 挂载 / 保存前的判定仍是同一条 SFTP 通道上真实建一个 `.dsh-wprobe-<随机hex>` 空文件、优先 `wx` 独占、被拒降级默认 flag 重试一次、完成后删除。测试按新契约改写并补断言：`tests/routes-smoke.mjs` 拆成「浏览路径零探针（`writable:null`、0 个句柄、0 个探针文件）/ 拼错的 flag 仍关 / `withWritable=1` 完整探针契约（创建 + 清理 + `wx`→`w` 一次重试）/ 不可写仍是 `200 + writable:false`」五节（174→187 项）；`tests/probe-route-smoke.mjs` 增加「默认草稿列举 `writable:null`」与「`withWritable:true` 草稿列举带真实判定」（51→54 项）；`tests/floating-menu-smoke.mjs` 的源码契约改成三态 state、按需探针、seq 守卫、失败原因 + 重试、`writable !== true` 门禁（116→119 项）。文档同步：`docs/ui.md`（新建远程工作区对话框第 3 条整条重写为「可写探测（不在浏览路径上）」并写清 5–6 次往返这一事实、三态渲染、为什么不缓存；`DefaultPathPicker` 与草稿探测通道两处补「第二次请求补判定」）、`docs/features.md`（「可写探测」一行重写）。验证：`npm run lint` 93 模块解析通过、`npm run check:docs` 35 个 markdown 文件链接全通、`npm test` **57/57 套件、2950 项通过、0 失败**（7 个套件因环境跳过，未跑 e2e）。
- **「远程工作区」面板改成两个标签页**：页面顶部是「配置」与「自动注入内容」两个标签页（`role="tablist"`，每个标签是 `role="tab"` 的按钮，`data-sshwsp-tab` 为 `config` / `injected`，`aria-selected` 与 `.is-active` 跟着状态走），一次只显示一个。改造前整页配置（主机区、Agent 提示词区、端口转发区、持久远端会话区）原样收进「配置」标签页，分区方式与按钮都不变；页面头部（标题 + 「刷新」）在两个标签页之上共用（`.sshwsp-page-head`）。注入内容从「折叠区块」变成常显标签页，顶部的小标题与「查看内容 / 收起」按钮整块删除。
- **删除面板的「已挂载的工作区」与「已停用的工作区」两个分区**：整段移除（含两个分区标题与空态），`mounted.title` / `mounted.none` / `detached.title` / `detached.none` 四条文案键（中英各一份）一并删除；`unmountConfirm` / `unmountMode` / `unmountBusy` / `enableBusy` 四个状态与 `handleUnmount` / `handleEnable` 两个函数保留，改由下面这个弹窗使用。
- **「浏览工作区」弹窗把工作区操作收进主机卡片**：每张主机卡片在「浏览目录」右边新增「浏览工作区」（`hosts.workspaces`，悬停提示 `hosts.workspacesHint`），打开标题为「工作区 · `<别名>`」的 `HostWorkspacesDialog`——只列这台主机的工作区（`/status` 的 `mounted[]` / `disabled[]` 按 `ssh://<别名>/…` 解析别名后过滤，行首标记按该主机钉的 `os` 出形），清单走 `CappedList`（超过 5 行变滚动）。已挂载行给「提示词」（工作区级 `AgentPromptsEditor`，`scope: 'workspace'`）与「卸载」（两步确认 + 「同时删除工作区记录」，语义与此前完全一致）；已停用行只有「启用」一个按钮 + 「已停用」徽标（`opacity: .62`，不设 `pointer-events: none`）——删掉页面分区后，「启用」不能失去入口。空态写「这台主机还没有挂载的工作区」（两张清单都空才显示）；底部左侧「挂载新目录…」关掉本弹窗并打开该主机的「浏览目录」对话框，右侧「取消」。
- **「自动注入内容」切过去才加载，且失败可重试**：首次切到该标签页才发一次 `GET /api/dsh-ssh-workspace/injected`（是否请求过记在组件内的 `injectedRequestedRef`，切回「配置」再切回来不重复请求），读取失败显示「无法读取注入内容：…」+「重试」按钮，未加载完成显示加载态；面板「刷新」在已经加载过时顺带重取（初始化完成、改主机都会改变它展示的东西），没打开过该标签页则不为它花一个请求。三块内容（工具公告全文 / local-exec 技能 / 各 win 主机的 Niubash 门控）渲染抽成独立组件 `InjectedContent`。
- **样式**：新增 `.sshwsp-page-head` / `.sshwsp-tabs` / `.sshwsp-tab` / `.sshwsp-tab.is-active` 四条规则（标签条带下边框、当前标签用 `--dsw-alias-button-info-fill` 画 2px 下划线、窄面板横向滚动），颜色全部走宿主主题变量。
- **文档同步**：`docs/ui.md` 新增「面板：标签页结构」与「主机的工作区对话框」两节、改写「面板：自动注入内容」（改为标签页、切过去才加载）、把原「面板：已挂载与已停用」整节替换（保留两种卸载模式的后果表），并更新主机卡片、Agent 提示词、自动注入、主机与端口转发几节里的旧入口说法（含 `backdropDismiss` 共用方从五处变六处、标题栏统一从 9 个对话框变 10 个）；`docs/features.md`、`docs/agent-prompts.md`、`docs/unmount-modes.md`、`docs/tools.md`、`README.md` 同步。冒烟套件按新结构更新，其中 `client-shape-smoke` 里两条「已停用分区始终渲染」的旧断言随本改造一并失效、需同步改写。
- **英文 README 同步 + 已无引用文案键清理**：`README.en.md` 跟上中文 `README.md`——「自动注入内容」那行改写为**独立标签页**（首次切到该标签页才请求，失败显示错误 + 「重试」），并新增「主机工作区清单」一行（主机卡片「浏览工作区」按主机列出已挂载 / 已停用工作区，是工作区级操作的唯一入口），`local-exec` 行末的「面板区块」改「面板标签页」；同时删除已无任何引用的 `skill.expand` / `skill.collapse`（标签页化后「查看内容 / 收起」按钮已删）与 `detached.hint`（中英各一份，共 6 行），全仓 grep 零引用。
- **评审修复（面板改造第二轮）**：① **未归属主机的工作区有了兜底入口**——主机被删除或别名被改后，`ssh://<旧别名>/…` 的记录不再属于任何一张主机卡片，此前会随着页面分区一起失去卸载 / 启用入口。「配置」标签页在主机区之后新增**「未归属主机的工作区（n）」**分组（别名不在 `GET /hosts` 别名集合里的 `mounted[]` + `disabled[]`，仅 `n > 0` 才渲染），点「查看 / 卸载」复用同一个 `HostWorkspacesDialog`，标题 / 空态 / 行首 OS 标记 / 底部按钮全部**参数化**：未归属分组没有主机，因此不标 OS、也**不渲染「挂载新目录…」**（`mountNew: null`）。② **别名解析不再被 `@` 截断**——`aliasOfWorkspacePath` 的正则从 `[^/@\s]+` 改为 `[^/\s]+`，只按 `/` 终结，与 `lib/protocol.js` 的 `^ssh:\/\/([^/]+)(\/.*)$` 口径一致；别名含 `@` 的主机（`ssh://user@host/x`）工作区此前会整批从卡片上消失，现在正常归属。③ **「自动注入内容」刷新失败不再顶掉已显示的内容**——`InjectedContent` 去掉 `loaded` 入参，错误改成挂在内容上方的**横幅**（「无法读取注入内容：…」+「重试」），三块内容照常显示；「重试」按钮自带「读取中…」进行中态并防连点，只有一次都没读到时才在加载态位置直接显示错误。④ **关闭 / 重新打开工作区弹窗复位「确认卸载」布防**——`resetUnmountArm()` + `closeWorkspaceDialog()` 统一复位 `unmountConfirm` / `unmountMode`，主机卡片「浏览工作区」、「查看 / 卸载」、底部「挂载新目录…」与关闭都走它。⑤ **弹窗标题改「工作区 · `<别名>`」**（中英各一份）——它同列已挂载与已停用行，原标题「挂载的工作区」与内容不符；顺带把弹窗内的提示从「这台主机上的远端工作区」改成「远端工作区」（两种来源共用同一个组件）。⑥ **标签按钮补键盘焦点环**（`.sshwsp-tab:focus-visible`，内嵌 `outline-offset: -2px`）。文档 `docs/ui.md` 新增「未归属主机的工作区（兜底分组）」一节、`backdropDismiss` 共用方改写为**列全 10 处**（补上此前漏数的 `DefaultPathPicker`、`NiubashDialog` 与浮动远端的添加 / 管理两个对话框）、补「切换标签页会取消主机卡片就地确认」与「布防不跨次保留」两条说明。验证：`npm run lint`、`npm run check:docs` 通过；冒烟套件由 tester 随后同步。

- **全局 Agent 提示词改为独立的「全局配置」标签页（本版第一条的「两个标签页」由此变成三个）**：`AgentPromptsEditor` 新增 `inline` 渲染分支——除外壳外与弹窗版**完全同一份**：表单正文（三级提示、glob 行、脚本行、上一级条目、预览、错误）抽成一个 `body` 数组，保存逻辑（`promptPayload` → POST → `onSaved`）一字未改；内嵌时不画遮罩、标题与「取消」，保存按钮落在表单底部（新增样式 `.sshwsp-form-actions`，右对齐 + 8px 间距），保存成功出 toast 而标签页不关闭。面板标签页从两个变三个：「配置」/「全局配置」（`data-sshwsp-tab="global"`，文案键 `tabs.global` 中英各一份，切过去才挂载并加载配置）/「自动注入内容」。**配置标签页里原来的「Agent 提示词」区整块删除**（分区标题 +「全局配置」按钮 + 说明），它的唯一作用就是打开全局编辑器，现在由标签页取代；随之清理已无引用的文案键 `prompts.title` / `prompts.globalConfig` / `prompts.globalTitle`（中英一份，全仓 grep 零引用）。工作区级「提示词」按钮仍打开同一个组件的弹窗（`scope: 'workspace'`），因此 `backdropDismiss` 仍是 10 处、对话框仍是 10 个，计数不变；英文弹窗标题回落到 `tabs.global`。文档同步：`docs/ui.md`（标签页结构表增「全局配置」行、三个标签页、Agent 提示词一节改写为三个入口、`backdropDismiss` 共用方注明弹窗形态只剩工作区级）、`docs/agent-prompts.md`（面板入口第 1 条改成「全局配置」标签页的内嵌编辑器）、`docs/features.md` 与 `README.md` / `README.en.md`（面板标签页描述改成三个，补「全局配置」内嵌编辑）。验证：`npm run lint`、`npm run check:docs` 通过；冒烟套件里旧的两标签页 / Agent 提示词区断言由 tester 随后同步。

- **主机卡片新增「Agent 提示词」按钮（主机级提示词从「只能进编辑对话框」变成卡片直达）**：每张主机卡片的日常按钮组在「浏览工作区」之后、「初始化 Niubash」/「编辑」之前新增「**Agent 提示词**」（新文案键 `hosts.prompts` = 「Agent 提示词」/「Agent prompts」，悬停提示新键 `hosts.promptsHint` = 「编辑这台主机的 Agent 提示词：远程工作区会话的系统提示词按「全局 → 主机 → 工作区」三级合并」及对应英文）。点击复用**已有的同一个** `AgentPromptsEditor` 弹窗——面板 state 打开 `{ scope: 'host', alias }`，`HostCard` 新增 `onPrompt` prop，面板接线 `onPrompt: (alias) => setPromptEditor({ scope: 'host', alias })`；弹窗的 `alias` 推导改成「host 级用 `promptEditor.alias`、工作区级仍从 `ssh://<别名>/…` 路径解析」，标题新增 host 分支（新键 `prompts.hostTitle` = 「Agent 提示词 · {alias}」/「Agent prompts · {alias}」，`{alias}` 走 `t` 的插值），host 级表单正文（全局组禁用开关、`data.hosts[alias]` 取数、保存走 `/agent-prompts/host`、成功 `onSaved` 关弹窗 + toast）一字未改。**所有主机都显示这个按钮**（含 `source === 'sshConfig'` 的只读主机）：提示词配置按别名存在本机 `dsh-ssh.json`，与主机条目是否可编辑无关，后端路由也不校验主机存在；按钮**不进** `.sshwsp-host-danger` 危险组，也没有 `editable &&` 守卫。顺带打磨：host 级「预览展开结果」的工作区下拉默认值优先取**这台主机自己**的第一个已挂载工作区（`ssh://<别名>/…` 前缀），一个都没有才退回全局第一个，下拉选项仍列全部已挂载工作区（不新造空态）。**没有新增第二个遮罩 / 对话框字面量**——全仓 `className: 'sshwsp-backdrop'` 与 `...backdropDismiss(` 仍是各 10 处（既有硬断言继续通过）。
- **主机新增 / 编辑对话框改成「必填常显 + 可选折叠」两段式**：原来的五组（连接 / 认证 / 操作系统与 Shell / 默认与行为 / 高级）收敛成**四组**——①「连接」（别名、主机地址 + 端口同行、用户名，全部必填）；②「认证」（认证方式下拉，仅按所选方式渲染该方式的必填凭据：密钥路径 / 密码；密钥路径 hint 行附近另加一句指针文案新键 `editor.passphraseElsewhere` = 「私钥若有口令：在下方「可选设置」里填写」/ 英文，免得用户在常显区找不到口令）；③「操作系统」（下拉 Linux / macOS / Windows / 自动，**保留常显**，理由见本条末）；④「**可选设置**」（新键 `editor.group.optional` = 「可选设置」/「Optional settings」，**默认折叠**），展开后按固定顺序渲染：备注 → 私钥口令（key）→ Agent 地址（agent）→ Bash 路径（win）→ 自动部署 Niubash（win，保持原有三态语义：新建默认勾选、存量回显、已初始化置灰 + 相应 hint）→ 新增工作区默认目录 +「选择…」（保持原有 `.sshwsp-field-row` 同行基线与 `canProbe` 门禁）→ 转发 ssh-agent → 压缩传输 → 在工作区名称下显示主机标签 → **本主机的 Agent 提示词**（原来「高级」组里的嵌套折叠整段改掉：直接渲染 `prompts.hint` 说明与 `PromptEntryRows` globs / scripts 行、`PromptInherited` 上一级条目，**不再套第二层折叠**）。**折叠交互按可访问性与可测试性做**：头部是真正的 `<button type="button">`，`aria-expanded={optionalOpen}`，展开时 `aria-controls` 指向内容区固定 id（`sshwsp-host-editor-optional`），右侧一枚自画的 12px chevron SVG（`ChevronIcon`，不引第三方图标依赖，`transition: transform 120ms ease-out`，`is-open` 旋转 90°，`prefers-reduced-motion` 下关闭过渡）；内容区**只在展开时渲染**（不是 CSS `display:none` 的面板），折叠态下这些字段不在 DOM 里、也不在 Tab 顺序里，内容区带 `data-sshwsp-collapse="optional"` 便于测试；折叠是本地 UI state（默认 `false`、每次打开对话框都从折叠态开始、不进保存载荷）。头部一行是分组标题 +「**已填 N 项**」徽标（新键 `editor.optionalSet` = 「已填 {n} 项」/「{n} set」，仅 N > 0 时显示）+ chevron；N 统计「偏离默认值」的可选项：备注 / 口令 / Agent 地址 / Bash 路径 / 默认目录非空，转发 ssh-agent / 压缩传输 / 别名标签为开，Agent 提示词动过（有 glob / 脚本条目或禁用列表非空）——`niubashAutoDeploy` 不按「非默认」算（新建默认就是勾上），只有把它关掉（偏离新建默认）才计 1。展开后第一行是新键 `editor.optionalHint` = 「以下字段都可以留空，留空即使用默认行为；只有上面标 * 的字段是必填」/ 英文。**「动过才写」语义保留**：可选设置展开且 `promptLevel === undefined` 时初始化为空草稿 `{globs:[],scripts:[],disabled:[]}`，保存时只有 `promptLevel !== undefined` 才带上 `agentPrompts`（不展开 = 绝不覆盖已存的主机级配置）。**必填标记**：必填输入框的 label 文本**一字不改**（e2e 按文本前缀定位），只在文本之后追加 `<span class="sshwsp-field-req" aria-hidden="true">*</span>`，控件加 `aria-required="true"`；原有 `editor.required` 校验逻辑与文案不变。新增样式 `.sshwsp-collapse-head` / `.sshwsp-collapse-head:focus-visible`（焦点环）/ `.sshwsp-collapse-chevron`（含 `is-open`）/ `.sshwsp-collapse-badge`（小号药丸）/ `.sshwsp-collapse-body`（`display:flex; flex-direction:column; gap:12px`）/ `.sshwsp-field-req`（3px 左外边距、错误色），颜色全部走宿主主题变量，窄屏 ≤560px 规则未被破坏。清理已无引用的文案键：`editor.group.behavior` / `editor.group.advanced`（组没了）与 `prompts.hostConfig` / `prompts.collapse` / `prompts.expandHint`（嵌套折叠按钮没了），中英各一份、全仓 grep 零引用；`editor.group.conn` / `auth` / `os` 保留。随「高级」组一起消失的 `.sshwsp-prompt-section` 包装样式（提示词行现在直接挂在 `.sshwsp-collapse-body` 的 12px gap 下）也一并删除，不留死规则。**操作系统为什么仍常显**：它决定远端命令方言（`win` → 主机自己的 POSIX bash，一个都没有才 cmd.exe；`mac` / `linux` → POSIX shell），藏进折叠会让新建 Windows 主机在用户没展开可选设置时静默按 Linux 保存，保存后远端命令直接错半套——必填与「决定方言」的字段留在常显区、纯可选项收进折叠，是对「非必填都折叠」的一条明确例外，已在 `docs/ui.md` 写清。
- **测试与文档同步（上述两处改造）**：`tests/client-shape-smoke.mjs` 的分组键断言从五条改成 `conn` / `auth` / `os` / `optional` 四条并补「behavior / advanced 已从两个字典删除且零引用」，另加必填 `*`（marker 追加在 label 之后 + `aria-required`）、可选设置默认折叠、`data-sshwsp-collapse="optional"`、aria-expanded / aria-controls、折叠样式（含 reduced-motion）与嵌套折叠已删除等断言；`tests/panel-tabs-smoke.mjs` 更新 `HostCard` 签名（`onPrompt`）、补「提示词按钮在浏览工作区之后、编辑之前且不在危险组 / 不受 `editable` 守卫」与面板 `onPrompt` 接线、「对话框标题有 host 分支」三条，原 `prompts.workspaceTitle` / 标题字符串断言按新分支改写；`tests/backdrop-dismiss-smoke.mjs` 与 panel-tabs 的「10 处遮罩 / 10 个对话框」计数断言不变且仍通过（复用同一弹窗）。**新增 `tests/host-editor-optional-smoke.mjs`（50 项）**并在 `tests/run.mjs` 注册（排在 `host-key-recovery-ui` 之后）：聚焦必填标记追加口径与旧校验不变、可选分类清单与渲染顺序、默认折叠、展开后才渲染、已填计数算法、`promptLevel` 动过才写、host scope 弹窗接线与标题分支、预览默认取本主机工作区、遮罩计数仍为 10、七个新键中英各一份。文档同步：`docs/ui.md`（主机卡片按钮清单加「Agent 提示词」；「表单按语义分组」表格整表改成新的四组必填 / 可选两段式并说明默认折叠、「已填 N 项」徽标、必填 `*`；「必填字段」一句对齐新分区；「面板：Agent 提示词」从三个入口改四个并补预览默认值；主机与端口转发行补按钮顺序）；`docs/agent-prompts.md`（面板入口从三个改四个，主机级拆成卡片弹窗与表单内两处，补预览默认值）；`README.md` / `README.en.md`（Agent 提示词入口段、主机卡片按钮段、主机管理面板行按新入口与必填 / 可选分区改写，英文 README 补齐此前缺的三级配置小节）；`docs/hosts.md`（可选字段段落说明编辑器把它们收进默认折叠的「可选设置」并说明操作系统为何常显）；`docs/features.md`（「六、界面集成」新增「主机级 Agent 提示词入口」与「主机表单必填 / 可选分区」两行）。

- **评审修复（展开「可选设置」可能静默清空已存的主机级提示词）**：`HostEditor` 的 `toggleOptional` 原来在展开「可选设置」时**无条件**种一份空草稿 `{globs:[],scripts:[],disabled:[]}`，而保存时 `promptLevel !== undefined` 就会把 `agentPrompts` 写进 `hostSave` 载荷；`useAgentPromptConfig` 是**刻意吞掉错误**的（`GET …/agent-prompts` 失败时既不设 `promptConfig` 也不设 `promptLevel`）。于是「提示词配置没读到 → 用户只是展开可选设置去填备注 → 保存」会把这台主机**已存**的主机级 Agent 提示词整级清空，且没有任何提示。旧版要专门去展开「Agent 提示词」那条嵌套折叠才会碰到，上一轮把它搬进「可选设置」后，展开这一步太日常，风险被放大。修法**只在种子条件上补一条「配置确实读到」的前提**：`if (next && promptLevel === undefined && promptConfig !== null)` 才种空草稿——`promptConfig === null`（请求还没回来，或读取失败）时**不种**，`promptLevel` 保持 `undefined`，保存载荷不带 `agentPrompts`，服务端保留已存值。正常路径（配置读到、本来没有配置）展开即视为动过、保存写入空草稿的行为**保持不变**，没有改成「必须先编辑过才写」的新语义；`optionalSetCount`、展开后渲染的提示词区与保存载荷口径都未改动。顺带修掉三处因此失真的注释（`optionalOpen` 的展开态注释、`promptLevel` 的 state 注释、提示词渲染处原写「展开时已初始化」的类型守卫说明），并在 `toggleOptional` 的 JSDoc 里写清「读到配置才能断言这一级本来是空的；没读到就不要替用户做清空决定」。测试：`tests/host-editor-optional-smoke.mjs` 原有的「展开种空草稿」正则按新实现改写（条件补上 `promptConfig !== null`），并新增两条断言——切出 `toggleOptional` 源码钉住「种空草稿的调用有且只有一处，且必须同时带 `promptLevel === undefined` 与 `promptConfig !== null`」，以及钉住 `useAgentPromptConfig` 仍是吞错形态（这条前提的由来），该套件由 50 项增至 52 项；`tests/client-shape-smoke.mjs` 里只有折叠形态相关断言（`optionalOpen` / `aria-expanded` / `data-sshwsp-collapse`）、没有提示词草稿断言，无需改动。文档：`docs/ui.md` 在「可选设置」一节补一段「展开 = 动过，但前提是配置真的读到了」、并在「主机级（表单内）」入口一处补限定；`docs/agent-prompts.md` 第 3 条主机级入口补「配置没读到时不初始化草稿、保存不会覆盖已存配置」。全仓 grep 确认没有别处再依赖「展开就种空草稿」的旧说法。

- **紧急修复（客户端插件在浏览器里直接 failed，整站打不开）**：`injectStyles()` 注入的 CSS 模板字符串里，上一轮新增的一条 CSS 注释把两个类名写成反引号包裹（`` `.sshwsp-prompt-section` `` / `` `.sshwsp-collapse-body` ``）。反引号在模板字符串里就是字符串终止符——CSS 字符串在注释处提前结束，后续 CSS 被当成 JS 解析执行，`injectStyles()` 抛 `ReferenceError: section is not defined`，客户端插件 `apply()` 失败，cordis fiber 进入 `failed`，页面只剩「Failed to load plugins / @shiqyka/dsh-ssh-workspace / web boot: 1 entry did not activate」。修法：注释里的反引号改成裸类名，并补一段「本段是模板字符串内容、不能出现反引号」的警示注释。验证：真实 Chromium 里修复前 / 后 A/B（修复前 `Debugger.setPauseOnExceptions=all` 在 `injectStyles` 帧抓到该 ReferenceError；修复后正常挂载，侧栏「远程工作区」面板渲染三台主机卡片）；`npm run lint` 93 模块解析通过、`npm test` 55/57 套件通过（2 个 live / acceptance 套件因未设 `DSH_WS_TEST_ALIAS` 跳过）。无需重启 DSH：boot 清单的 `rev` 按文件内容重算，刷新页面即生效。

### 修复

- **浮动二级菜单「SSH 远程工作区 ▸」整块不可见（被核心菜单的 overflow 裁掉）**：侧栏工作区行 ⋯ 菜单里注入的二级子菜单此前是 `position: absolute; left: calc(100% + 10px); bottom: -4px`，相对入口行定位。DSH 核心菜单的内容区带核心 `scrollable` 类（实测 `overflowX/Y = auto`，rect 153×319、x=196），绝对定位的二级卡整块落在内容区右边界之外（实测卡 x≈359、内容区右边界 349），被 overflow 裁剪，**完全不可见**——不是样式问题，是根本没画出来。修法按「侧卡从裁剪层里拿出来」的思路，但**不 portal 到 body**：CSS 把 `.sshwsp-fsub` 改成 `position: fixed`（`z-index` 从 2 提到 1200，盖住核心 portal 菜单的 1100），坐标交给 JS——`positionFloatingSubmenu` 先读入口行 `getBoundingClientRect()`，默认放在行的右侧、底边对齐（`left = row.right + 10`、`top = row.bottom + 4 - height`），右侧放不下就加 flip 属性翻到行左边（`left = row.left - width - 10`），最后把 `left` 夹在 `[8, innerWidth - 8 - width]`、`top` 夹在 `[8, innerHeight - 12 - height]`（窗口特别窄时也至少贴边可见）。flip 规则只剩「清掉旧绝对定位值」的语义（`left/right: auto`），实际坐标永远是 JS 写的 inline 样式；`::before` 悬停桥（盖住 10px 间隙）与 flip 时的左右方向都没动。**节点继续是入口行的 DOM 子节点**：hover 开合、外部 pointerdown、菜单 teardown 全都靠注入块的 `contains()` 判定，悬停桥也依赖父子关系。实测结论：`position: fixed` 的后代**不会**被祖先 `overflow: auto` 裁剪（Chromium 探针：fixed 子元素在滚动盒外命中测试返回自身，absolute 的不会），所以 fixed 直接解决且不用改 DOM 关系。配套防漂移：`installFloatingMenu` 注册 `window.addEventListener('scroll', onAnyScroll, true)`（capture 收内层滚动）与 `resize`，任一触发就关掉二级菜单、不追着重算；disposer 一并移除。另外二级菜单内容在打开期间重绘时高度会变，重绘后对打开中的卡再跑一次定位，避免 fixed 的 top 描述的是旧高度、底边对齐与视口钳制失真。测试：`tests/floating-menu-smoke.mjs` 新增 14 项（`86 passed, 0 failed`）——CSS 规则是 `position: fixed` 且不再有 `left: calc(100% + 10px)` / `bottom: -4px`、`z-index: 1200`、flip 规则不再带旧绝对值、子菜单仍是入口行的子节点、默认 / 右缘翻转 / 极窄视口三组坐标数值断言、scroll（capture 注册）与 resize 关闭、重绘后重新定位的源码契约、disposer 移除 window 监听。验证：`node tests/run.mjs floating-menu` 86/86；`npm test` **57/57 套件通过、2866 项通过、0 失败**（6 个套件因环境跳过：assembled DSH tree / 真实 dsh-tools / 未设 `DSH_WS_TEST_ALIAS` 的 live 与 acceptance）；`npm run lint` 93 模块解析通过；`npm run check:docs` 34 个 markdown 文件链接全通过。文档同步 `docs/floating-workspaces.md` 的「入口」一节补定位说明（为什么必须 fixed、代价是滚动 / resize 时收起）。

- **浮动二级菜单「移向二级卡就消失」——关闭判定加隐藏安全区，滚动 / resize 改为重新定位**（本条取代上一条里「滚动 / resize 就关闭」的防漂移做法）：现象是二级菜单已经能正常显示，但鼠标从入口行移向二级卡时卡片立刻消失，**根本移不过去**。根因三件叠加：① `.sshwsp-fsub` 在入口行右侧 `left = row.right + 10`，入口行与卡片之间**永远有 10px 不属于注入块**的间隙（属于核心菜单）；② 收起有三条路径——入口行 `mouseleave` 后 220ms 关、挂在菜单根上的 `mouseover` 落点只要不在注入块内就**立即**关、上一版新加的 `window` `scroll`（capture）/`resize` 也**立即**关；③ 于是指针横穿这 10px 时：`mouseleave` 计时稍慢就超时关；间隙里命中「菜单卡片约 4px 内边距」这种「属于菜单但不属于我们的块」的东西，`mouseover` 直接关；真实鼠标路径上内层菜单的任何滚动也被 capture 到、同样直接关。修法（视觉间距**一点没缩**，10px 照旧）：新增常量 `SUBMENU_SAFE_MARGIN = 18`（= 10px 视觉间隙 + 8px 隐藏余量）与纯判定 `pointerInFloatingSubmenuZone(x, y, holder, sub)`——`x`/`y` 非有限数字直接返回 `false`（拿不到指针位置就退回旧行为）；入口行矩形**只朝卡片那一侧**外扩 18px（上下不扩：行上下 1px 之外就是菜单其它行，垂向外扩会把「hover 别的行」误判进安全区），卡片矩形朝入口行一侧同样外扩 18px、另外上下各扩 8px（卡片是浮层，本来就盖住上下菜单行），点落在任一扩后矩形内即算「还在菜单上」。收起判定统一到 `scheduleSubmenuClose()`：`document` 上 `pointermove`（capture + passive）记录 `lastPointer`，二级卡开着时指针在安全区内就取消计时、在区外就起计时（220ms 宽限值未动），`onHolderMouseLeave` 走同一个函数，**到点时先判安全区**——在区内不关且不再重新计时（等下一次 `pointermove` 决定），在区外或没有 `lastPointer` 才关；`onMenuMouseOver` 先过安全区（区内直接 return，区外仍维持立即关，所以「hover 别的行立即收起」没丢）；`onAnyScroll` / `onAnyResize` 从「关闭」改成「对开着的卡 `positionFloatingSubmenu(holder, sub)` 同步重算坐标」（不加动画，滚动中不闪）。`float / z-index / fixed 定位 / 点外面立即关 / Esc / 220ms` 全部保持，`::before` 悬停桥仍只盖那 10px、未加宽，没有 body portal、DOM 结构未变。测试：`tests/floating-menu-smoke.mjs` 由 `86` 增至 **`116`** 项（新增 30 项，其中 20 项跑真代码：视觉间距仍 `left === row.right + 10`、指针停在间隙中央 `row.right + 5` 计时到点不关、隐藏余量内 `row.right + 16` 与卡片上下 8px 处不关、区外 `(row.right + 50, 700)` 计时到点关、从未 `pointermove` 时照旧关、`onMenuMouseOver` 区内不关 / 区外立即关、scroll 与 resize 后卡仍 open 且 `style.left/top` 按新 rect 重算的数值断言、disposer 后 `pointermove` 监听被移除；另有 10 项源码契约钉住共享调度器、安全区先于关闭、注册与注销写法）；两条旧断言（「滚动即关闭」与 `mouseleave` 体内直接 `setTimeout`）按新契约改写，未放宽其它断言。验证：`node tests/run.mjs floating-menu` **116/116**；`npm test` **57/57 套件、2896 项通过、0 失败**（6 个套件因环境跳过）；`npm run lint` 93 模块解析通过；`npm run check:docs` 34 个 markdown 文件链接全通。文档同步 `docs/floating-workspaces.md` 的「入口」一节：补隐藏安全区（18px：10px 间隙 + 8px 余量，仅参与判定不参与视觉）与「滚动 / resize 改为重新定位而非收起」。

## [0.3.0] - 2026-10-29

### 新增

- **Agent 提示词三级配置（全局 → SSH 主机 → 工作区）**：面板可为三级分别配置 glob 模式（命中 dsh 本机 md 文件即加载）与脚本条目（在本机执行，stdout 输出 `{"files":[…]}` 或裸数组指定要加载的 md），合并为该远程工作区内所有会话的系统提示词，每个文件严格按 `----[<绝对路径>]---start … ----[<绝对路径>]---end` 包裹、同文件跨级去重（保留首次）。每条配置有内容派生的稳定 id，下一级可按 id 整条禁用上一级条目（不是覆盖），三个配置入口（面板全局设置区、主机新增/编辑对话框折叠区、已挂载工作区行按钮）都能看到上一级条目并一键禁用/恢复；「预览展开结果」即时展开并列出文件与告警（脚本失败/坏 JSON/超时都是可读告警，不炸合并与面板）。存储扩展 `dsh-ssh.json` 新增顶层段 `agentPrompts`（向后兼容：旧文件无该段行为不变，`hosts`/`secrets`/`knownHosts` 不受影响；主机改名自动携带其配置、删除主机随之清理）。注入走 dsh 本体 `systemPrompt.section` 动态 section（`text` 每个模型步求值，按会话 cwd 匹配最长已挂载根），保存后运行中的会话下一个模型步自动生效；合并结果按（工作区，配置内容哈希）缓存。新增 5 条面板路由（`agent-prompts`/`global`/`host`/`workspace`/`preview`）、`lib/agent-prompts.js` 与两个冒烟套件（`agent-prompts` 66 项、`agent-prompts-routes` 23 项），专题文档见 [docs/agent-prompts.md](docs/agent-prompts.md)。

## [0.4.0] - 2026-11-10

### 新增

- **自动注入技能 `local-exec`（本机执行不走 SSH）**：插件经宿主 `skills.register` 向**模型技能目录**自动注册 `local-exec` 技能（`source: 'runtime'`、`invocation: { modelInvocable: true, userInvocable: false }`——输入框技能菜单不显示，仅模型目录可见、skill 工具可加载）。正文讲清「命令落点由 bash / pwsh 的 workdir 决定」：会话工作区是 `ssh://` 时显式传本地 workdir（如 `/tmp`）即在本机执行、不过 SSH，并覆盖通道辨析（`ssh_workspace_exec` / `ssh_workspace_shell` 明确远端、glob/grep 桥仅白名单 rg/git、终端 cwd 决定落点）、围栏（read-only 拒一切远端执行而读取不受影响、本机命令仍按本机模式围栏、远端命令以远端登录用户全权运行）、端口转发两方向与易错点（远端命令别引本机路径、临时文件各归各主机、远端通道不是绕过沙箱的手段）。注册防御式探测 `ctx.reflect.get('skills')`：服务缺失或 register 抛错只 `logger.warn` 并跳过，绝不炸插件加载；disposer 显式注销并复位结论 sink。系统提示公告的 workdir 段落新增一行指向该技能。新增只读路由 `GET /api/dsh-ssh-workspace/skill`（返回技能 name / description / whenToUse / content；未注册时返回明确的 `registered: false` 状态而非报错），面板「自动注入技能」只读折叠块展示名称 / 描述 / whenToUse / 正文（中英 i18n）。新增 `lib/local-exec-skill.js` 与冒烟套件 `skill-local-exec`（53 项），不加任何新配置项、常开。

- **浮动远端工作区（工作区 ⋯ 菜单 →「SSH 远程工作区 ▸」）**：一个项目需要多条 SSH 远端时，不必让它们各占一行侧栏——在该项目工作区行的 ⋯ 菜单里配置，条目挂在**该项目**名下（存父工作区 id），选中后一个**不透明卡片**从左侧滑入、盖住侧栏工作区列表，卡片顶部是插件画的头部条（`浮动` 徽标 + 配置名 + `alias@host` + 关闭 ×），卡内是该工作区的**原生行**（工作区行 + 会话行），因此新建会话、⋯ 菜单、重命名、删除、归档、收藏、拖拽与其它插件注入的菜单项全部照旧；已按普通方式挂载的 ssh 工作区保持原样。非浮动时该远端的工作区行与会话行从正常工作区列表隐藏（属性 + 一条 `!important` 规则 + MutationObserver 自愈），工作区选择器菜单行与会话页 hero 按标题隐藏。菜单块**只追加在官方菜单末尾**（带 marker 防重、注入后视口夹取），ao-local / better-sidebar 已注入的项原位保留；aria 模板/行键改版时捕获不命中，菜单原样、绝不坏页。添加对话框**没有名称输入框**（自动命名 `目录名 · 主机别名`，同父重名追加 ` #2`），管理面板支持改名（只改配置 title）、上移下移、测试连接、删除（可勾选同时注销该 DSH 工作区，走与「卸载」同一条 `deregister` 路径）与清理失效条目；添加/管理对话框注册在 `shell.overlay` 槽，不依赖侧栏面板。`dsh-ssh.json` 新增顶层段 `floating`（坏值降级为空数组，不影响 `hosts` 等既有段），新增 5 条路由（`floating/list`、`save`、`update`、`delete`、`reorder`，均带 mounted / registered / hostMissing / parentMissing 等 join 状态），新增 3 个冒烟套件（`floating-store` 59 项、`floating-menu` 37 项、`floating-display` 50 项），专题文档见 [docs/floating-workspaces.md](docs/floating-workspaces.md) 与 [docs/被扩展说明.md](docs/被扩展说明.md)。
- **主机别名标签（`aliasTag`，工作区名称下方的小标签）**：SSH 主机新增/编辑对话框新增「在工作区名称下显示主机标签」开关（**默认关**）。开启后，侧栏中凡是挂载自该主机的远端工作区行，其**工作区名称下方**显示一枚小标签，内容为该主机别名——多台主机的工作区挤在同一侧栏时分辨归属。标签为小号字体（10px）圆角药丸，样式跟随宿主主题变量（暗色自动适配），超宽省略号截断、`title` 悬停提示完整别名；带标签的行由 CSS 放开固定行高自然长高容纳第二行，不裁字、不压相邻行。实现走既有 `passRemoteMarks` 行装饰通道（MutationObserver 自愈、防重 marker 幂等、行复用原位改写）：别名沿 id / title / basename 三种行身份拼写落映射（与按 OS 分形同构），标签文本存 `data-sshwsp-aliastag` 属性、由 CSS `content: attr()` 渲染成空 span——绝不让真文本污染标记层赖以匹配行的 `row.textContent`；`/hosts` 拉取时机与 OS 分形相同（面板 `refresh()` + boot），改名 / 关开关后下次重绘刷新或零残留撤除。同主机的每个工作区行都有标签；浮动远端卡片显示的正是同一张原生行，随通道一并生效。字段全链路：store 校验（存在时必须为 boolean）/ normalize（缺省不落盘 `false`）/ merge（编辑器总发布尔，勾掉即删键）、`GET /hosts` 行返回（编辑器回显）、`hostSave` payload 白名单。`host-os-smoke` 新增 7 项（store 三态语义与坏值校验、`GET /hosts` 开关回显、`hostSave` 白名单与缺省关闭），`os-marks-smoke` 新增 14 项（`/hosts` 回复吸收白名单、别名身份落表、药丸插入 / 幂等 / 原位改写 / 零残留清除、textContent 不被污染、接线标记），文档见 [docs/hosts.md](docs/hosts.md) 与 [docs/ui.md](docs/ui.md) 的「主机别名标签」一节。

### 修复

- **浮动二级菜单容器缺失 `sshwsp-fsub` 类名，二级内容平铺进一级菜单、悬浮/翻转/悬停桥全部失效**：0.4.0 上线悬浮二级菜单时，样式字符串里全部容器规则都写在 `.sshwsp-fsub` 类选择器上——`[data-sshwsp-float-item] .sshwsp-fsub` 负责入口行右侧的 absolute 悬浮与 `display:none`（直到 `[data-sshwsp-float-open]` 才改 `display:block`）、`.sshwsp-fsub[data-sshwsp-float-flip]` 负责贴视口右缘时向左翻转、`.sshwsp-fsub::before` 负责盖住入口行与二级菜单之间 10px 间隙的悬停桥（防 mouseleave 误收起）、`.sshwsp-fsub .sshwsp-fmeta` 负责条目副标题；而 JS 创建二级容器（`installFloatingMenu` 的 `onItemMounted`）只设了 `role="menu"` 与 `data-sshwsp-float-submenu` 属性，从未给容器赋 `className`——`[data-sshwsp-float-submenu]` 属性选择器只负责容器**内条目**的样式，容器本身于是渲染成普通块级 div：无定位、永远 `display:block`，空态提示 / 添加 / 管理 / 条目列表全部直接平铺进一级菜单，隐藏、悬浮、翻转、悬停桥逐条失效。修复为创建处补 `sub.className = 'sshwsp-fsub'`（CSS 一字未动，最小改动）；顺带全量对账样式字符串区全部 `sshwsp-*` 类名与 JS `className` 赋值路径（80+ 个类名逐个核对），确认唯此一处「CSS 已写、JS 未挂」。`tests/floating-menu-smoke.mjs` 新增 2 项断言（运行时二级容器 `className === 'sshwsp-fsub'`、创建处含 `sub.className = 'sshwsp-fsub'` 的源码契约）。
- **浮动二级子菜单删掉「退出浮动显示」项，且鼠标移出后自动收起**：⋯ 菜单的「SSH 远程工作区」二级子菜单不再渲染「退出浮动显示」行——退出浮动统一走浮动卡片头部的 ×（管理面板删除当前浮动条目、点开其它会话 / 工作区行等既有退出路径全部不变，`exitFloating` 函数保留），子菜单里这个与卡片 × 重复的入口随之移除，`FLOAT_EXIT_SVG` 常量与 `float.exit` 中英文案键一并删除（全仓 grep 无残留引用；重绘签名里只为退出行存在的浮动标记同步删掉，条目状态徽标本身仍携带浮动状态）。同时补齐此前缺的一条收起路径：指针移出整个注入块（入口行 + 二级菜单）约 **220ms** 后自动 `closeFloatingSubmenu`，移回入口行或二级菜单即取消挂起的收起（二级菜单是入口行的 DOM 子节点、其 `::before` 悬停桥盖住右侧 10px 间隙，从入口行穿越间隙进二级菜单不会误触发 mouseleave）；与既有收起路径并存不冲突——hover 到菜单其它行、注入块外按下鼠标、Esc 仍是立即收起，移出是延迟收起。`teardownInjection` 移除 mouseleave / mouseenter 监听并清掉挂起的收起 timer，disposer 兜底再清一次，不留悬挂 timer。`tests/floating-menu-smoke.mjs`：退出项断言改写为「渲染不包含退出项（浮动中 / 退出后都不出现）」，新增 13 项源码契约断言（键与 SVG 无残留、`exitFloating` 仍被卡片关闭等路径使用、mouseleave/mouseenter 接线、220ms 延迟、teardown 与 dispose 清 timer）。文档同步 [docs/floating-workspaces.md](docs/floating-workspaces.md) 与 [docs/ui.md](docs/ui.md)。
- **浮动远端二级子菜单每次打开都「刷一下」**：⋯ 菜单里的「SSH 远程工作区」展开路径此前是「先整树清空重建（`sub.textContent = ''`）→ 后台刷新回来再整树重建一遍」，页面刚加载时还会先画「还没有配置」空态再翻成真条目，一次打开最多打两次 `/floating/list`（注入一次 + 展开一次）。现在三层修掉：① 条目列表写入 localStorage 缓存（`dsh-ssh-workspace:floating:v1`，版本化 key），客户端启动读回 `floatingStore`（`loaded = true`），首帧直接画上次数据，不再有空态→真条目的翻转——缓存只做显示提示、绝不作为操作依据，读写全程 try/catch 静默忽略（隐私模式 / 超配额 / 坏 JSON），fetch 失败仍保留上次数据；② `renderFloatingSubmenu` 先算廉价签名（条目 id / 标题 / `alias@host` / 状态徽标 + 浮动中状态），与屏上相同直接 return（DOM 节点身份不变、零可见变动），变了才离屏构建完整行数组、一次同步替换，子菜单不会被看到「先清空再重建」；③ boot / 菜单注入 / 展开子菜单共享同一个 in-flight 请求（stale-while-revalidate，一次打开一个请求），加 / 删 / 改名 / 排序 / 选中挂载等写路径用 `{ force: true }` 绕开共享，且只有最新发起的请求能写 store 与缓存（乱序回复直接丢弃）。`tests/floating-menu-smoke.mjs` 新增 localStorage 桩与 13 项断言（有缓存首帧即真条目、未变刷新不替换 DOM、变化时替换为新内容、写失败 / 读被拒 / 坏载荷静默不影响功能、并发共享与 force 绕开）。文档同步见 [docs/floating-workspaces.md](docs/floating-workspaces.md) 的「刷新：缓存 + 单次请求 + 无闪动重绘」一节。
- **浮动远端「添加」对话框不校验目录可写性**：`/ls` 早已返回 `writable`，但浮动添加对话框只看 `entries`，`writable: false` 的目录照样能存成配置，选中挂载后 Agent 第一次写文件才失败。现在按侧栏「新建远程工作区」对话框的既有口径：不可写时目录区显示红色警告（复用 `remote.notWritable` 文案）并禁用保存按钮，切主机 / 切目录都按对应 `/ls` 回复更新（加载中与出错不判可写，只有显式 `false` 才是否决）；同时删掉该对话框里没用的 `hostEditable`。`tests/floating-menu-smoke.mjs` 新增 8 项源码契约断言。文档同步：`/mount` 只校验目标存在且是目录（可写性不参与挂载判定）、改名去重范围是同一父工作区下的其它条目、补「单列表」（flat）视图的隐藏与卡片边界。
- **工作区标记按主机操作系统分形**：主机钉了 `os` 后，远端工作区在侧栏行、工作区选择器、会话页 hero 按钮、面板「已挂载的工作区」行的标记不再一律是通用双箭头——`win` 画四块圆角窗格、`mac` 画 ⌘ 命令键环形方、`linux` 画终端提示符 `>_`。React 图标与 DOM 装饰共用一份形状表（`OS_MARK_SHAPES`），钉值改动时标记 svg 按 `data-sshwsp-os` 原位替换而非残留旧形。OS 数据从 `ssh://alias/…` 路径解析别名、以 `/hosts` 的钉值建映射（只收 win/mac/linux 三值，未钉条目与 `~/.ssh/config` 回退主机保持通用标记）；拉取时机为面板 `refresh()`（编辑器保存即生效）与插件 boot 各一次。新增 `tests/os-marks-smoke.mjs`（36 项：别名解析、映射白名单、身份多拼写的 os 落表、形状表出形、钉值改动替换、接线标记）；`dialect-smoke` 与 `client-shape-smoke` 改为不再依赖开发者本地 store（注入隔离 store / 空映射沙箱）。
- **主机操作系统字段（`os`，win / mac / linux）**：主机条目新增可选 `os` 字段，钉死远端登录 shell 的命令方言——`win` → cmd.exe、`mac` / `linux` → POSIX shell，exec / 持久 shell / 终端 / 子进程桥 / 能力探测直接按它分派，不再发探测命令。面板主机编辑器新增「操作系统」下拉（Linux / macOS / Windows / 自动），**新建主机默认 Linux**；主机卡片的 meta 行显示当前生效值。兼容语义：缺省（老条目、手写条目、`~/.ssh/config` 回退）=「自动」，保持按连接探测的既有行为——一台探测出 Windows 的旧主机不会因为字段上线而翻车，编辑器里这类主机也先显示「自动」而不是默认 Linux，防止顺手一存就把方言钉错；选「自动」保存即删除字段、回到探测。保存时接受常见别名（`windows` → `win`，`macos` / `osx` / `darwin` → `mac`），认不出的值视为未设置不落盘。新增 `tests/host-os-smoke.mjs`（43 项），文档见 [docs/hosts.md](docs/hosts.md) 与 [docs/tools.md](docs/tools.md)。
- **局域网部署支持（`allowLan`）**：新增插件配置 `allowLan` 与可选 `allowedHosts`。`allowLan` 是**三态**（`lib/access-policy.js` 的纯函数 `resolveAllowLan`，决策可被测试直接执行）：显式 `true` / `false` 优先，缺省时跟随 `webserver.host`——绑 `0.0.0.0` 视为开启（绑全接口本身就是「允许被别处访问」的表态），绑回环或没有 webServer 时保持仅回环；所以已经监听全接口的部署不会因为少写一个开关就让面板每个请求都 403。默认模式的行为与文案逐字节不变（`forbidden: loopback-only` / `forbidden: unexpected Host header …`）。开启后来源地址放宽到私网段（IPv4 RFC1918、IPv6 ULA/链路本地，公网仍拒），`Host` 头接受三类值：本机真实网卡地址 + 端口（`os.networkInterfaces()` 收集，回环拼写始终有效）、`allowedHosts` 里配置的额外值（局域网主机名、反代拼写等）、以及**私网 IP 字面量**（IPv4 可带端口；IPv6 带方括号、可带端口）——Docker `-p` 端口映射 / `ssh -L` / 反向代理下浏览器发的是**宿主**的地址（例如 `172.19.0.199`），而容器只看得见自己的网卡（`172.21.0.199`），按「必须是本机网卡地址」判定时这类部署会被全拒。**主机名仍只认 `allowedHosts`**：rebinding 页面必须把自己的域名当 `Host` 发送，那个域名不在任何白名单里，所以防 DNS-rebinding 语义不变；公网 IP 字面量仍拒。被拒绝的请求另写一条 `ctx.logger.warn`（mode / 来源地址 / `Host` / 修复建议），响应体保持历史措辞。
- **「新建本地工作区」的应用内浏览降级**：宿主组合的是 browse 目录选择后端（只有 `list` / `createDirectory` 原语）时，「新建本地工作区」此前每次都先调原生 `pick` 动词、失败后把「directory picker failed: … needs the native capability; the composed picker serves "browse"」弹成 toast。现在改走带结构化错误的 Remote 命名空间，识别 `directory-picker/unavailable` 后切换到应用内「选择本地目录」对话框（逐级浏览、就地新建文件夹、确认选择，样式与现有对话框一致，中英文案齐全）；能力类型记在模块内，后续打开直接走对应交互，不再先失败一次。`globalThis.__DSH_DIRECTORY_PICKER__` 桌面桥仍是最优先，pick 成功或其他错误码时行为不变。

### 修复

- **`ssh_workspace_exec` 0ms 秒崩 `Cannot read properties of undefined (reading 'allowHalfOpen')`**：`runRemoteCommand` 在非 agent-forward 分支给 ssh2 的 `client.exec` 传了 `undefined` 当选项，而 ssh2 无条件读取选项包里的 `allowHalfOpen`，于是所有主机的快照命令一进通道就崩（上一版把回调放在选项位置、ssh2 兜底成 `{}` 才侥幸不崩）。现在非转发分支显式传 `{}`，转发分支保持 `{ agentForward: true }`。
- **Windows SSH 主机命令结构性全灭（按主机探测 shell 方言）**：Windows OpenSSH 默认登录 shell 是 cmd.exe，此前远端命令 / 持久 shell / 终端 / 子进程桥全部写死 POSIX 语法（`export PATH=…`、`sh -l`、`command -v`），一上 Windows 主机就报 `'export' 不是内部或外部命令` 或 `the remote shell closed`。现在引擎按连接探测登录 shell 方言（`echo %COMSPEC%`：cmd 展开成 Windows 路径、POSIX shell 原样回显；结果缓存在连接记录、重连重探；探测失败或 PowerShell 默认 shell 按 POSIX 兜底，不炸通道），并按方言分派：`ssh_workspace_exec` 带 cwd 用 `cd /d "D:\path"`；能力探测 cmd 主机走 `where`；子进程桥脚本（glob/grep 的 rg、变更追踪的 git）cmd 拼法为 `set "K=V"` + `if not exist … mkdir` + `where` 存在性检查 + 非 `exec` 调用；持久 shell 与 ssh:// 终端在 Windows 主机开 `cmd.exe`（`cmd /k cd /d` 先切目录再保持交互），退出标记 cmd 用 `%ERRORLEVEL%` 单独成行取回。PowerShell 默认 shell 的主机不适配（见 docs/tools.md 的 Windows 能力表与限制）。
- **`ssh_workspace_hosts` 输出炸 lossless JSON（`value is not lossless JSON`）**：`rows()` 给 ssh-config 来源的行带 `description: undefined`，lossless-JSON 编码对 undefined 值判非法；工具现在返回前剔除值为 undefined 的字段（schema 里 `description` 本就可选，缺失即不出现），并把行里早就在、却不在输出 schema 里的 `agentForward` / `compress` 两个布尔补进 schema。
- **ssh:// 工作区内 Windows 盘符绝对路径被当相对段**：`path.resolve` / `path.join` 的远端折叠除 POSIX 绝对参数外不认 `D:/x`——`join` 把盘符参数按相对段拼成 `ssh://win/D:/…/D:/…`，`resolve` 把它重置到本地世界丢掉远端上下文。现在已建立远端基底时，盘符绝对参数按**该主机**的远端绝对路径处理（Windows 主机工作区本来就根在 `/D:/…`，`D:\code\x` 归一为 `/D:/code/x`）；UNC（`\\srv\share`）与无远端基底时保持原「重置到本地」行为。
- **点「新建本地工作区」报 `cannot get property "remote" without inject`**：浏览降级改造新增的 `ctx.remote.directoryPicker` 访问点没有在客户端工厂的 cordis inject 声明里登记，而 cordis 对未声明的属性读取直接抛错（可选链也躲不掉，抛错发生在 getter 里）。现在 inject 数组补上 `'remote', 'remote.directoryPicker'`（对齐 dsh-client-ui-workspace 的声明方式）；同一个 apply ctx 覆盖 `makeLocalPicker` 与 `LocalDirectoryBrowser` 两个访问点，声明一次即可。
- **勾选「转发 ssh-agent」后目录浏览不可用**：引擎此前把 `agentForward` 塞进 ssh2 的连接级 config，而 ssh2 会把连接级该字段当成整条连接的转发许可——连接上没有配置 agent（key / password 认证正是如此）时 `connect()` 直接抛 `You must set a valid agent path to allow agent forwarding`，连接建不起来，SFTP 浏览随之全挂；即便有 agent 也会把转发请求加到包括只读 SFTP 在内的所有通道上。现在连接级不再携带该字段：转发意图记在连接记录上，由统一的 `channelExecOptions` 只在 exec / shell 命令通道上表达（快照 exec、`openChannel` 的监视器 / 终端 / 持久 shell、shell 与 subprocess 路由全部走它），SFTP 路径不受影响；需要转发而连接上没有 agent 时（key / password 认证）会探测本机 ssh-agent 并挂上（配置的密钥 / 密码仍是第一认证方式，认证类型不变），本机没有 agent 时转发空转、连接照常；agent 认证且无 ssh-agent 的明确报错保持不变。
- **`local-exec` 技能正文不再引用不存在的 `ssh_workspace_reverse_forward`**：正文④节原写反向（本机 → 远端，`ssh -R` 语义）转发「部署提供 `ssh_workspace_reverse_forward` 工具时可用」，但插件注册的模型工具只有 10 个 `ssh_workspace_*`（hosts / mount / unmount / enable / status / exec / transfer / shell / forward / unforward），其中没有 reverse_forward，`lib/forward.js` 也只实现「远端端口 → 本机 localhost」（`ssh -L` 语义）一个方向——那是一条悬空引用，模型照正文点名调用只会得到「工具不存在」。现在④节如实表述：本插件不提供反向（本机 → 远端）转发工具，远端侧要访问本机服务属于网络层问题（如远端经局域网直达本机 IP），不经本插件解决；节标题随之从「端口转发的两个方向」改为「端口转发的方向」。仅技能正文文字修正，运行行为无变化。

## [未发布]

### 新增

- **适配 DSH 0.2.2-rc.5（2026-12-10 增加支持，已标注适配；旧版本声明全部保留）**：宿主于 2026-12-09 升级到 0.2.2-rc.5 后，本插件完成一轮兼容性核对，结论**兼容**（核对中发现并修复的「已坏」项见下方「修复」节）。逐面核对结果——`client.inject` 的 5 个 `@deepseek-ai/dsh-client-*` 模块（`dsh-client-locale` / `dsh-client-ui-renderer` / `dsh-client-ui-sidebar` / `dsh-client-ui-layout` / `dsh-client-ui-workspace`）在 0.2.2-rc.5 全部存在（均 0.2.2-rc.5 版）且注入语义未变：`dsh.client`（`platform: 'web'` + `inject` 包名边）清单声明与 `exports["./client"]` 装载契约不变，`window.__ModuleLoader__`、`apply`/`inject` 导出面不变，`locale.register/bind`（`{zh,en}` 双语字典形态）、`slots.inject/register`、`__DSH_DIRECTORY_PICKER__`、`remote.directoryPicker.pick` 都在位，本插件用到的全部槽位名（`sidebar.panellist`、`main`、`sidebar.right.tab.files.actions`（owner 仍交 `absolutePath`）、`shell.overlay`、`conversation.hero.workspace.directoryFlow`、`sidebar.workspaces.directoryFlow`）全部健在——唯一新增是 ui-workspace 的第三个目录流槽位 `workspace.picker.directoryFlow`（供 `workspace.picker` 工厂产出物用；该槽位空缺时此类入口本就不显示「添加工作区…」，属按设计的新可选面，本插件无需动作，见 docs/development.md 的存疑清单）。`cordis.patch.yml` 的 `- insert` 行格式与 `{id, name, config}` 行字段不变、`dsh.bundle.patch` 层应用顺序不变；宿主端 import 与服务面逐项确认未变：`dsh-fs` 的 `FsError`/`FsTargetKey`/`FsVersion` 与 `FileSystem` 各抽象方法、`dsh-tools` 的 `defineTool` 与 `tools.register`、`shell`（`ShellExecSpec` 各字段与 `execute` 把手形状）、`subprocess`（`SubprocessSpawnSpec` 与 `spawnTerminal`）、`webServer.register`/`WebRoute`（`kind: 'exact'|'prefix'`）/`webServer.host`、`workspaceRegistry.list()`、`systemPrompt.section` 与 assembly 的 `agent.session.header.cwd`、`sessionProjections.register` 的 `workingDirectory` 单元（0.2.2-rc.5 的注册形状与放宽补丁预期逐字一致）、`skills.register` 与 `SkillSource 'runtime'`、版本门禁 `engines.dsh`（`semver.satisfies` + `includePrerelease`，engines 存在时单独决定）与 `readPeerNames`/`routeLinked` 的 peer 消费——用宿主自己的 `evaluatePluginCompatibility` 实测本插件清单对 0.2.2-rc.5 通过。上游缺陷 `refine(isAbsolute)`（UPSTREAM-1-working-directory-isAbsolute）在 0.2.2-rc.5 仍在，投影放宽补丁照常自检并生效。版本声明处全部同步：顶层 `engines.dsh` 显式声明（见下一条，向上开放、覆盖并标注 0.2.2-rc.5 已适配）、`peerDependencies` 原样保留、两份 README 徽标下补「0.2.2-rc.5 已适配」一行、`docs/development.md` 的维护约定补日期。

- **显式声明 DSH 版本支持（顶层 `engines.dsh: ">=0.2.0-rc.1"`）并把它钉进测试**：本插件对 DSH 版本的支持此前是**隐式的**——清单没有顶层 `engines.dsh`，宿主 `app-boot` 的 `unmetRequirements` 回退用 `peerDependencies["@deepseek-ai/dsh"]`（`>=0.2.0-rc.1`）做兼容性判定。范围虽然已覆盖新升级的 DSH 0.2.2-rc.5，但没有显式声明、没有测试钉住、文档也没说验证过哪个版本。本次按宿主真正读取的路径补上显式声明（仓库历史曾在错误路径 `dsh.engines.dsh` 下声明过、因宿主不读该路径已删除——这次写在 `unmetRequirements` 优先读取且**单独决定**的顶层）：`package.json` 的 `engines` 在 `node: ">=20"` 旁新增 `dsh: ">=0.2.0-rc.1"`——从原下限起**向上开放**，同时覆盖原有支持的全部版本（0.2.0-rc.1、0.2.1 …）与本次新升级的 0.2.2-rc.5（本机实测），**是多版本支持而不是钉死一个版本**；`peerDependencies` 原样保留（npm optional 语义防止自动装出一份私有宿主副本，宿主 `routeLinked` 的 `readPeerNames` 仍消费 peer 列表——只是 peer 不再参与版本判定）。测试：`peers-smoke` 头注释里「宿主在没有顶层 `engines.dsh` 时才读 peer」的旧说法按新现状改写，并新增 9 项断言（15→24 项）——顶层 `engines.dsh` 存在且为非空字符串、范围是向上开放的 `>=` 下限（不得退化成单版本钉死）；本仓没有 semver 依赖也不新增，套件自实现只认 `>=X` / 裸版本两种形态的小比较器（宿主门禁用 `semver.satisfies` + `includePrerelease`），以其做三条 precedence 冒烟（预发布标识符按数值比、正式版高于自身预发布、核心位压过预发布）、三条多版本覆盖（范围必须同时满足 `0.2.0-rc.1` 原下限 / `0.2.1` 历史稳定版 / `0.2.2-rc.5` 本次新升级版本）与一条反向证明（裸版本钉死必然不满足其余受支持版本——套件能证明这一点，钉死就不可能悄悄溜回来）。文档：`docs/development.md` 依赖解析一节改写（版本门禁由顶层 `engines.dsh` 单独决定，peer 保留的理由是 npm optional 语义与 `routeLinked`/`readPeerNames`），并新增维护约定——今后 DSH 升级同步评估 `engines.dsh` 支持范围：只增不删、保持开放 `>=` 形态、不写单版本钉死，确需收窄时只抬下限并同步 `peers-smoke` 多版本断言与两份 README 徽标；`peers-smoke` 表行（24 项）同步；两份 README 的 `DSH >= 0.2.0-rc.1` 徽标与新声明一致，未改动。验证：`npm run lint` 93 模块解析通过；`npm run check:docs` 35 个 markdown 文件链接全通；`node tests/peers-smoke.mjs` **24/24**；`npm test` **57/57 套件、3002 项 PASS、0 失败**（6 个套件因环境跳过：assembled DSH tree / 真实 dsh-tools / 未设 `DSH_WS_TEST_ALIAS` 的 live 与 acceptance）。

### 修复

- **远端工作区接入 `apply_patch` 的三个接缝（`patchText` / `deleteFile` / `moveFile`），并修掉 `editText` 版本守卫读错字段（2026-12-10，DSH 0.2.2-rc.5 兼容性核对中发现）**：`dsh-tool-fs` 的 `apply_patch` 工具是 0.2.0-rc.2 之后新出现的（rc.2 只有 `read`/`write`/`edit`/`read_image`，全部走已被远端半边接管的接缝），它通过 `ctx.fs.patchText`（update 操作）、`ctx.fs.deleteFile`（delete 操作）、`ctx.fs.moveFile`（move 操作）落盘——这三个名字此前不在 `patch-fs.js` 的接管清单里，远端工作区上 `apply_patch` 的 update / delete / move 会带着 `ssh://` 目标落进**本机**后端而报错。修复分两处：① `patch-fs.js` 的 `REMOTE_METHODS` 补上这三个名字（对旧宿主是惰性的——没有 `apply_patch` 工具就没有人调它们；基座没有这几个方法时本地调用照旧如实报「does not implement」）；`remote-fs.js` 的路由类按 `fs-local` 的语义补齐三个远端实现——守卫走接缝的意图信封 `{version}`、`FS_STALE_VERSION`/`FS_NOT_REGULAR_FILE`/`FS_PATCH_MISMATCH`/`FS_SAME_TARGET`/`FS_NOT_OBSERVED` 逐一对齐、hunk 用宿主自己的纯匹配器 `@deepseek-ai/dsh-fs-patch` 的 `applyHunks`（**惰性加载**：该包只随带 `apply_patch` 的宿主分发，0.2.0-rc.2 树里没有，顶层 `requirePeer` 会让本插件在旧宿主上加载即败，惰性后旧宿主永远走不到这条路径）、LF 归一化做 diff 基准并在落盘时还原存量 CRLF、`before` 基准按 `fs-local` 同款上限（10 MiB，二进制 / 超限回报 `null` 不阻塞变更）、`moveFile` 按「先发布目的地再删源」并支持 `sourceDeleted: false` + `sourceFailure` 的保留源结果、跨世界（远端↔本机）move 明确拒为 `FS_IO_ERROR`（接缝契约本就要求两端同属一个 provider）；② 顺带修掉核对中发现的存量缺陷：`editText` 的版本守卫拿 `versionOf(existing)`（字符串）与整个 `expected` **信封对象**比较——宿主传的是 `fs/edit-intent` 的 `{version}`，于是只要有任何 intent 监听方回了意图（如观察策略开启），每次带守卫的远端 edit 都会被误判 `FS_STALE_VERSION`。改成读 `expected.version`（与 `fs-local` 的 `requireFile` 同口径；裸字符串形状仍兼容）。测试：新增 `tests/fs-apply-ops-smoke.mjs`（34 项，注册进 `tests/run.mjs`）——接管清单三名字安装/卸载、旧宿主（无三接缝的基座）可装且本地调用如实报缺、远端目标走 SFTP 半边、`patchText` 全套语义（应用/发布/CRLF 还原/新鲜与过期守卫/不匹配 hunk/目录拒绝）、`deleteFile`（基准/守卫/目录拒绝/二进制 `before:null`）、`moveFile`（create/update/同目标/跨世界/源过期/`createIfAbsent` 占用/源删除失败保留源/hunk 带入）、`editText` 信封字段修正的正反两向；hunk 应用类断言在缺 `@deepseek-ai/dsh-fs-patch` 的纯桩环境自动跳过（27 通过 + 7 跳过），真实宿主树 34/34。验证：`DSH_CORE_ROOT` 指向 0.2.2-rc.5 真实树跑本套件 **34/34**；桩根下 **27 通过 + 7 跳过**（hunk 应用类）；`npm run lint` 94 模块解析通过；`npm run check:docs` 35 个 markdown 文件链接全通；全量 `npm test` **58/58 套件成功、2898 项 PASS、0 失败**（6 个套件因环境跳过：assembled DSH tree / 真实 dsh-tools / 未设 `DSH_WS_TEST_ALIAS` 的 live 与 acceptance；`fs-apply-ops` 在桩根下的 7 项 hunk 断言自动跳过，真实树已单独跑满）。文档：`docs/development.md` 的存疑清单、`docs/features.md` 工具面补一行。

- **Niubash 后台任务不再可能「永远初始化中」：取消立即落定、15 分钟总超时、清理不阻塞结果、reuse 采纳写记录**：上一版把部署改成后台任务后，e2e 在真实 win 主机上撞到一条此前只存在于真机上的失败路径——SSH 通道中途断开，部署器停在一次 SFTP 写回调上永不返回。实测后果：任务 `running:true` 持续 25 分钟以上；`POST /niubash/cancel` 答 `{cancelled:true, job:{running:true, finishedAt:null}}`（取消只发了 abort，没人接住），连续轮询 12 次仍是 running；主机上残留 `.stage-*` 目录；状态查询 `initialized:false record:null`，可 job 明明成功 `reused:true`（复用了既有树却没写记录）。现在：① **取消立即 settle**——`cancelNiubashJob` 先把快照同步落定为 `running:false, ok:false, cancelled:true, error:null, finishedAt:now` 再 abort，同一 alias 立刻可重新 `start`；落定是 first-wins（`finalized` 标记），晚到的部署 promise 即使再 settle 也不能把 `running` 翻回 true 或覆盖已落定字段。② **15 分钟总超时看门狗**（导出常量 `NIUBASH_JOB_TIMEOUT_MS = 15 * 60_000`，测试可用 `options.timeoutMs` 注入小值）：到点落定为 `error: '初始化超时（15 分钟）：连接可能已断开或远端无响应，请重试或更换放置路径'`、写一条 `KINDS.degraded` 诊断并 abort；计时器在**任何** settle（成功 / 失败 / 取消 / 超时）清理并 `unref`。③ **旧树清理 fire-and-forget**：强制重建换下的 `.previous-*`（e2e 环境约 940 MB）在记录 + 远端校验完成后后台删除，失败只 warn——此前 await 在 return 前，把已成功的任务继续挂在 running。④ **stage 残留**：失败 / 取消 / 超时的当前 `.stage-*` 后台删除；每次新 publish 前再按同父目录清扫至多 20 个 `.stage-*` 兄弟（只认本模块前缀，**排除本次自己的 sibling，且只清 mtime 超过 10 分钟的**——清扫与发布并行，不能误删并发中的新树；没有 mtime 的跳过），两者都不阻塞结果。⑤ **reuse 必须写记录**：抽出 fresh / reuse 共用的记录助手（`mutateHosts` 写 `bashProvisioned` + `forgetDialectCaches` + `noteNiubashPresence`），reuse 的 `provisionedAt` 取**采纳时间**（now）；「未初始化 + 上次结果已就位」的矛盾从根上消失，注入门控立即命中。边界：取消仍不算失败（不写 degraded）；超时算失败（写 degraded）；引擎 dispose 仍走取消语义。测试：`niubash-engine` **103 项**（取消同步落定 / 立刻重启 / 晚到 settle 不覆盖 / 心跳超时 / 诊断 / 源码契约：previous 后台删除、stage 清扫、两分支共用记录助手）、`niubash-routes` **70 项**（cancel 答复 running:false + finishedAt、取消后立刻再 start、reuse 采纳写记录并让 status 直答 initialized、presence 命中）。文档见 [docs/hosts.md](docs/hosts.md) 的「任务生命周期」、[docs/features.md](docs/features.md) 与 [docs/ui.md](docs/ui.md)。

- **Niubash 初始化改为真正的后台任务，弹窗运行中随时可关（关窗不再等于取消）**：此前 `POST /niubash/init` 把整段部署骑在**请求自己的 AbortSignal** 上，`req.on('close')` 就是取消——所以弹窗在部署期间必须禁止关闭（关窗等于杀掉正在进行的 33 MB 上传），刷新页面同样会中止，面板/卡片上也看不到任何进度，用户只能干等一个不可离开的窗口。现在引擎新增**按 alias 的任务注册表**：`startNiubashJob(alias, {placement, installRoot, force, source})` 是唯一入口（同一 alias 至多一个任务，重复发起返回 `started:false, alreadyRunning:true` 与同一个快照，绝不并排部署两棵树），`cancelNiubashJob` 是唯一取消，`niubashJobOf` / `niubashJobList` 交出**只读快照**（`running` / `startedAt` / `finishedAt` / `placement` / `installRoot` / `ok` / `cancelled` / `error` / `result`，内部 AbortController 与 promise 永不出模块）。`POST /niubash/init` 在既有参数校验之后**立刻**返回 `{ok:true, started:true, job}`，请求结束（`close`）**不再**中止任务；新增 `POST /niubash/cancel`（body `{alias}`）答 `{ok:true, cancelled, job}`，没有运行中任务时 `cancelled:false` 并带回现状；`GET /niubash/status` 增加 `job`，且**该主机有运行中任务又无 `bashProvisioned` 记录时跳过三级放置探测**（`probe.skipped: 'job'`）——不和部署抢同一棵树，也不让打开弹窗卡在一次必然输给部署的 `--version` 上；面板 `GET /status` 增加所有主机的任务快照列表 `niubashJobs`。后台任务失败写 `engine.diagnostics.record(KINDS.degraded, …)`（复用自动部署的失败口径，主机照旧可用、只是继续按 cmd 派发），成功保持既有记录 + presence 缓存链路；**取消不算失败**（`ok:false, cancelled:true`、`error` 为空、不写 degraded 诊断、主机记录原封不动）。`kickNiubashAutoDeploy` 重构为复用同一个任务入口，自动部署与手动初始化共用**一把按 alias 的守卫**（保存 / 新连接两处既有门槛一字不改：os=win、`niubashAutoDeploy=true`、无记录、每次新连接一次、失败不重试风暴），它启动的任务在弹窗／面板／取消路由里与手动任务完全同等可见。客户端：弹窗标题栏 ×、遮罩点击、「关闭」按钮**任何时候**都能关且关闭绝不取消；运行中显示「后台初始化中…（可关闭此窗口，初始化会在后台继续）」并同时保留「取消」与「关闭」；打开弹窗读 `status.job`，运行中约 **1.8 s** 轮询一次（一次只有一个请求——下一 tick 在上一份答复落地后才排期，任务 settle 立即停，组件卸载清 timer），start 成功即回调一次面板 refresh（面板的卡片 chip 与它的“有运行中任务才轮询”都读 `/status`，不通知的话“点开始 → 立刻关弹窗”会让面板对这次任务一无所知），settle 后若弹窗还在就 toast 成功/失败并再次回调面板 refresh，重新打开能看到运行中或上次结果。面板：有运行中任务的主机卡片显示「Niubash 初始化中…」，并**只在存在运行中任务时**每约 2 s 发一条轻量 `/status`（任务清空即停，绝不无条件轮询），任务 settle 时 toast 一次（该主机弹窗正开着时交给弹窗、不重复）并做一次完整 refresh；刷新页面后仍能从 `/status` 恢复显示。重新初始化语义不变（换放置路径 / 升级版本，复用 force / 原子替换）；取消后原本已初始化的主机仍显示已初始化（记录未动），从未初始化的回到未初始化。路由总数 **38 → 39**。测试：`niubash-routes` **65 项**（init 立即返回、快照字段白名单、重复发起幂等、`req→close` 不取消、cancel 三态与 400、status 带 `job` 且运行中跳过探测）、`niubash-engine` **84 项**（任务注册表、快照形状、取消不写 degraded、dispose 中止、自动部署与手动初始化双向共享守卫）、`backdrop-dismiss` **38 项**（Niubash 弹窗运行中也必须可关、取消走专属路由）、`client-shape` **87 项**（关闭不取消、只有 running 才轮询、start 成功即通知面板、面板轻量轮询门禁、主机卡片 chip、双语文案），`node tests/run.mjs` 54/54 套件全绿。文档见 [docs/ui.md](docs/ui.md)、[docs/hosts.md](docs/hosts.md) 与 [docs/features.md](docs/features.md)。
- **选中 Windows 类型后主机编辑器内容溢出弹窗、盖住 footer**：`.sshwsp-dialog` 是 `max-height:80vh` 的 flex 列，但直接子节点 `.sshwsp-form` 既没有 `overflow-y:auto` 也没有 `min-height:0`，选 Windows 后多出「Bash 路径」+「自动部署 Niubash」两行及它们的 hint，内容高度超过 80vh 就从弹窗底部**画到外面**、盖住/越过 footer（表现为「窗口超出弹窗、样式变形」）。根子在 flex 项的自动最小尺寸等于内容高度：少了 `min-height:0`，拒绝收缩的是 body 而不是它自己，于是滚动的是对话框、footer 被推出可视区。现在 `HostEditor` 与「初始化 Niubash」弹窗都改成**标题 + 可滚动 body + footer** 三段（复用 `.sshwsp-dialog-body`），配套三条 CSS 契约：`.sshwsp-dialog` 加 `overflow:hidden`（内容不得画到圆角盒外）、`.sshwsp-dialog-body` 补 `min-height:0`（正因如此 body 才会真的收缩并滚动）、`.sshwsp-dialog-footer` 与 `.sshwsp-dlg-head` 显式 `flex: 0 0 auto`（不被内容压缩掉）；内容只在 body 内滚动，footer 永远可见。其余对话框的结构与语义一个字节没动（后续有独立 UI 评审）。自查 1440×900 与 1280×800：选中 Windows、展开 Agent 提示词折叠区、出现测试错误 / 初始化结果时都不溢出，`<select>` 不撑破、长 hint 正常换行。测试：`client-shape` 新增滚动契约断言（dialog 裁切 / body 可滚且 `min-height:0` / footer 不压缩 / 两个对话框的 body 包裹 form 且 footer 在 body 之外）。文档见 [docs/ui.md](docs/ui.md) 的「对话框的滚动结构」。

### 新增

- **UI/UX 评审落地（P0 + P1 + 部分 P2）**：① **hint 横向裁切修复**（e2e A 布局 2 条 FAIL）：`.sshwsp-check` 基类的 `white-space:nowrap` 被对话框复选框继承，auto-deploy 的 hint 实测 `clientW 407 / scrollW 863`；现在只在 `.sshwsp-check-text` 与 `.sshwsp-check .sshwsp-field-hint` 内放开换行（`overflow-wrap:anywhere; line-height:1.55`），基类保持 nowrap（面板两个单行复选框不受影响），文案不缩短（docs 要求写明默认目标）。② **7 个动态 i18n key**：`connections.connected/broken`、`hosts.auth.key/password/agent`、`hosts.source.store/sshConfig`（中英对等）；host 卡片的 keyReady / keyMissing chip 收窄为仅 `auth === 'key'` 时渲染（服务端对 password / agent 也回 keyReady，曾出现「密码 · 就绪」），`hosts.keyReady` 中文改「密钥就绪」。③ **Niubash 弹窗说清「当前状态 vs 上次结果」**：状态块加「当前状态」小标题；上次结果加来源 + 时间行（保存时自动部署 / 手动初始化 · 本地化时间）；`reused:true` 时不再渲染上传文件数 / 字节；旧版本「复用成功但没写记录」的矛盾态加一条兜底说明。记录行改成 label / value 两行、路径按任意字符换行 + `title` 全文 + 复制按钮（`.sshwsp-kvrow` / `.sshwsp-mount-path-wrap`），面板已挂载 / 转发行同样补 `title`。④ **主机卡片两段式**：信息在上、操作在下并左对齐换行；删除 / 忘记主机密钥收进 `.sshwsp-host-danger` 危险组（仍在 `.sshwsp-host-actions` 内，e2e 按容器按钮文本定位），忘记主机密钥改 danger 样式，「测试连接」不再是主按钮。⑤ **主机编辑器分组**：连接 / 认证 / 操作系统与 Shell / 默认与行为 / 高级（Agent 提示词最后），label 文本一字未改；窄对话框 520px。⑥ **对话框 chrome 统一**：抽出 `DialogHead`（9 个对话框共用 `.sshwsp-dlg-head` + `h2` + ×），遮罩加 `role="dialog" aria-modal aria-labelledby`，footer `flex-wrap:wrap; row-gap:8px`；**只**对 HostEditor / NiubashDialog / DefaultPathPicker 做「打开焦点进容器（tabIndex=-1）、关闭归还触发元素」，不加 focus trap、不加 Escape 关闭、不改 backdropDismiss 判据。⑦ **运行中反馈**：spinner + 不确定进度条 + 已用时长（1 s 递归 timeout，running 结束 / 卸载即清；`prefers-reduced-motion` 关动画），保留「初始化中…」字面与整句后台提示；运行中 footer「取消」次位（文案不变，悬停提示「中止初始化（关闭窗口不会中止）」）、「关闭」主位；面板 chip 移进别名行（保留 `data-sshwsp-niubash-job` 与「初始化中」文本，轮询仍只在有 running 任务时进行）。⑧ **文案 / 空态 / P2**：`.sshwsp-hint` 用于说明性 prose、`.sshwsp-empty` 左对齐、`forwards.none` 指引下一步；刷新 ghost / 添加主机 primary；滚动条主题变量 + `scrollbar-gutter:stable`；≤560px 响应式（`port` 字段改 `.sshwsp-field-port` 类，单列表单）。**未做**：P2-4（可选）与「两列 dl/dt/dd」的完整形态——记录行按评审 B4 的「label 一行 + value 可换行」实现，复制按钮已加，P2-2 的两列版本与 P2-4 留待后续。测试：`client-shape` **133 项**（hint 换行、kvrow/title、来源/时间、reused、spinner、DialogHead 9 处 + aria + 焦点策略、分组、两段式卡片、空态）、`locale-register` **83 项**（5 个动态 key 族全量对等 + 兜底覆盖 + meta 源码契约 + key chip 门控）、`backdrop-dismiss` 38 项（断言适配多行 backdrop，判据未改）。文档见 [docs/ui.md](docs/ui.md)、[docs/hosts.md](docs/hosts.md)、[docs/features.md](docs/features.md)。
**R3 视觉打磨（纯外观，不动语义/结构）**：对话框容器焦点不再画 2px 外环（可见焦点由具体控件承担）、默认目录输入框与「选择…」回到同一基线、运行进度条改 4px 实心移动条 + 可见轨道；分组标题改 12px/700/主文本色且组间分隔加强、记录行只在「远端路径」保留复制按钮、可滚动 body 改用宿主 `--dsh-scrollbar-*` 变量（不自绘滚动条）、`hosts.source.store` 中文改「本机存储」。测试：`client-shape` **139 项**（新增六条外观契约）。

- **Niubash 载荷化（打包自动拉取官方最新便携包）**：新增 `scripts/stage-niubash.mjs`（npm `prepack` 生命周期，另暴露 `npm run stage:niubash` 便于手动执行）：向 GitHub 拉取 unixwin/niubash 的**最新 release** 的 win-x64 便携包资产（资产名 `niubash-v*-win-x64.tar.gz`），校验后 stage 进包内 `runtime/niubash/`（归档 + 生成的 `manifest.json`）。manifest 由打包脚本生成：`url` / `releaseTag` / `version` / `assetFile` / `sha256` / `bytes` / `stagedAt`，另加 `executableRelativePath` 与 `executableSha256`（打包时本地解包一次算出 bash.exe 摘要再写进 manifest，另含 pin 需要的 name / platform / arch / upstream / upstreamUrl / extractor / prefix）。**幂等与离线**：`runtime/niubash/` 里已有归档且与 manifest 一致 → 跳过下载；`--dry-run`（`npm pack --dry-run` 自动设置的 `npm_config_dry_run`）时**绝不联网**，只校验已 stage 内容（缺失时提示并以 0 退出，保证 `npm run check` 离线可过）；环境变量 `NIUBASH_ARCHIVE` 可指向本地归档跳过下载（镜像场景）；缺归档且不能下载时真实打包**明确报错**退出——绝不静默跳过导致包里没载荷。`package.json` `files` 白名单加 `runtime/`，`.gitignore` 排除 `runtime/`（33MB 级构建产物不入库）。`lib/bash-payload.js` 改造：pin 从「硬编码 v1.5.0 常量」改为「**优先读包内 `runtime/niubash/manifest.json`**（打包生成，`resolvePayloadPin()` / `resolvedPayload()`）」，manifest 缺失（开发者裸仓库）回退现有 v1.5.0 常量 + 在线下载逻辑；部署载荷来源顺序变为 `payloadPath` 本机副本 → **包内暂存归档**（digest 对 manifest 一致时直接使用，打包后的插件部署**完全离线**）→ 在线下载；部署校验链保持 归档 sha256 对 manifest/pin → 解包 → bash.exe sha256 对 manifest → 上传 → 远端 `--version`；新增 `listBashTarGzMembers`（打包侧形状发现：公共根 prefix + bash.exe 相对路径与摘要），运行时权威解析 `readBashTarGz` 不变。文档见 [docs/development.md](docs/development.md) 的「打包与安装」与 [docs/tools.md](docs/tools.md) 的 `ssh_workspace_bash`。
- **Niubash 三级加载路径（放置 / 解析约定）**：远端 win 主机上 Niubash 的放置路径按序三选一——① `<远端项目目录>\.dsh\runtimes\plugins\dsh-ssh-workspace\niubash\`（该主机挂载了项目工作区时可选）② `<远端用户目录>\.dsh\runtimes\plugins\dsh-ssh-workspace\niubash\`（默认推荐）③ 用户选择的目录（弹窗自定义输入，输入的目录即放置根、不再追加后缀）。`lib/bash-payload.js` 新增 `NIUBASH_RUNTIME_RELATIVE` 常量、`niubashRootFor(placement, bases)`（三级放置根计算）、`normalizeWindowsDir`（绝对 Windows 路径校验）；`provisionWinBash` 新增 `installRoot` / `placement` 选项（目标根由放置路径决定；`ssh_workspace_bash` 工具不带这两个选项时维持旧部署根 `~/.dsh-ssh-workspace/bash/<版本>` 不变），回执 `.provisioned.json` 与部署树内新增 **`manifest.json` 副本**（三级探测要求 `bash.exe + manifest.json` 都在才算）。**解析已有 Niubash 的顺序**：主机条目记录的路径优先（`bashProvisioned` 记录，whatever 放置方式，记录路径仍被信任）；未记录时按 ①→②→③ 默认位置探测（`lib/win-bash.js` 新增 `niubashCandidates` / `buildNiubashProbeScript`，一条 cmd `if exist` 嵌套 AND 扫全部候选，命中后仍 `--version` 实测；探测列表第 3 级取旧部署根 `%USERPROFILE%\.dsh-ssh-workspace\bash\<pin 版本>` 作为兼容网——自定义目录只可能通过记录找到）；**旧部署根既有条目继续兼容**，新初始化一律走新路径约定。`bashProvisioned` 记录扩展 `placement`（project / user / custom / legacy）与 `releaseTag` 字段（老记录缺省不影响可信度，`normalizeBashProvisioned` 白名单透传）。
- **win 主机「初始化 Niubash」按钮 + 弹窗**：`os === 'win'` 的主机卡片新增「初始化 Niubash」按钮（跟随现有按钮与对话框模式）。弹窗：显示当前状态（未初始化 / 已初始化：远端路径 + 版本 + 时间 + 放置方式 / 探测到已有部署但未记录），放置路径三选一（项目工作区下拉 = 该主机已挂载的工作区，没有时禁用并提示；用户目录默认推荐；自定义目录输入框），「开始初始化」发起部署并展示结果（上传文件数 / 字节 / 远端校验行）或错误；**进行中可取消**——浏览器 abort fetch 关闭 socket，服务端把同一 `AbortSignal` 一路传进引擎（下载 / 上传 / 远端校验全部响应中止）。已初始化状态下可查看详情、可重新初始化（换放置路径或升级版本，复用既有 force / 原子替换逻辑）。后端新增两条路由（遵守 `/api/dsh-ssh-workspace/*` 规范，**不做轮询**——状态以打开弹窗时的一次查询 + 初始化完成后的一次结果为准）：`GET /niubash/status?alias=`（有记录直答不发探测；无记录按三级默认位置探测一次，顺带返回本进程信任的载荷 pin 与可用的项目放置候选）与 `POST /niubash/init`（复用 `provisionWinBash`，目标根由放置路径决定）。路由总数 35 → 38。
- **Niubash 状态门控注入 + 自动注入内容全局展示页**：`lib/guidance.js` 新模块成为注入文本单一来源——`SSH_WORKSPACE_GUIDANCE` 公告全文（自 index.js 平移，index.js re-export 保持 API 兼容）、`niubashGuidanceSection`（ops 风格 Niubash 使用要点，改写自 dsh-ops `renderBashGuidance` 的 win32 分支：本机 MSYS Bash 而非 Linux/WSL/PowerShell、workdir 接受 `D:/repo` 与 `/d/repo`、drive-less `/tmp` 不是合法 workdir、MSYS 路径拼写、空格加引号、Bash 而非 PowerShell 语法、载荷自带 git/rg/awk 已入 PATH、远端不碰 Windows 自带程序，并**告诉目录地址与版本**）、`sshGuidanceForCwd`（门控判定：会话 cwd → 主机别名 → ①主机条目 `bashProvisioned` 记录 → ②引擎 `niubashPresence` 内存缓存（初始化完成 / 三级探测命中时写入）——**两者都无则返回基础公告逐字节不变，未初始化的主机一个字节都不加**；门控判定全程同步，绝不在注入点发网络探测）。index.js 的公告 section 改为动态 `text` 函数（宿主每个模型步求值，与 agent-prompts 同机制）。**好设计硬性条款落地**：面板新增「自动注入内容」只读展示区（原「自动注入技能」区升级为伞形区块），列出 `SSH_WORKSPACE_GUIDANCE` 全文、local-exec 技能（name / description / whenToUse / 正文 + 未注册显式状态）、各 win 主机的 Niubash 注入段（「命中 / 未命中」徽标 + 版本 + 命中主机的实际注入全文），数据来自新路由 `GET /api/dsh-ssh-workspace/injected`（公告全文 + 技能结论 + 各 win 主机命中状态与注入文本），面板打开时拉一次、每次 refresh 跟随更新。
- **Niubash 自动部署勾选框（`niubashAutoDeploy`，win 主机三态 + 两处后台触发）**：主机编辑器在选了 **Windows** 时（Bash 路径之后）新增「自动部署 Niubash」复选框，**三态**——新建主机默认勾选；编辑已有主机回显存储值，条目里没有该字段的存量主机默认不勾（一次普通保存绝不会凭空触发部署）；已初始化（有 `bashProvisioned` 记录）的主机置灰并把小字换成「已初始化：部署已存在」。勾选框下方小字注明默认部署目标 `<用户目录>\.dsh\runtimes\plugins\dsh-ssh-workspace\niubash\` 并注明放置路径可在「初始化 Niubash」弹窗更改——**编辑器不放路径输入**，换放置路径只有弹窗一个入口。字段全链路：store 校验（存在时必须为 boolean）/ normalize（`=== true` 才落盘，缺省视为 false）/ merge（编辑器总发布尔，勾掉即删键）、`hostSave` payload 白名单、`GET /hosts` 行返回 `niubashAutoDeploy` + `niubashProvisioned`（编辑器三态回显；`HostStore.rows()` 与工具输出 schema 不动）。**触发两处、共享同一把 in-flight 守卫、绝不阻塞**：① `hosts/save` 写入条目成功后，若 `os === 'win'` 且勾选且无部署记录，后台 kick 一次 `provisionWinBash`（HTTP 响应照常返回）；② 引擎 `acquire` 每次**新连接建立**后同样条件再补一次（保存时主机不可达的补偿重试；复用池化连接不触发）——每次连接至多一次，失败记诊断（`degraded`）与 `logger.warn`，不做重试风暴；引擎新入口 `kickNiubashAutoDeploy(alias)` 内部重读条目把关（含放置目标解析：条目已记录目标优先——有记录即不再触发，绝不并排部署第二棵树；否则用户目录默认 `placement: 'user'`），`niubashAutoDeploying` Set 挡同主机并发重入，成功与手动初始化同链路（写记录 + presence 缓存 + 注入门控即刻生效），结果经既有诊断日志 / presence 缓存 / 弹窗状态查询可见，**不推不拉不轮询**。弹窗放置路径三选一默认选中「用户目录」项（此前已是 `useState('user')`，本次补注释与文档固化该默认）。公告 `SSH_WORKSPACE_GUIDANCE` 的 `ssh_workspace_bash` 一行补「新建 win 主机默认自动部署」一句。文档见 [docs/hosts.md](docs/hosts.md) 的「自动部署」、[docs/ui.md](docs/ui.md) 与 [docs/features.md](docs/features.md)。

### 新增

- **Windows 主机 bash 化（探测 + 自备载荷 + 方言统一）**：Windows 类型主机（钉了 `os: "win"` 或探测出 cmd 登录 shell）不再把 Windows 自带程序当主力——**优先使用远端已有的 POSIX bash**：解析顺序为 ①主机条目新增的 `bashPath` 字段（面板编辑器手填，store 校验去空白 / 拒引号换行、留空即删）→ ②已部署载荷（条目新增 `bashProvisioned` 记录）→ ③自动探测（固定候选路径：`%ProgramFiles%` / `%ProgramFiles(x86)%` / `%LOCALAPPDATA%` 的 Git 两种布局、用户级 Git、scoop shim / apps、chocolatey、`C:\tools\msys64` / `C:\msys64`，外加 `where bash` 扫 PATH；`if exist` 单条 cmd 命令一次跑完所有候选，**排除 WSL 启动器** `%SystemRoot%\System32\bash.exe` 与 Store 别名）。每个候选都通过 SSH **实际执行 `bash --version`** 验证（exit 0 且输出含 bash 才算数），结果按连接记录缓存、重连重探。**有 bash 即按 POSIX 派发**：`exec` 命令外层只跑 `"<bash>" -s`，POSIX 命令经 exec 通道 stdin 喂入（彻底绕开 cmd→bash 双层引号——POSIX 脚本内嵌 cmd 命令行需要逐字符穿两层方言转义，stdin 则原样到达；脚本写完即关 stdin，bash 以末条命令状态退出）；子进程桥（rg/git）复用 `buildPosixScript` 同样走 stdin，**带 stdin 载荷的 spec 先把载荷 SFTP 暂存到远端 `/tmp` 再 `< 文件` 重定向**（bash 读脚本有预读，载荷与脚本共用通道会被吞）；`ctx.shell` 接缝（pwsh / bash 工具）的 POSIX 脚本同样经 `"bash" -s` + stdin 喂入（该接缝在无 bash 的 cmd 主机上维持原状——POSIX 脚本进 cmd 失败是既有缺口，本次不扩大也不掩盖）；持久 shell 与 ssh:// 终端直接以 `bash --noprofile --norc` 启动（`cd /d` 先切目录，进程直接启动）；能力探测与退出码标记自然回落 POSIX 拼法。**探测不到且未部署 → 回退现有 cmd.exe 行为一字不改**（用户已确认的选择，非 fail-closed）；PowerShell 默认 shell 的 win 主机维持「不适配」。**自备载荷**：钉版 pin（niubash v1.5.0 `niubash-v1.5.0-win-x64.tar.gz`，url / sha256 `da28cdc4…` / 32931587 字节 / 解包方式 / 可执行文件相对路径与其 sha256 全部写进 `lib/bash-payload.js` 并文档化；发布前已逐字节验证：GitHub release 直连可下、hash 与字节数精确匹配、node zlib+tar 可解、`winuxcmd/usr/bin/bash.exe` 成员 sha256 匹配）——新增 `ssh_workspace_bash` 工具（`action: detect|provision`，显式触发、默认绝不自动下载部署）：`provision` 在 **DSH 宿主侧**下载（或 `payloadPath` 提供本机副本）→ `node:crypto` 流式校验 sha256 与字节数 → **本机**解包（node 内建 zlib + 自写 tar 解析，只收普通文件 / 目录 / 硬链接三类成员，绝对路径 / `..` / 盘符 / ADS / 保留设备名直接拒绝，可执行成员 sha256 复核）→ 经现有 SFTP 通道把解包树整棵上传到远端 `<HOME>\.dsh-ssh-workspace\bash\<版本>\`（先传 `.stage-…` 兄弟目录再 rename 原子发布，中断最多留一个待清扫的 stage；强制重建先把旧树 rename 到 `.previous-…`，发布成功后才删）→ **远端执行 `bash --version` 做完整性确认**（经 cmd `set "PATH=树根;…"` 前缀让 bash shim 定位引擎；顺带让载荷自带的 rg / git 进入 PATH，远端 glob/grep 与变更追踪随之可用）→ 回执 `.provisioned.json` 随树写入（schema 对齐 dsh-ops 的回执模式：pin 的 url / sha256 / 解包方式 / 时间 / 主机别名）→ 版本 / 路径经 `mutateHosts` 记入主机条目并当场清方言缓存（下一条命令即 POSIX）。**红线：远端侧全程只接触 SFTP 写入与 bash 自身**，不碰 tar.exe / Expand-Archive / bitsadmin / curl。新增 `lib/win-bash.js`（候选清单 / 探测脚本与解析 / WSL 过滤 / 实测 / `bashCwdOf` 盘符拼写 / PATH 前缀）与 `lib/bash-payload.js`（pin / 摘要 / tar 解析 / 暂存 / 上传 / 回执 / 部署器）两个模块；`remoteDialect` 返回值形状保持 `'posix'|'cmd'` 封闭集不变（store / 文档 / 既有调用全部兼容），仅语义变为「win 主机有 bash 答 posix」。工具数 10→11（`hosts` 表新增 `bashPath` 列，编辑器新增 Bash 路径输入框与中英文案）。文档见 [docs/tools.md](docs/tools.md) 的 `ssh_workspace_bash` 与「Windows 主机上哪些能力可用」、[docs/hosts.md](docs/hosts.md) 的 `bashPath` / `bashProvisioned`、[docs/features.md](docs/features.md) 与 [docs/architecture.md](docs/architecture.md)。

### 新增

- **主机编辑器「测试连接」（新建与编辑都有）与新建时即可选默认目录（草稿探测通道）**：新增 `POST /api/dsh-ssh-workspace/probe` 路由，请求体携带**表单当前值**（`draft`），服务端经引擎的 `withDraftSftp` 为它开一条**一次性 SSH 连接**，测完 / 列完即关。三条刻意语义：① 不碰连接池——草稿可能与某台已保存主机同名但凭据不同，走池子会复用或挤掉用户正在用的连接；② TOFU **只验证不记录**——别名已有主机密钥记录时照样对照（已知变更过的密钥在测试 / 浏览流程同样被拦下、走就地恢复），但连接成功也不写入新记录，避免为改了名或从没保存的主机在共享的 `dsh-ssh.json` 里攒孤儿指纹（保存后的首次真实连接本来就会 TOFU）；③ 草稿密文只活在这一次连接的内存里，绝不落盘——编辑已存主机时留空的密码 / 口令由服务端从存储回填给这条草稿连接（表单不回显密文，「编辑 → 测试」不重输密码才可能通过），显式填写的新值优先。`action: 'test'` 只测连通（成功 toast 附往返毫秒数，失败按连接错误分类给出可操作提示）；`action: 'ls'` 与 `GET /ls` 同形应答（`path` 回显 / `entries` / `writable`），编辑器的「选择…」默认目录按钮因此不再要求「先保存主机」——表单填好连接信息即可浏览，浏览即实连，选完写回输入框、保存时规范化不变。必填字段（别名 / 主机 / 用户名 / 认证字段）没填好时「测试连接」与「选择…」都禁用并以悬停提示说明缺什么。文档见 [docs/ui.md](docs/ui.md) 的「草稿探测通道」与 [docs/hosts.md](docs/hosts.md)。

- **主机密钥不匹配的就地恢复**：目录列表 / 测试连接吃到「主机密钥与首次连接记录不一致」拒绝时，错误态不再是一句指回面板「忘记主机密钥」的死路文案——凡是可能吃到这个拒绝的地方（「新建远程工作区」对话框、目录浏览器、默认目录选择器、主机卡片的「测试连接」、主机编辑器的「测试连接」）都就地展开恢复区：先并列渲染**已记录 / 本次出示**两个指纹（含密钥类型与记录时间），点「忘记此主机密钥并重试」后进入**确认步骤**（再次并列双指纹 + 中间人警示：「若你没有预期到这次密钥变更，不要继续」），确认才调 `POST /hosts/forget-key` 清记录并**自动重试刚才失败的列表 / 测试**，重连即以新密钥重新 TOFU——插件从不静默信任变更后的密钥，主机卡片上独立的「忘记主机密钥」次级操作保持不变。支撑这件事的后端改造：拒绝错误挂上 `code: 'hostKeyMismatch'` 与结构化 `mismatch` 字段（`{alias, recorded, presented}`），`/ls`、`/test`、`/probe` 等路由经统一的 `routeErrorPayload` 把字段随错误体透传（`/test` 保持 200 `ok:false`、其余 400），客户端 `fetchJson` 把字段挂到抛出的错误上——**客户端渲染恢复区只读字段、从不解析报错文案**。新增冒烟套件 `probe-route`（52 项）与 `host-key-recovery-ui`（51 项），路由总数 34 → 35。文档见 [docs/ui.md](docs/ui.md) 的「主机密钥不匹配的就地恢复」与 [docs/troubleshooting.md](docs/troubleshooting.md) 第 4 条。

### 修复

- **`ssh_workspace_hosts` 在钉了「操作系统」的主机上整个报错（`value.hosts[N].os is not a declared property`）**：主机 `os` 字段上线时（store 的校验 / normalize / `HostStore.rows()` 输出、编辑器下拉、方言分派）漏改了本工具的输出 schema——`rows()` 恒带 `os` 键（未钉 OS 的行值为 `undefined`，返回前会被剔掉），凡是钉了 win / mac / linux 的主机（如数据文件里已保存的 `os: "linux"` 条目）一进结果，宿主对输出 schema 的 `additionalProperties: false` 校验就以「未声明的属性」拒绝**整个工具调用**，模型侧 `ssh_workspace_hosts` 完全不可用。现在 schema 补上可选的 `os`（`type: 'string'`，`enum` 直接引用 `store.js` 的 `HOST_OS`，缺省即「自动探测」），渲染表新增 `os` 列（`win` = cmd.exe、`mac` / `linux` = POSIX shell、`auto` = 按连接探测），模型据此选对命令方言；既有 dsh-ssh.json 数据无需任何手改。文档见 [docs/tools.md](docs/tools.md) 的 `ssh_workspace_hosts` 一节。

- **未钉 `os` 的 POSIX 主机被打上 cmd 方言（每条远端命令都带 `cd /d "…"` 前缀而坏掉）**：Windows 主机 bash 化上线时，`#resolveAndCacheBash` 无条件调用 `resolveWinBash`——三级解析落到第三级探测时发出的是 cmd 语法（`if exist "%ProgramFiles%\Git\bin\bash.exe" … & where bash`），在存量最常见的「自动」主机（未钉 `os`、登录 shell 是 sh / bash）上这是 POSIX sh 的语法错误（`Syntax error: "(" unexpected`、stdout 为空），探测得 0 候选 → `record.bash = null` → `remoteDialect` 把「bash 没有答案」误读成「cmd 主机没有 bash」，整台 POSIX 主机被缓存成 `cmd` 命令方言。这是旧逻辑（`loginDialect` 的 `echo %COMSPEC%` 短路链，那条链还在、只是新代码没先问它）弄丢的性质。现在登录 shell 先门住整条 bash 解析链：`#resolveAndCacheBash` 在 `resolveWinBash` 之前先解析 `loginDialect`——posix 登录 shell **完全跳过三级解析**（cmd 语法的探测命令一步都不发出，`record.bash = null` 语义不变），钉了 `win` 的主机在该处零往返短路成 `cmd`、照旧跑三级解析；`remoteDialect` 也在咨询 bash 之前先问 `loginDialect`，posix 登录 shell 直接答 `posix`（否则 `bash = null` 仍会被 `bash !== undefined ? 'posix' : 'cmd'` 映射成 cmd）。既有性质全部保持：`bashResolving` 共享 in-flight 与 token 写回守卫（登录门在 in-flight 窗口内，并发调用者共享同一次探测，`forgetDialectCaches` 落在窗口内仍使写回失效）、探测窗口内 `exec` 的 raw 直通（`resolvingBash === true` 读缓存不走共享任务）、`execRaw` / `loginDialect` 自身不经 bash 分派。同族路径核查：钉 `mac` / `linux` 的主机由 `remoteDialect` 首个短路挡下，不发任何探测；`bash-payload.js` 的 provision 本就以 `loginDialect !== 'cmd'` 给出明确报错（POSIX 主机无需部署），不改；`shell.js` / `patch-terminal.js` / `patch-subprocess.js` 都先过 `remoteDialect` 再取 bash，随方言修正自然恢复；`tools.js` 的 bash detect 对 POSIX 主机经 refresh 重解析后正确回报「无 bash、方言 posix」。JSDoc（`remoteBash` / `remoteDialect` / `#resolveAndCacheBash` / `loginDialect`）与 [docs/tools.md](docs/tools.md) 的 `ssh_workspace_bash` 一节对「探测只发生在 cmd 登录 shell 主机上」的表述一并订正。

## [0.2.7] - 2026-10-24

### 新增

- **连接事件可查**：`ssh_workspace_status` 与面板 status 路由新增 `events`，记录最近的连接 / 断连 / 重连 / 降级事件。
- **统一命令入口**：新增 `npm test` / `npm run lint` / `npm run check:docs` / `npm run check`，CI 与发布流程改用同一组命令。
- **贡献者与安全说明**：新增 `CONTRIBUTING.md`、`SECURITY.md`。
- **退役模式单独成文**：新增 [docs/upstream-workaround-pattern.md](docs/upstream-workaround-pattern.md)，写明上游补丁该在什么信号出现时撤掉。

### 修复

- **退役信号只写进无人读取的日志**：上游补丁的退役信号原先只进 `ctx.logger`，本部署无人读；现在经状态接口的 `upstreamWorkarounds` 字段与一条 `upstream` 事件暴露。
- **「探不到宿主」被当成「宿主仍有缺陷」**：上游补丁的探测从布尔改为六态，两者不再混为一谈。
- **断言失败只说结论**：`projection-real-smoke` 中「缺陷仍然存在」的失败信息现在直接给出删除补丁的步骤。
- **加载失败的 peer 包被静默跳过**：检测器新增 `broken`（解析到但加载失败），套件失败而非跳过，且不再被报成「没装」。
- **真包与替身并存被报成「真包」**：整树判定要求所查的每个包都是真的，并存时报 `mixed`。
- **`boot-smoke` 自己维护一份 peer 检测**：现在统一走检测器。
- **两个 stub 缺少 `__dshStub` 标记**：`dsh-tools` 与 `cordis` 的替身已补上。
- **`ssh2` 缺失被说成「宿主 peer 包」**：现在按角色区分，本包依赖缺失给出 `npm ci`。

### 测试

- 新增 `tests/peer-mode-smoke.mjs`，用四态合成树驱动检测器自身。

### 文档

- [docs/upstream-workarounds.md](docs/upstream-workarounds.md) 的退役判据改按状态集说明，删除步骤补齐相关字段。
- `development.md` 新增「日志与诊断」一节，并校正套件与断言计数。
- `troubleshooting.md` 的连接排查改为先看 `events`。

## [0.2.6] - 2026-10-21

### 修复

- **`ssh://` 会话打不开**：`cwd` 为 `ssh://` 的会话打开时报「历史加载失败」，删缓存也无效；现在能正常打开。
- **npm 装出第二份私有宿主**：安装本插件时 npm 会另装一份私有宿主副本，插件随之加载到第二份 `dsh-fs` / Cordis（服务实例分裂）；现已不再发生。
- **版本约束从未生效**：`package.json` 里写在 `dsh.engines` 下的版本要求不被读取，已删除，改由 `peerDependencies` 声明。

### 清理

- 删除 `patch-terminal.js` 中从未被调用的 `remoteTargetOf`。
- 13 个只在本文件内使用的 `export` 收回为内部定义。
- 去掉 `routes.js` 未使用的 import，以及两条没有调用方的客户端 API 映射。
- 删除 16 个没有任何引用的界面文案键（中英词典同步，现为 163 定义 / 163 引用）。
- 删除 `scripts/verify-sftp.mjs` 中的死代码，以及仓库根目录遗留的 `.peer-stubs/`。

### 文档

- 新增 [docs/upstream-workarounds.md](docs/upstream-workarounds.md)：登记绕开宿主缺陷的临时补丁，含退役信号与删除步骤。
- 根 README 的「快速开始」补上从源码仓库使用的步骤：`git clone` 后必须先 `npm ci` 再重启客户端，否则插件不会加载（`ssh2` 是直接依赖，不随 clone 到位）。
- 根 README 的版本号示例更新为 npm 上当前的 `latest`。
- 校正 `development.md` 等文档中的套件与断言计数。

## [0.2.5] - 2026-10-19

### 修复

- **文件上传可以落到远端工作区之外**：`ssh_workspace_transfer` 与面板上传此前只做模式与范围判定，缺少挂载根与符号链接判定，同一路径 `write` 会拒绝而上传照常落下。现在上传与 `write` 共用同一道判定，递归上传对每个创建的目录逐一判定。
- **远端 `workspace-write` 拒绝写 `/tmp`**：本地允许的暂存目录在远端被判成工作区外，导致远端构建全部失败。现在会话范围与挂载围栏都认该主机的 `/tmp`，且只对已有挂载根的主机生效。
- **读不懂的沙箱模式在远端等于放行**：三个被认可的模式之外的任意字符串会同时跳过模式围栏与范围围栏，命令面更是按最宽模式执行。现在写入与命令一律拒绝，文案不再把它说成用户选的「仅可查看」。
- **范围拒绝的文案指向一条一定会再失败的出路**：补上「目标还须在某个已挂载工作区内，否则先挂载」。
- **「仅可查看」没能挡住远端写入**：会话切到 `read-only` 后 `write` / `edit` 仍能改写远端文件且无任何提示，而模型的系统提示要求它先试。现在按会话模式拒绝。
- **围栏外写入被报成「在 danger-full-access 下被拒，可升权重试」**：挂载围栏与停用围栏改用各自的错误码，真实原因能直达模型。
- **`ssh_workspace_transfer` 的上传不受模式约束**：`read-only` 会话能上传而同一会话的 `write` 已被拒。现在上传同样受模式门禁约束，下载不受影响。
- **命令执行完全不看模式**：`ssh_workspace_exec`、`ssh_workspace_shell` 与 `workdir` 为 `ssh://` 的 `bash` / `pwsh` 在 `read-only` 会话下照常执行（含 `rm`）。现在统一拒绝；`close` 与读取类操作不受影响。
- **终端同样不受模式约束**：`terminal_open` 与内建侧边栏终端在 `read-only` 下照常开 shell；会话在运行中被切成 `read-only` 后仍继续接受命令。现在开 PTY 与逐次写入都要判定，控制字节（SIGINT、关闭）保留例外。
- **下载失败被浏览器存成文件**：`GET /download` 出错时回答 200 + JSON，被当作文件内容保存。现在按错误码返回 404 / 403 / 400 / 500。
- **`workspace-write` 没有收窄到会话自己的工作区**：可以写同一主机的兄弟根，也能写另一台主机的已挂载根。现在与本地一致。
- **策略解析失败被说成「用户选了仅可查看」**：文案改为说明这是接线问题、切换模式无用。
- **拒绝文案不再假装能升权**：这一族工具没有 `sandbox_permissions` 参数，改为给出「切换模式」这条真实出路。
- **在对话框里拖选文字会关掉整个流程**（[#1](https://github.com/siqyka/dsh-ssh-workspace/issues/1)）：遮罩的关闭判据改为「按下与松开都落在遮罩上」，只认主键，忙碌时拒绝关闭。

### 文档

- 补全命令执行面受模式约束的说明，并修正多处与实现相反的描述（「浏览目录」被说成已屏蔽、文件右键菜单遗漏上传与下载、路由与列表计数错误）。
- 补全错误码表（新增远端专用的 `FS_OUTSIDE_WORKSPACE`，补上 `FS_ABORTED`）。
- 两个 README 的全部仓库内链接与头图改为绝对 GitHub URL，修复 npm 页面上 12 个链接与头图失效。
- 新增 `scripts/check-doc-links.mjs`，校验文档链接、锚点与仓库内绝对 URL。

## [0.2.4] - 2026-10-18

> 0.2.3 的 tag 已推送，但该版本从未出现在 npm 上，因此 0.2.3 与 0.2.4 的全部改动都在本版首次发布。

### 修复

- **CI 在 Node 20 上崩溃**：代码用了 Node 22 才有的 `Promise.withResolvers()`，而 `engines.node` 声明 `>= 20`、CI 也按 Node 20 跑。0.2.3 因此完全没有发布出去。现在改为自带的等价实现。
- **停用工作区的会话没有置灰、仍然可用**：标题变灰而下面的会话照常可点。现在会话行一并置灰且不可点。
- **客户端 bundle 语法错误也能全绿通过**：测试把 bundle 当文本读，一个解析不过的文件照样满足全部断言。现在增加语法解析检查。
- **向输入框拖入一个文件会生成约 22 个同样的 chip**：模块重复加载时监听器叠加。现在一次派发只消费一次。
- **本地化词典未更新**：新键渲染成原始键名。
- **空态 / 加载中 / 错误占位符失去内边距与居中**：一条样式规则被误删，已恢复。
- **`ssh_workspace_enable` 会被自己的围栏挡住**：改用原始连接探测，`ssh_workspace_mount` 同一处问题一并修复。
- **`forget` 模式只清清单、不清围栏**：留下「面板里已无这一行、运行时却仍拒绝一切操作」的工作区，用户无从恢复。
- **启动 DSH 会把所有已挂载工作区的主机连上**：侧边栏渲染时的状态查询会真的建立连接。
- **`detach` 会把会话藏起来**：保留工作区记录却归档了它的会话。

### 新功能

- **端口转发持久化**：映射写入 `dsh-ssh.json`，面板可开启 / 断开 / 删除单条映射，并有「启动时自动开启隧道」总开关。已存映射强制严格端口模式，本地端口被占用就报错而非静默漂移。
- **面板列表滚动**：主机、端口转发、已挂载工作区、已停用工作区四个列表超过 5 条时改为滚动视口。
- **工作区停用 / 启用**：卸载改为可逆。默认保留工作区记录与会话（侧栏那一行仍在、置灰），可随时重新启用。
- **停用即全局停机**：停用的工作区对除 SSH 连接外的一切操作都被拒绝——读、写、列目录、变更监视、执行命令、开终端、glob / grep / git、文件传输。
- **`ssh_workspace_enable`**：新增工具与路由，重新挂载并取消归档；启用前会验证远端目录仍存在。

### 变更

- `ssh_workspace_unmount` 默认改为 `detach`（原为 `deregister`），新增 `mode` 与 `archiveSessions` 参数。
- `forget` 归一化为 `deregister`，旧拼写仍被接受。
- 「同时删除工作区记录」现在会同时清掉持久清单与运行时围栏。
- 断开主机与手动断开端口现在行为一致：映射保留、不留下任何可解释为故障的提示。
- `POST /test` 改为探测后释放连接；被端口转发钉住的连接不释放。
- `POST /hosts/disconnect` 连带拆除该主机的端口转发。

### 文档

- 新增 [docs/features.md](./docs/features.md)：按能力域列出完整功能清单，每项写清做什么、依赖什么、缺依赖时退化成什么样。
- 删除 `docs/optimization-plan.md`、`docs/roadmap.md`、`docs/_template.md` 三篇内部流程文档。

## [0.2.3] - 2026-10-17

### 新功能

- **远端 PTY 终端**：终端在 `ssh://` 工作目录上开在远端，补齐了此前唯一的能力缺口。启动的是远端自己的交互式 `sh`，不复用本机方言的命令行。
- **浏览器端下载**：文件选择对话框的每个文件行新增下载按钮，经 `GET /download` 流式取回字节并交给浏览器保存。

## [0.2.2] - 2026-10-17

### 新功能

- **端口转发恢复**：远端 dev server 映射到本机 `http://localhost:<port>`，映射随 SSH 连接存活，断开即关闭。
- **持久远端会话**：新增 `ssh_workspace_shell`，`cd`、导出的变量与后台任务跨调用保留。
- **本机 ↔ 远端传输**：新增 `ssh_workspace_transfer`，经 SFTP 双向拷贝，分块流式、不经对话内容；上传先写暂存名再 rename 发布。
- **`ssh_workspace_exec` 支持后台任务**：`run_in_background` 返回 job id，可用 `job_output` / `job_kill` 收集与终止。

### 变更

- **推送式变更监视**：远端有 `inotifywait` 时改用事件推送，变更即时上报；否则回落到自适应退避的轮询。
- **能力探测**：挂载时一次性探测 `rg` / `git` / `inotifywait`，缺失项提前给出提示。
- **每主机传输选项**：新增 `agentForward`（私钥不落到远端）与 `compress`，`~/.ssh/config` 中的对应项同样被识别。

### 修复

- 端口转发的状态查询链路此前仍在运行但入口被注释，导致「功能已屏蔽」的判断与实际不符。

## [0.2.1] - 2026-10-16

### 修复

- **`exec` 断连被误判为正常完成**：通道关闭时既无退出码也无信号，不再当成命令成功。
- **rename 回退误删目标**：远端不支持原子改名时，删除目标前先确认其存在，避免失败时误删无关文件。
- **`listDir` 串行 N+1 往返**：目录列举从 1+N 次降为 1 次。
- **主机存储的跨进程写入**：加入兄弟锁文件，读改写整体进入临界区。
- **`StreamTail` 重复拼接**：缓存拼接结果。

## [0.2.0] - 2026-10-14

### 新功能

- 新增 `POST /api/dsh-ssh-workspace/hosts/disconnect`：关闭指定别名的连接；仍有在途操作时返回提示而不是强行断开。主机卡片内联展示「已连接」状态。

### 变更

- HTTP 路由增至 10 条。

## [0.1.24] - 2026-10-06

### 变更

- 包名由 `@dsh-community/dsh-ssh-workspace` 改为 `@shiqyka/dsh-ssh-workspace`，以便发布到 npm。

### 安全

- 存储中的密码与私钥口令改为加密保存；`dsh-ssh.json` 不再出现明文。
- 启动时自动把老版本留下的明文凭据加密回写。
- 密钥文件缺失或被更换时，连接明确报错并提示重新保存该主机，而不是静默认证失败。

## [0.1.23] - 2026-10-01

### 修复

- 会话中 `@` 远端文件引用点击后预览报「读取失败：Maximum call stack size exceeded」：远端根下的裸路径会在路由与插件之间无限互相委派。

## [0.1.22] - 2026-10-01

### 安全

- 主机密钥 TOFU：首次连接记录指纹，之后不符即拒绝连接；新增「忘记主机密钥」入口。
- HTTP 路由增加 Host 头校验（仅接受回环地址）与 POST `Content-Type` 校验。
- 凭据存储文件与目录收紧权限，写路径接入符号链接围栏校验。

### 修复

- `exec` 输出跨块 UTF-8 解码安全，按字节截断不再切坏字符。
- `exec` 连接断开且无输出时自动重连重试一次。

### 性能

- SFTP 元数据短 TTL 缓存（仅读路径）。
- 远端变更监视自适应退避。
- `streamText` 按需启用第二条 SFTP 通道，大文件流式读取不占用共用通道。

### 工程

- 新增冒烟测试套件与运行器、GitHub Actions CI、锁文件。
- 引擎连接参数可配（空闲超时 / 连接超时 / keepalive / 回收扫描间隔）。

## [0.1.21] - 2026-10-01

### 变更

- 端口转发功能整体屏蔽，相关文档同步移除，本阶段不发布该功能。

## [0.1.20] - 2026-10-01

### 新增

- `@` 文件引用支持远端工作区：输入 `@` 即可搜索并插入远端文件路径。
- 文件进任务：侧边栏文件树支持拖拽到对话框，或右键「添加到任务」，以 `@` 引用形式插入。

## [0.1.19] - 2026-10-01

### 修复

- 0.1.18 引入的工作区向上探测崩溃（报 `not a remote workspace path: "ssh://<别名>"`）。

## [0.1.18] - 2026-10-01

### 新增

- 终端命令远程化：会话工作目录为 `ssh://` 时，命令以 POSIX shell 语义在远端执行。
- 远端文件搜索（ripgrep）与 git 变更追踪在远端执行。
- 远端变更监视（轮询式）。
- 大文件流式读取。
- 端口转发（本地监听 → 远端目标；0.1.21 起屏蔽）。

## [0.1.17] - 2026-10-01

### 新增

- 远程路径以 `@` 形式显示：`ssh://<别名>@/<路径>`（仅显示层，功能拼写不变）。

### 变更

- 发布文件脱敏：示例主机名与用户名替换为占位符；移除已废弃的第三方插件引用。

## [0.1.16] - 2026-10-01

### 修复

- 界面文案参数（如 `{ms}`）不再原样输出。
- 对话页工作区按钮标记匹配修复。
- 连接测试结果 toast 调整为顶部居中显示。

### 变更

- 远程工作区标记图标放大并按图标边界裁剪。
- 界面细节打磨：控件悬停 / 按下与焦点态、菜单与对话框入场动画（尊重 `prefers-reduced-motion`）、空 / 加载态、数字等宽排版。
