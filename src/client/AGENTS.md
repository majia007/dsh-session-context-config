# AGENTS.md — Client 半边（配置面板与两个 chip）

本模块文档覆盖：`src/client/**`（`apply.ts` 槽位装配、`panel/` 配置面板、`menu/` 浮层与席位、`chips/` 两个切换入口、`state/` 数据层、`contract/` 跨域类型）。

跨模块约定、构建/热重载见根 [`AGENTS.md`](../AGENTS.md)；Host 半边见 [`../host/AGENTS.md`](../host/AGENTS.md)；设计 token、控件几何与槽位源码地图见 [`docs/dsh-web-ui.md`](../../docs/dsh-web-ui.md)（根 `_docs/dsh-web-ui.md` 的同步副本）。本文只记 Client 侧读代码读不出的设计与坑。

## 组件锚点

| 文件 | 职责 |
|---|---|
| `src/client/index.ts` | 浏览器入口：只导出 `inject`/`apply` |
| `src/client/apply.ts` | 唯一跨域装配点：四个槽位注册；hero/session 槽位以 inject face 提供 `sessionId`（组件不收 ctx） |
| `src/client/contract/` | 域间共享类型（只有 type） |
| `src/client/state/` | 数据层（store/订阅 hooks）与档位解析（与 Host 同规则） |
| `src/client/menu/` | 浮层与席位原语（Popover/Seat/MenuRow/图标/复选行）+ `menu.module.css`；分段选择用宿主 ui-primitives 的 `SegmentedControl`（类型面在 `src/ambient.d.ts`） |
| `src/client/panel/` | 配置面板：`ConfigPanel.ts`（页面骨架、档位增删与左右移动/预设下拉/保存读取、工具组卡片 `ToolGroupCard`）、`ProfileTabs.ts`（档位页签，配置页页签几何）、`cards.ts`（`ConfigCard` 公共卡头（可折叠）+ `CardToggle` 折叠箭头 + `PolicyRow` 卡级开关区 + 按消息分卡 + 默认行为卡）、`group-cards.ts`（工具行；宿主保留名的行渲染成禁用的分段选择 + 原因）、`options.ts`（`CONTEXT_SWITCHES`/`CHANNEL_CARDS`/`SECTION_OPTIONS` 元数据）、`draft.ts`（草稿派生）、`prefs.ts`（显示偏好：卡片/工具组折叠态、自动注入条目光开关，只存 localStorage）、`sticky.ts`（档位栏吸顶检测）、`PreviewDialog.ts`、`ToolDescription.ts`（原文/中文切换、中文描述直显）、`translations.ts`（内置中文表、截断前缀命中、中文描述判定）、`tool-language.ts`、`panel.module.css` |
| `src/client/chips/` | 新会话 chip（`conversation.hero.options`）+ 会话头部 chip（`conversation.session.header.actions`，紧跟「模式」标签）+ 共用 picker |
| `docs/dsh-web-ui.md` | 设计 token、控件几何、槽位接入与验证配方——改 UI 前先读 |

## 设计要点

- **装载自检常驻页顶**：`snapshot.diagnostics` 里「注册 / 装配失败」类（消息含 `unsupported JSON schema` / `UNSUPPORTED_SCHEMA` / 同作用域撞名，或来源以 `defer` / `register` 开头、等于 `ask shadow` / `reapply` / `restrict` / `exclusive prompt`）由 `state/diagnostics.ts` 的 `fatalDiagnostics` 挑出，固定渲染成滚动区第一张卡「装载自检」——**不要**把它和「工具目录为空」时的 `catalogDiagnostic` 合并：后者只在目录空时有用，而注册失败常常发生在工具目录完全正常的时候（实测：改写定义被宿主拒绝，面板毫无提示，功能静默坏掉）。判据是纯函数，单测直读（`tests/diagnostics.test.mjs`）。**「未登记的配套段」是另一张卡**（`snapshot.unboundSections`，`data-kind="unbound-sections"`），不并进 `fatalDiagnostics`：那边是「宿主拒绝了注册」，这边是「本插件自己的成员表缺一条」，提示文案与处置都不同（前者修复代码、后者确认后改成员表或豁免表）。**检测器失效要单独说**：快照 `sectionSources.patched === false`（拦截没装上）时再出一张「配套段检测未生效」卡——有这张卡时，「未登记的配套段」不出现才可以读成「没有漏项」；旧 Host 快照缺该字段时不提示。
- **面板按「最终请求里的消息」分卡**：`DSH 默认行为`、系统提示词、运行时上下文快照、工作区指令、时间采样、其他注入消息（自动发现）。后五张是消息卡，角色由卡片右上角的 `role: developer` / `role: user` 标签表达，标题不带「system 消息 / user 消息」前缀；`DSH 默认行为` 不是消息，走同一个 `ConfigCard` 卡头（标题 + 说明 + 分割线）但不传 `role`、不渲染徽标。行的 `title` 统一放实际注入正文（模板变量已按本次装配渲染；关闭的段给出关闭前文本）。
- **卡片头统一走 `ConfigCard`（本目录公共组件）**：`cards.ts` 导出的 `ConfigCard` 承载「折叠箭头 + 标题行 + 可选 `role` 徽标 + 说明 + 0.5px 分割线 + 正文容器」，类名仍是 `cp-card` / `cp-msgCard` / `cp-msgHead` / `cp-msgBody`（smoke 依此选择）。**卡头不放开关**（`headExtra` 已删除）：整块卡头是折叠热区、也塞不下「开启后会发生什么」，卡级开关一律用 `PolicyRow`（`styles.cardPolicy`）放正文首行，见下条「轨道开关只表达策略」。新写卡片复用它，**不要**自己拼 `card + cardTitle + hint`；现存「装载自检」「未登记的配套段」「配套段检测未生效」「工具目录为空」四张错误/占位卡是同一种观感的诊断卡，仍是简化写法（要迁就四张一起迁），下次动它们时迁移。
- **卡片全部可折叠，且折叠是纯显示状态**：点卡头（箭头按钮或整块头的任意位置）收起/展开，箭头 `▸` 展开后转 90°；折叠时只留卡头、**不画分割线**（`.msgCard[data-open='0'] .msgHead`），头下内距补成 12px 对称。三条硬约束：① **`ConfigCard` 的卡头里不放可交互控件**（卡级开关在正文首行，见下条「轨道开关只表达策略」）；工具组卡是另一种卡——它的卡头是「组名 + 计数 + 组状态」复合行、折叠后仍要能切状态，所以组状态分段与问号提示包在 `.groupHeadActions` 里用 `stopPropagation` 与热区隔离（交互元素不嵌套，点状态不会顺带折叠）。② 正文用 `hidden` 收起而**不卸载**——卡里有输入框（人设覆盖文本、手动添加 kind），卸载会丢半截输入。③ 折叠态与「显示自动注入的条目」开关存 `prefs.ts`（localStorage `dsh-session-context-config:panel-prefs`，按卡片标题 / 固定键记），**不进档位**：它们是显示偏好，跨设备/清缓存后回到默认（全部展开、自动条目显示）。切档位时卡片保持挂载，折叠态因此跟着走；换页面重开面板由本地偏好恢复。**工具组卡也折叠**（`ConfigPanel.ts` 的 `ToolGroupCard`）：复用 `cards.ts` 导出的 `CardToggle` 与同一套 `[data-open]` 样式，折叠键 `group:<id>`，正文容器 `.groupBody` 同样用 `hidden`（**必须配 `[hidden]` 规则关掉 display，见坑库同名条目**）。写下一条卡级交互前先复用它，别再拼一套箭头 / aria。
- **轨道开关只表达「策略」**：「DSH 默认行为」卡的八个开关语义是「开启 = 本插件介入、关闭 = 宿主原样」，与其它卡「勾选 = 注入」相反，所以用 `role="switch"` + `aria-checked` 的轨道开关把两类语义分开；其余卡仍是「checkbox + 内容说明」的复选行。**例外只有两处，都读作「开启 = 介入/显示」，不是某一行的内容开关**：① 「系统提示词」正文首行的「显示自动注入的条目」是显示偏好（只把只读配套段行从列表里收起，注入照旧由绑定工具终态决定），用轨道开关表达「显示/隐藏」，但**不写档位**、不改任何注入语义；② 「其他注入消息（自动发现）」正文首行的「新发现的类型默认拦截」写 `profile.autoBlockNewChannels`，开启后 Host 对没见过的 `source.kind` 记一条拦截——它是整张卡的策略，不是某个 kind 的开关，所以同样不复用复选行；两处是**同一份版式**（`PolicyRow` / `styles.cardPolicy`：正文首行 + 下方 `0.5px` 分割线、**线上下留白相等**），规则见 `docs/dsh-web-ui.md` §8「卡级开关放正文首行」；卡头不放开关，别再往卡头加（漏了会被判返工）。其中 `ask_user_question` 那一行是「调整 ask_user_question 超时时间」开关 + 秒数输入 + **超时后**分段选择的组合（标题里嵌实际工具名，等宽字体；开关 = 本插件是否接管等待：开启后秒数框可编辑，留空 = -1 不设期限；填 N = N 秒后按「超时后」落地；关闭 = 不介入，秒数框与分段都不可用），开关右侧写**实际生效的等待效果**（不会超时、断线可恢复 / N 秒后返回 pending / N 秒后采用推荐项 / 不介入，宿主原样）——**「不介入」时禁止写死宿主会不会超时**：那由宿主版本与 `tool-ask-user` 那行的 loader 配置决定（legacy 阻塞 / timed 按行配置超时），要写结论就必须先读实际配置；校验通过时不显示任何状态行，只有失效才出提示（`askUser.reason === 'schema'` 禁用控件并告警，无 live 会话 / 该档位延迟 / 定义缺字段给一句中性提示、不禁用，档位是配置面，能否生效要到会话创建时才定）。**「超时后」分段只在「接管 + 填了秒数」时出现**（留空 = 永不超时，没有超时后可言；`data-ask-mode` 挂当前值，smoke 依此断言），两个取值是 `pending`（等待用户，缺省）与 `auto`（采用推荐项）；它只改 `profile.askUserTimeoutMode`，不重复表达秒数。文案写**用户能看到的结果**（问题留在界面仍可回答 / 问题随即消失、之后不能再回答），不写实现。八项的档位字段与 Host 语义见 Host 文档「默认行为改写」（第六项是 `autoContinueOnMaxTokens` 输出截断自动续轮，第七项是 `repairToolArgumentQuotes` 工具参数引号错位修复，第八项是 `inheritSubagents` 子代理继承当前档位，均为普通 `SwitchRow`，无秒数框）。**行的状态短文案一律紧跟标题**（`.segmentMeta` / `.askMeta`，都靠 `.segmentTitle` 的 `flex-wrap` 折行；**不要**用 `margin-left:auto` 推到行尾——隔半个屏第一眼看不见），文字样式是 12px caption 色。**标题行三块文字按「同一行高 + 盒子中心」对齐**：三块字号不同，行高要统一到标题那一档（数值只在 `panel.module.css`），`align-items: center` 时字框中心才真正重合（实测差不到 1px）。**不要为了「对齐基线」改成 `align-items: baseline`**：`.tags` 是 `align-items: center` 的 flex 容器、不参与外边基线对齐，它的基线按边框盒底边合成，胶囊标签会整体下沉（实测踩过，看起来像整行文字偏低）；同理别把行高单独调小——字号不同、行高不同时居中只对齐盒子中心，字框仍会错开。
- **体量标签统一按估算 token**：段、上下文、人设沿用文本、附加规则、注入消息与工具一律写 `约 267 token`，数字来自 `src/tokens.ts` 的分档估算器（Host 的工具目录与 Client 标签共用同一份）；面板只拿得到截断正文时按全文长度比例放大（`cards.ts` 的 `tokensOf`）。**关闭的项也照常显示估算 token，不写「已关闭」**：开关状态由复选框表达，meta 只报成本，用户才能判断重新开启的代价；只有完全拿不到正文（条件段/条件上下文当前未出现）时才写「当前未出现」，自定义文本没有正文时写「空文本不发送」。**字符数与 `≈` 前缀都不再上文案**：口径要唯一，两套单位并排会被读成可换算。新增计数文案照这条走。工具行有两个口径，都来自目录：`tokens` 是**总占用**（开启时的完整定义），延迟生效时同一枚标签写成 `约 382 → 134 token`（右侧是 `deferTokens`，Host 用运行时同一条 `placehold` 构造算的占位成本，完整说明在 tooltip）。**Host 判定占位不省 token 的工具（`deferWorthwhile === false`）不画箭头**：这类工具实际按完整定义注入，标签只写 `约 N token`、tooltip 说明「占位约 M token，不比完整定义省」（`deferTokensOf` 对它直接返回总占用，组卡片的求和才不会把省不下来的量算成省了）。**两个数必须并在一枚标签里，不再追加第二枚**：名字列宽按「名字 + 状态 + 一枚标签」定的（上限 280px），拆成两枚会把长工具名压成省略号，放到来源行又让每行多一层标签、整体显拥挤（前两版都踩过）。旧 Host 快照缺 `deferTokens` 时按总占用的 35% 估（`resolve.ts` 的 `deferTokensOf`）。**宿主保留名（PTC 程序入口）的工具行是只读的**：`catalog[].readonly` 为 true 时分段选择 `disabled`、值恒为 `on`，行下多一行 11px caption「PTC 程序入口，由预设决定，不可在此关闭」（`.controlReadonly` / `.readonlyNote`，右对齐贴分段选择那一列）——只禁用不说明，用户只会以为界面坏了。**降级拦截同样只读**：快照 `toolState.degraded`（例如装了 `tool-exec-host`）时，Host 给拦不住的工具下发 `readonly: true` 与 `readonlyReason`，行下显示该原因；面板页顶另出 `data-kind="tool-state-degraded"` 的「工具状态拦截已降级」卡，显示 `toolState.reason` 并列出 `toolState.blocked` 工具名。`effective()` 对 `tool.readonly === true` 与保留名一样返回开启，统计口径才与 Host 计划（把 blocked 从 off/defer 剔除）一致。`resolve.ts` 的 `effective()` 对这类名字直接返回开启（名单来自 `src/tool-names.ts`，Host/Client **共用一份**、不要再各写；判定与 Host `tools.ts` 的 `effectiveState` 早退、`planFor` 跳过同一套，**双端双份、改一侧必改另一侧**；Host 那份早退还决定配套段判定，只改 Client 会出现「面板说开启、PTC 引导段却被撤回」），否则面板会把它显示成「关闭」而它实际一直可见。
- **段列表按装配实际顺序扁平排列**：不分「人设/宿主固定/工具引导」小区域；人设两个槽位按各自 order 插在列表里（prefix 紧随 identity，suffix 在 app:web-surface 之后）；附加规则 order 固定 20000+，用「额外注入」小标题与分割线分隔并排在最后。**已知段一律常显，不按「当前是否出现」隐藏**（与上下文卡同口径）：条件段在条件未触发、或提供它的插件没装载时也占一行，meta 标「当前未出现」，用户才能知道有开关并提前配置——隐藏的代价是「看起来根本没有这个配置」（实测团队协作段在团队模式关闭时整行消失）；段清单本身是所有 live 装配共享的。**配套段（`tool:*`、`mcp:<server>` / `mcp:<server>:tools`、`team:policy`、`mcp-resource-servers`、`browser-use:stagehand-native`、`computer-use:dsh-cua`、`computer-use:cua-driver-native`、`tools:ptc-only` / `tools:sdk`）也列，但是只读行**：开关 `disabled`、勾选态表达「当前会不会被注入」，行下带一个默认收起的 `<details>`「因 tool 注入 · 会注入/不注入」，逐项列出绑定工具与各自终态（`stateTag`，取草稿 `effective()` 现算，改工具设置即时反映）。绑定关系 Host 与 Client 共用 `tool-guides.ts` 的 `COMPANION_SECTION_MEMBERS`（成员可写 `前缀*`，客户端用 `expandCompanionMembers` 按工具目录展开——不展开会把模式名 `stagehand_*` 当成一个不在目录的工具、整行误报成不注入）；`tool:` 取名字、`mcp:<server>` 从工具目录按 server 反查、**裸 server 名段**（`linear` / `notion` / `tencent-docs`）按快照的 `mcpServers`（宿主 `mcpManager` 名单）识别——与 Host 同一判据，别改成只看工具目录（按需加载时工具可能还没进目录）。**不要把它们做成可写**：写 `profile.sections` 会被 Host 归一化剪掉，且真判定在 `hiddenCompanionSection`，两处会打架。只读行的勾选态与 tooltip 也只看成员终态、**不读 `profile.sections`**（Host 对配套段同样忽略该表，含旧状态残留的裸 server 名键）。**这些只读行可以用正文首行的「显示自动注入的条目」开关整体收起**（存本地显示偏好，默认显示）：收起只是把行从列表里藏起来，注入与否仍由绑定工具终态决定，不要把它做成 `profile.sections` 开关。`plan:policy` / `plan:status` 在配套段之列（绑 `exit_plan_mode`，是事先声明不是约束本身，限制在宿主侧执行）；本档位隐藏 `exit_plan_mode` 时，这两行的说明末尾追加一句「只能用 /plan off 退出」的风险提示（`.segmentWarn`，配套行同样适用）。**交付物段随 `present` 换正文**：`present` 终态为关闭时，`ui:deliverable-file-references` 的正文由 Host 换成只讲链接格式的版本，面板悬停看到的就是替换后的文本（干跑装配同一条路径），行本身仍是可配置段。该行下另有一枚缩进子开关「Windows 路径说明」（`.segmentChild`，写档位字段 `windowsPathNote`，缺省开启）：控制 Host 是否在该段末尾追加 Windows 路径纠正句（仅 win32 生效），段开关关掉时子开关禁用。**预设独占系统提示词（`complete`）的会话要单独提示**：快照 `live[].exclusive`（`{ section, takeover }`，Host 按 preset 干跑装配后给出）里本档位有未接管的会话时，卡顶出一行 `data-kind="exclusive-blocked"` 的提示——「本档位下的会话只发送 X 这一段，下面的段开关在它里面没有对象，勾选人设覆盖会接管」；`takeover: true`（本档位已接管）时改出 `data-kind="exclusive-takeover"` 的代价提示「原本被压制的段全部恢复」。**不要因此禁用段开关**：快照里的 `exclusive` 是按会话/预设来的，同一个档位可能同时被独占与普通会话使用，把开关禁掉会把能用的情况也一起锁死——这类「看起来能用其实没用」只能靠提示如实交代（`exclusive` 缺省 = 旧 Host 或普通预设，不提示）。
- **上下文名单动态发现**：`CONTEXT_SWITCHES` 只提供已知项的中文名/说明/顺序；装配里出现的未知 name 按原始 name 自动补行并立即可开关。`CHANNEL_CARDS`、`SECTION_OPTIONS` 同理只是**已知项**元数据，真名单来自快照。
- **消息 kind 可关**：`profile.channels` 是「kind → 决策」表，每行写**显式状态**（勾选 = `'on'`、取消 = `'off'`），Host 的 pre-step 过滤器按同一键剔除 `'off'`。**不要改回「勾选时删键」**：删键等于「这个 kind 还没决策过」，开着「新发现的类型默认拦截」时下一轮请求会把它重新决策成拦截，用户刚打开的 kind 又被挡回去（Host 侧语义见 Host 文档「注入通道拦截与新类型决策」）。已记录但当前没观察到的 kind（手动添加的、新类型自动决策的）也要占一行并标 `已拦截`/`已放行`：它是这个 kind 唯一的配置面，藏起来用户既看不到也改不回去。列表底部可手动输入任意 kind 提前关闭（写 `'off'`），已知通道 id/来源拒绝重复添加。运行期消息可能承载状态同步，**UI 必须保留风险提示**；面板只取当前选中档位那一组（Host 侧分桶见 Host 文档）。
- **chip 报的是「真实生效」，不是「可能要用的档位」**：档位名取 `snapshot.sessions[sessionId]`（含显式的 `none` = 不处理）；只有 live、非空白、又没有 applied 的会话才判「未套用」（`live.applied === false`），此时显示「不处理」——最后的兜底才是 `lastUsedId`（它只是拿不到工作区时的默认值；新会话的默认档位按工作区记在快照的 `lastUsedByWorkspace` 里，blank 会话的 `recorded` 才是它的实际档位）。弹层的「开启/延迟/关闭」与逐行三态标签只在 `status.applied !== false` 时展示；未套用时写一行「未套用档位 · 工具按模式原样注入」、每行标「原样」，不能拿 `lastUsedId` 的档位名冒充该会话（旧 Host 快照缺 `applied` 时按「已套用」保持旧行为）。fork 会话正常会由 Host 侧认亲继承到来源档位、显示成那个档位；显式「不处理」只出现在认不出来源时。**档位名与勾选以 `/api/session` 的实时 `profileId` 为准**，快照只作回落：快照是整页共享的，可能是本会话创建之前取的（新 fork 在旧快照的 `sessions` / `live` 里都没有），只靠快照会把 `lastUsedId` 的档位名挂到本会话上（实测 fork 后显示「Chat」，实际生效的是「完整」）。`usePicker` 发现快照不含本会话时会补拉一次 `/api/state`（每个会话一次，不轮询）。
- **会话头部 chip 的只读态与实时名称**：`/api/session` 响应带 `subagent` / `inherited` / `profileName` / `archived` / `capturedAt` / `unavailable`。`archived` 是子代理结束后的只读历史快照（Host 在子代理 `turn/end` 采集，存 `$DSH_HOME/session-context-config-history.json`，只含展示字段）：按钮显示「历史 · …」、弹层写记录时间与「历史快照 · 只读」、隐藏切档入口；历史档位名用存档 `profileName`，不能用当前配置里的同名/已改名档位覆盖。live 子代理显示「继承 / 指派 · 名称」（缺 `inherited` 字段保守按「指派」），同样只读。`unavailable` 显示「无历史快照」，请求失败显示「读取失败」（重试需重新打开）；`canSwitch` 在重读中 / 历史 / 子代理 / 无快照时为 false。实时档位名优先 Host 现算的 `status.profileName`，快照只在缺字段时回落。
- **新建档位两种入口**：「+ 新建档位」直接点击建全启用档位；悬停出下拉，从快照 `defaults`（当前插件版本内置预设）复制成 `custom-*`。两者都只改面板草稿，保存前不写状态文件、也不切换当前会话的档位。旧快照缺 `profile.baseline` 时用顶层 `baseline` 兜底（`draft.ts`），**不能用模板默认值**——否则升级后首次打开会把用户已关闭的附加规则显示成开启。
- **档位顺序就地调整**：「左移 / 右移」两枚文本按钮排在「+ 新建档位」与「删除当前」之间，作用对象是**当前激活的页签**（不是悬停的那一枚）：交换草稿 `profiles` 数组的相邻两项，选中项按 id 跟着被移动的那一项走，首/末位各自禁用对应方向。顺序的来源就是 `state.profiles` 的数组顺序（Host 归一化按原顺序 `map`，chip 弹层也按它列），所以它和名称/描述一样**只改草稿**：点「保存」才落盘、「重新读取」即丢弃——不要改成点击即时写回或自动保存。
- **档位页签与吸顶行（`.cp-profileBar`）**：配置页很长，切档位不该先滚回顶部，所以档位 tab 那一行钉在滚动区顶上。sticky 的活动范围限于自己的包含块，所以 tab 必须与下面的「名称/描述」卡分开成独立元素，不能和它们挤在同一张卡里。这一行**不套卡片**：`padding: 0`，左右与页面边距对齐（页边由 `.scroll` 的 22px 给），行高就是页签轨道的高度（34px）；吸顶时只收起「+ 新建档位 / 左移 / 右移 / 删除当前」——**钉住的那一行里只留 tab**。
  - **页签自绘（`ProfileTabs.ts`），不用宿主 `SegmentedControl`**：几何抄 `dsh-skill-mcp-command-manager` 的页签行（与宿主 `SegmentedTabs` 的 `sm` 档同口径，数值见 `docs/dsh-web-ui.md` §8 的「页面页签行」与 `panel.module.css`）。三个配置页（SCC / SMC / workspace-mods）的页签必须同一套观感；分段选择（`SegmentedControl`）只留给组 / server / 工具行。页签多时轨道自己横向滚动（`min-width: 0` + `overflow-x: auto`）。
  - **「名称/描述」卡不随吸顶收起**（否决过）：栏是滚动区第一条内容，`scrollTop` 一过 0 就钉住；此刻把 180px 高的那张卡 `display:none`，下面整片卡片会当场往上蹿（滚动锚定补偿也盖不住整块消失）。它照常从栏底下滚走；同理行高在两种状态不变（不做「吸顶变细」）——行高一变，吸顶瞬间同样带位移。
  - **遮挡挂在页签轨道上，行不铺底色**：行本身透明，`.profileTabs` 给一圈页面底色柔光 `box-shadow: 0 0 10px 10px var(--dsw-alias-bg-base)`——轨道自带底色，柔光只在轨道外侧可见，正文从页签后面滑过去时在轨道周围淡出，读起来是「页签浮在正文上 + 与正文分开」；给整行铺底色会变成一条不透明白带、把正文整块切断。别用 `::before` 做遮罩（会盖掉卡片 0.5px 的上边框），也别指望 `box-shadow` 盖住元素自身（外阴影只画在边框盒之外）——见坑库那两条。
  - 吸顶判定在 `sticky.ts`：几何量判断 + resize 重算，命中才置 `data-stuck="1"`；`scrollTop > 0` 的守卫顺带让无布局环境（happy-dom 全零矩形）恒判未吸顶，冒烟因此不需要额外桩。
  - 吸顶后预设下拉要一起收（锚点已被隐藏）：见 `ConfigPanel.ts` 里 `stuck` 那个 effect。
- **面板草稿与「重新读取」**：草稿干净时跟随快照重建；有未保存改动时冻结（chip 切档位、外部快照更新都不得覆盖）。「重新读取」是显式丢弃入口：重新拉快照后按最新响应重建草稿并置干净；读取失败时草稿留在组件里，重试成功后按同一路径重建。
- **快照复用与「打开即重读」**：同一页面快照由 client store 复用。面板每次挂载都是一次新挂载（`main` 是 keyed 槽位，一次只挂选中的那个 entry），所以 mount 上的 `loadSnapshot()` 就是「打开面板即重读」——工具目录/段/上下文/注入消息都由宿主动态生成，不重读就会出现「工具表里明明有、面板里没有」（实测：MCP server 连上、工具已注册，面板仍只列旧 server）。`useSnapshot` 只在 store 为空时拉一次，chip 不触发重读，所以这条重读只挂在面板上。`loadSnapshot` 是单飞的：已有在途请求直接复用（在途请求本身就是最新的，再发一份只会让旧响应的到达顺序决定 store 里留下哪一份）。刷新失败时保留旧快照、只在脚注提示，不把还能用的面板换成错误卡（`store.error` 只给「从来没读到过数据」）。拉取时机不是每请求/定时，见 Host 文档「注入内容自动发现」；没有版本/插件键缓存，版本/插件变化等下次拉取自然生效。
- **工具说明显示侧**：默认显示中文。已知工具走 `translations.ts` 的内置字典（key = 原始描述文本）；未知工具在面板挂载时按需翻译（串行队列、**不设超时**，长描述可能要几分钟；不做批量、也不并发，避免几十行同时打模型），走 `POST …/api/translate`（Host 侧链路见 Host 文档）。**失败要把 Host 回来的原因整行写出来**（`ToolDescription.ts` 的 `翻译失败：<原因>`，`.trErr` 自己占一行）——只显示「翻译失败」或只挂 tooltip，分不清是没配默认模型、文本超长、模型报错还是输出被截断。每个工具的显示语言按工具名记在 `localStorage` 的 `dsh-session-context-config:tool-lang`（默认 `zh`，切回原文会记住）。模型侧 schema 完全不动。内置表里长度正好 240 字符的历史条目只覆盖描述前缀：命中后先显示这段译文、后台静默补翻全文（不亮「翻译中」、失败保留前缀译文），补翻结果按全文缓存。**描述本身以中日韩文字为主时（`isCjkText`：非空白字符达到一半）直接显示、不送翻译、不渲染「文A」**——第三方工具可以直接用中文写描述，`isCjk` 的码点区间与 `src/tokens.ts` 的估算口径共用一份。
- **控件几何与 token 一律照 `docs/dsh-web-ui.md`**（触发器 / 菜单行 / 开关轨道 / 页签的数值在 §2 与 §8，数值只写进 `*.module.css`）：本插件要守的是两条硬规则——**所有行内开关放行首（左）**，与「点行展开详情」拆成两个按钮（交互元素不嵌套）；全圆轨道必须同规则配 `corner-shape: round`（宿主给 `*` 套了 superellipse，漏了不报错、只会被切方）。配置页版式（页头、页签、卡片、选中项、折叠说明卡）按 §8，与 `dsh-skill-mcp-command-manager`、`dsh-workspace-mods` 共用，改一处要同步另两处。CSS Modules 类名编译后带 `cp-` 前缀（确定性，`scripts/smoke.mjs` 的类选择器与真机一致）。

## client bundle 契约（本地副本）

- **模块表三层**：① 平台种子表 `PLATFORM_MODULES`（宿主固定的一组包，清单见 checkout 的 `platform.ts`，所有 bundle 共享，`require` 第一跳命中，与 `dsh.client` 声明无关）→ ② graph 行（声明 `dsh.client` + `exports["./client"]` 的包，`<pkg>` 与 `<pkg>/client` 同键；要稳定 require 另一个包就列进 `dsh.client.external`，Host 据此拓扑排序让依赖 factory 先到，自指与环报错，未到达抛 `missed the module table`）→ ③ 包内 `require.async` 局部 chunk。
- **`dsh.client` 四字段**：`platform` 只认 `'web'`；`inject` = 包名边（informational），只驱动所列包 factory 的到达/预取顺序，不做 cordis 组合、不提供服务注入；服务注入看 client 入口自己导出的 `inject`（服务名）；`external` 只管模块表请求、不做 cordis 组合；`immediately` 启动期预取（本项目用了 `immediately: true`）。
- **`ui-primitives` 是平台种子词**：`PLATFORM_MODULES` 含 `@deepseek-ai/dsh-client-ui-primitives`，所以 `require` 它直接命中（`Menu`/`MenuSurface`/`Checkbox`/`SegmentedControl`/`Input`/`Toast`/图标都在导出面）。真正 require 不到的是表外 specifier：宿主包自己的依赖（如 `clsx`）与包内子路径——require 这些才会报 `missed the module table`。本项目组件保持自绘（设计选择，不是拿不到）：几何已对齐并有 smoke/截图验证，不为对齐重写；新写组件可直接 import primitives。

## 关键技术边界与坑

> ⚠️ **session 作用域槽位的 `inject` 必须收位置参数，不能去读 `ctx.sessions`**
> 症状：已开始会话的头部 chip（本会话档位切换入口）整块消失，只剩新会话行还能选档位。
> 根因：宿主渲染器把会话 id 作为 `inject` 的第一个实参传入（`packages/client/ui-renderer/src/client/scoped-slots.tsx` 的 `runInject` 传 `binding.key`）；若忽略参数去读 `ctx.sessions.current()`，`sessions` 不在插件 `inject = ['slots']` 名单里，Cordis 注入检查抛错后被 try/catch 吞成 `null`，`SessionChip` 直接 `return null`。新会话行有 `fallbackBlank`（从快照里挑空白会话）兜底，所以症状只出现在已开始的会话。
> 正解：`inject: (sessionId) => ({ sessionId: sessionIdFrom(sessionId) })`（hero 与 header 两个 session 作用域槽位同一写法）。冒烟测试的假 ctx 不带 `sessions` 服务，且 `register` 按槽位作用域传会话 id——假 ctx 自带 `sessions` 会掩盖真实契约。验证：打开已存在会话，`[data-slot="conversation.session.header.actions"]` 内应出现 `button.cp-seat`；切换档位后 `GET /api/session?id=…` 的 tools 数随档位变化。

> ⚠️ **吸顶判定的钉住位置是「内容盒顶边」，不是滚动区外框顶边**
> 症状：档位栏肉眼已经钉住，面板却始终不加 `data-stuck`——「+ 新建档位 / 删除当前」不收起，吸顶像没生效。
> 根因：滚动区的 `padding-top`（`.cp-scroll` 是 16px）把 sticky 的落点推到内容盒顶边；拿 `getBoundingClientRect().top` 直接和滚动区外框顶边比，差值恒等于这条内距，判据永远不成立（实测：`scrollTop=400` 时栏矩形顶边仍停在外框下方 16px 处不动）。
> 正解：钉住位置按 `外框顶边 + borderTopWidth + paddingTop` 算，再和栏的矩形顶边比，留 1px 容差吸收分数缩放（`panel/sticky.ts` 的 `isPinned`）。验证：`scrollTop=40` 时栏矩形顶边 = 滚动区顶边 + 16 且带 `data-stuck="1"`；`scrollTop=0` 时无该属性。

> ⚠️ **sticky 条的遮罩别用绝对定位伪元素，也别指望 box-shadow 盖住元素自身**
> 症状：① 用 `::before { position: absolute; bottom: 100%; background: 页面底色 }` 遮罩时，卡片 0.5px 的上边框像没画；② 改用 `box-shadow: 0 -20px 0 20px` 后，滚动内容从这一行里面透出来（行内没有被盖住）。
> 根因：① 伪元素是该卡片的后代、画在它的边框之上，`bottom: 100%` 的落点与 0.5px 边框在栅格化时贴到一起，边框被底色盖掉（`bottom: 100%` 的包含块是内边距盒，肉眼容易以为它停在边框内侧）；② 外阴影按规范只绘制在边框盒之外——边框盒以内的部分被裁掉，所以再大的 spread 也盖不住元素自身。
> 正解：把柔光挂在**自带底色**的那块材质上（页签轨道）——`box-shadow: 0 0 10px 10px <页面底色>` 只在轨道外侧可见，正文滑过时在轨道周围淡出；确实需要整条遮挡时才给行铺 `background`。两者都别用伪元素，也别指望 box-shadow 盖住元素自身。验证：元素级截图取像素——用伪元素时上边框那行是纯白（应有 `border-l4` 灰）；轨道外侧的正文像素应被柔光稀释，而不是被整块不透明覆盖。

> ⚠️ **消息卡在 flex column 里必须 `flex:none`**
> 症状：配置页消息卡只剩几条横线，内容全无；档位卡和工具卡正常。
> 根因：`.cp-scroll` 是 flex column；`.cp-msgCard` 的 `overflow:hidden` 会把 flex item 的自动最小高度变成 0，内容超过面板高度时卡片被压扁到只剩边框。
> 正解：`.msgCard { flex: none }`（见 `panel.module.css`）。验证：headless Chrome 加载宿主主题 CSS + 插件编译 CSS，量 `.cp-msgCard` 高度；缺 `flex:none` 时只剩 46/46/16/16，正常时 528/528/171/171。

> ⚠️ **折叠正文用 `hidden` 收起时，必须显式写 `[hidden]{display:none}`**
> 症状：点工具组卡头，箭头转回、卡头分割线也消失，组内工具行却还全摊着——卡看着收起了、内容没藏；消息卡（同一套折叠）正常。
> 根因：`hidden` 属性只靠 UA 样式表实现（`[hidden]{display:none}`），**作者样式里任何 `display` 都优先于 UA 规则**，`.groupBody{display:block}` 让 `hidden` 彻底失效。冒烟当时只断言 `.hidden === true`（属性确实被设上了），所以一路是绿的，只有真机看得见。
> 正解：`panel.module.css` 里 `.msgBody[hidden], .groupBody[hidden] { display: none }`；冒烟改为断言 `getComputedStyle(body).display === 'none'`（收起后）与 `!== 'none'`（展开后）。happy-dom 不实现 UA 的 `[hidden]` 规则、只认作者规则，这条断言正好把「必须显式关 display」钉住。验证：删掉那条规则跑 `node scripts/smoke.mjs`，两条断言报 `block` 失败。

- **宿主类名带哈希，不能当选择器**：只依赖设计 token（`--dsw-*`）与槽位锚点 `[data-slot="<slot key>"]`，控件几何按源码数值重写成自己的类——判据、反例与失效范围见 `docs/dsh-web-ui.md` 第 0 节，此处不再复述。

> ⚠️ **新会话行的插件选项位置：不要自己选父层**
> 症状：注册在 `conversation.hero.options` 的控件位置不对，`margin-right:auto` 或给父层设 `margin-left:0` 怎么调都会连累同槽其它插件。
> 根因：宿主把该槽包在 `.heroOptions`（`margin-left:auto`）里；任何插件去改这层或给整块定 order，都会改变别人的位置，而且胜负取决于样式注入顺序。
> 正解：摊平 `.heroOptions` 由 `dsh-remote-web-ui` 独占；跨界区号本插件在自己根元素上自声明（`menu.module.css` 用「槽位 + 自有类」给 hero 槽里的 seat 定默认区 30，只定本槽、不波及头部 chip），槽位 `order: 10` 只定同区内先后；不再写 `.heroOptions`/父层的样式。完整契约见本包 `docs/dsh-web-ui.md` 3.1。

- **弹层定位必须先量后放**：内容高度渲染后才知道，`useLayoutEffect` 里量完再 setState，且**同值必须 bail**（返回上一个 state），否则每轮渲染都 set 新对象 → 死循环。
- **Client 端的槽位检查工具用不了**：本版本 `cordis_inspect` 的 Client `Slots.listSubTree` 无论传什么 input 都报 `"input" must be an object`。要查槽位结构直接读宿主源码（路径表见 `docs/dsh-web-ui.md`）。

## 添加或修改 UI 的标准流程

1. 读 `docs/dsh-web-ui.md`：确认槽位、可复用 token、控件几何；要动的宿主源码路径写在该文档的「源码地图」。
2. 改 `src/client/`：样式在 `panel/panel.module.css` 与 `menu/menu.module.css`（编译后类名带 `cp-` 前缀）；两处 chip 复用 `menu/seat.ts` 的 `Seat` / `MenuRow`。
3. `pnpm build`，再 `node scripts/smoke.mjs`；「+ 新建档位」悬停下拉与预设复制也在 smoke 里断言，不通过就别急着截图。
4. `pnpm build` 后约 1s client HMR 自动重挂 entry（**不要刷新页面**，见根文档）；需要新页面时才重启桌面应用。然后截窗口图，按 DSH 自带控件对齐几何。
5. 视觉事实有变化才同步 `docs/dsh-web-ui.md`（权威源在仓库根 `_docs/dsh-web-ui.md`，先改根再同步回本地副本）；纯重命名/拆函数不用改文档。

## 本文档维护

判据、记/不记清单、维护决策表都在根 [`AGENTS.md`](../AGENTS.md) 末尾「本文档维护规则」——本文件只放 Client 模块局部知识，遵守同一套标准：只记代码读不出的（设计为什么、坑、硬约束），读到与代码矛盾的断言当场以代码为准修正；新增锚点须可 grep、唯一、稳定。
