# Client 配置面板、Chip 设计要点与坑库

本文档承接 [`src/client/AGENTS.md`](../src/client/AGENTS.md) 拆出的详细交互设计、视觉口径与 pitfall；设计 token、控件几何与槽位源码地图见 [`docs/dsh-web-ui.md`](dsh-web-ui.md)。

## 面板设计与交互要点

### 1. 诊断卡与消息分卡

- **装载自检常驻页顶**：`snapshot.diagnostics` 里「注册 / 装配失败」类（消息含 `unsupported JSON schema` / `UNSUPPORTED_SCHEMA` / 同作用域撞名，或来源以 `defer` / `register` 开头、等于 `ask shadow` / `reapply` / `restrict` / `exclusive prompt`）由 `state/diagnostics.ts` 的 `fatalDiagnostics` 挑出，固定渲染成滚动区第一张卡「装载自检」——不要和「工具目录为空」的 `catalogDiagnostic` 合并。判据回归 `tests/diagnostics.test.mjs`。
- **「未登记的配套段」与「配套段检测未生效」**：`snapshot.unboundSections`（`data-kind="unbound-sections"`）单独出卡，不并进 `fatalDiagnostics`；快照 `sectionSources.patched === false` 时另出「配套段检测未生效」卡（旧 Host 快照缺该字段时不提示）。
- **按「最终请求里的消息」分卡**：`DSH 默认行为`、系统提示词、运行时上下文快照、工作区指令、时间采样、其他注入消息（自动发现）。后五张是消息卡，角色由卡片右上角 `role: developer` / `role: user` 标签表达；`DSH 默认行为` 不传 `role`。行的 `title` 统一放实际注入正文。
- **`ConfigCard` 与折叠**：`cards.ts` 导出的 `ConfigCard` 承载「折叠箭头 + 标题行 + 可选 `role` 徽标 + 说明 + 0.5px 分割线 + 正文容器」，类名保留 `cp-card` / `cp-msgCard` / `cp-msgHead` / `cp-msgBody`（smoke 依此选择）。现存四张错误/占位卡（装载自检 / 未登记的配套段 / 配套段检测未生效 / 工具目录为空）是简化写法，后续动它们时一起迁移。
  - **卡头不放开关**（`headExtra` 已删除），卡级开关一律用 `PolicyRow`（`styles.cardPolicy`）放正文首行；工具组卡头是复合行，组状态分段与问号提示包在 `.groupHeadActions` 里用 `stopPropagation` 与热区隔离。
  - 折叠正文用 `hidden` 收起而**不卸载**（避免丢输入框半截输入）。
  - 折叠态与「显示自动注入的条目」开关存 `prefs.ts`（localStorage `dsh-session-context-config:panel-prefs`），**不进档位**。工具组卡复用 `CardToggle` 与 `[data-open]` 样式，折叠键 `group:<id>`。

### 2. 轨道开关（策略语义）与 `ask_user_question` 行

- 「DSH 默认行为」卡的八个开关用 `role="switch"` + `aria-checked`（开启 = 本插件介入、关闭 = 宿主原样），其余内容开关用 checkbox。
- 两处卡级策略例外同样用 `PolicyRow`（正文首行 + 下方 `0.5px` 分割线、**线上下留白相等**）：① 「系统提示词」正文首行的「显示自动注入的条目」（只写本地偏好）；② 「其他注入消息（自动发现）」正文首行的「新发现的类型默认拦截」（写 `profile.autoBlockNewChannels`）。
- **`ask_user_question` 组合行**：开关 = 本插件是否接管等待（开启后秒数框可编辑，留空 = -1 不设期限；填 N = N 秒后按「超时后」落地；关闭 = 不介入）；右侧写**实际生效的等待效果**（不介入时禁止写死宿主会不会超时）。「超时后」分段（`data-ask-mode`：`pending` / `auto`）只在「接管 + 填了秒数」时出现；文案写用户能看到的结果，不写实现。只在 `askUser.reason === 'schema'` 时禁用控件并告警。
- **状态短文案紧跟标题**（`.segmentMeta` / `.askMeta`，靠 `flex-wrap` 折行，不用 `margin-left:auto`）；标题行三块文字按「同一行高 + `align-items: center`」对齐（禁用 `align-items: baseline`——`.tags` 基线按边框盒底边合成，胶囊标签会下沉）。

### 3. 体量标签与只读工具行

- 统一写 `约 267 token`（来自 `src/tokens.ts`）；关闭的项照常显示估算 token，不写「已关闭」；拿不到正文写「当前未出现」，空自定义文本写「空文本不发送」。不用字符数、`≈` 前缀。
- 工具行只有一枚标签：延迟生效且省 token 时写成 `约 382 → 134 token`；`deferWorthwhile === false` 时不画箭头（`deferTokensOf` 返回总占用，避免组卡片误算节省量）；旧 Host 快照缺 `deferTokens` 时按 35% 估。
- 宿主保留名（`catalog[].readonly === true`）与降级拦截（`toolState.degraded`）：分段选择 `disabled`、值恒为 `on`，行下显示原因（`.controlReadonly` / `.readonlyNote`）；降级时页顶另出 `data-kind="tool-state-degraded"` 卡片。`resolve.ts` 的 `effective()` 对 `readonly` 与保留名直接返回开启（名单来自共用 `src/tool-names.ts`）。

### 4. 段列表、配套段、交付物子开关与独占提示

- 段列表按装配实际顺序扁平排列；人设双槽位按各自 order 插入；附加规则 order 固定 20000+ 并排在最后。**已知段一律常显**（缺席标「当前未出现」）。
- **配套段**（`tool:*`、`mcp:<server>`、`team:policy`、`mcp-resource-servers`、`browser-use:stagehand-native`、`computer-use:*`、`tools:ptc-only` / `tools:sdk`、裸 server 名段）列成只读行：开关 `disabled`、勾选态表达终态，行下带默认收起的 `<details>`「因 tool 注入 · 会注入/不注入」。成员判定共用 `src/tool-guides.ts`（含 `expandCompanionMembers`）；裸 server 名段按快照 `mcpServers` 识别。只读行不读 `profile.sections`。
- `plan:policy` / `plan:status` 在 `exit_plan_mode` 被隐藏时追加「只能用 /plan off 退出」风险提示（`.segmentWarn`）。
- `ui:deliverable-file-references` 仍是可配置段，行下带缩进子开关「Windows 路径说明」（`.segmentChild`，写 `windowsPathNote`，段关掉时禁用）。
- **预设独占（`complete`）提示**：`live[].exclusive` 命中未接管时出 `data-kind="exclusive-blocked"`，已接管时出 `data-kind="exclusive-takeover"`；**不要因此禁用段开关**（同档位可能同时服务独占与普通会话）。

### 5. 动态上下文、消息 kind 与通道决策

- `CONTEXT_SWITCHES` / `CHANNEL_CARDS` / `SECTION_OPTIONS` 只提供已知项元数据，真名单来自快照，未知 name 自动补行。
- `profile.channels` 每行写**显式状态**（勾选 = `'on'`、取消 = `'off'`），**不要改回「勾选时删键」**（删键在开启默认拦截时会被重新拦截）。已记录但当前未观察到的 kind 也要占一行并标状态。底部可手动输入任意 kind 提前关闭（写 `'off'`），保留风险提示。

### 6. Chip 真实状态、Archived 子代理与新建/排序/吸顶页签

- **chip 报「真实生效」**：取 `snapshot.sessions[sessionId]`（含显式 `none`）；只有 live、非空白、无 applied 的会话判「未套用」（`live.applied === false`），不能拿 `lastUsedId` 冒充。档位名与勾选以 `/api/session` 实时 `profileId` 为准；`usePicker` 发现快照不含本会话时补拉一次 `/api/state`（每会话一次）。
- **会话头部 chip 只读态**：`archived` 显示「历史 · …」、弹层写记录时间与「历史快照 · 只读」、隐藏切档入口；live 子代理显示「继承 / 指派 · 名称」同样只读；`unavailable` 显示「无历史快照」；`canSwitch` 在重读/历史/子代理/无快照时为 false。
- **新建档位与排序**：「+ 新建档位」直接点击建全启用，悬停下拉从快照 `defaults` 复制成 `custom-*`，只改草稿；旧快照缺 `profile.baseline` 时用顶层 `baseline` 兜底。「左移 / 右移」交换草稿 `profiles` 数组相邻两项，只改草稿、点「保存」才落盘。
- **吸顶页签行（`.cp-profileBar`）**：自绘 `ProfileTabs.ts`（不用宿主 `SegmentedControl`，几何与 SMC / workspace-mods 对齐）；`padding: 0`、行高 34px，吸顶时只收起增删与移动按钮，「名称/描述」卡不收起（防页面上蹿）。遮挡挂在 `.profileTabs` 轨道上（`box-shadow: 0 0 10px 10px var(--dsw-alias-bg-base)`），行本身透明；吸顶判定在 `sticky.ts`（带 `scrollTop > 0` 守卫，happy-dom 恒判未吸顶）；吸顶后同时收起预设下拉。

### 7. 草稿、单飞重读与工具说明翻译显示

- 草稿干净时跟随快照重建，有未保存改动时冻结；「重新读取」显式丢弃并重拉，失败保留草稿。
- 面板每次挂载（`main` 为 keyed 槽位）执行 `loadSnapshot()` 单飞重读（复用在途请求），刷新失败保留旧快照只在脚注提示；`store.error` 只用于从未读到数据。
- **翻译显示侧**：已知工具走 `translations.ts` 内置字典；未知工具在面板挂载时**串行队列、不设超时**按需走 `POST …/api/translate`；失败整行显示 `翻译失败：<原因>`（`.trErr`）。语言偏好按工具名存 `localStorage`（`dsh-session-context-config:tool-lang`）。内置表 240 字符历史条目命中后先显再后台静默补翻；`isCjkText` 判定以中日韩文字为主时直接显示、不送翻、不渲染「文A」。

## 关键技术边界与坑

> ⚠️ **session 作用域槽位的 `inject` 必须收位置参数，不能去读 `ctx.sessions`**
> 症状：已开始会话的头部 chip 整块消失，只剩新会话行还能选档位。
> 根因：渲染器把会话 id 作为 `inject` 的第一个实参传入（`scoped-slots.tsx` 的 `runInject`）；忽略参数去读 `ctx.sessions.current()` 会因未注入抛错被吞成 `null`。
> 正解：`inject: (sessionId) => ({ sessionId: sessionIdFrom(sessionId) })`（hero 与 header 同一写法）。验证：已存在会话 `[data-slot="conversation.session.header.actions"]` 内应有 `button.cp-seat`。

> ⚠️ **吸顶判定的钉住位置是「内容盒顶边」，不是滚动区外框顶边**
> 症状：档位栏肉眼已钉住，但始终不加 `data-stuck`。
> 根因：滚动区 `padding-top`（`.cp-scroll` 是 16px）把 sticky 落点推到内容盒顶边，直接比外框顶边恒差 16px。
> 正解：按 `外框顶边 + borderTopWidth + paddingTop` 算并留 1px 容差（`panel/sticky.ts` 的 `isPinned`）。

> ⚠️ **sticky 条的遮罩别用绝对定位伪元素，也别指望 box-shadow 盖住元素自身**
> 症状：用 `::before { position: absolute; bottom: 100%; background: 页面底色 }` 会盖掉卡片 0.5px 上边框；用 `box-shadow: 0 -20px 0 20px` 仍会从行内透出滚动内容。
> 根因：伪元素画在边框之上；外阴影按规范只画在边框盒之外。
> 正解：把柔光挂在自带底色的 `.profileTabs` 轨道上（`box-shadow: 0 0 10px 10px <页面底色>`）。

> ⚠️ **消息卡在 flex column 里必须 `flex:none`**
> 症状：配置页消息卡被压扁成几条横线，内容全无。
> 根因：`.cp-scroll` 是 flex column，`.cp-msgCard` 的 `overflow:hidden` 把自动最小高度变为 0。
> 正解：`.msgCard { flex: none }`（`panel.module.css`）。

> ⚠️ **折叠正文用 `hidden` 收起时，必须显式写 `[hidden]{display:none}`**
> 症状：点工具组卡头，箭头转回、分割线消失，组内工具行却仍全摊着。
> 根因：作者样式的 `.groupBody{display:block}` 压过了 UA 的 `[hidden]{display:none}`。
> 正解：`.msgBody[hidden], .groupBody[hidden] { display: none }`；smoke 断言 `getComputedStyle(body).display` 而非 `.hidden`。

> ⚠️ **新会话行的插件选项位置：不要自己选父层**
> 症状：注册在 `conversation.hero.options` 的控件位置不对，改父层连累同槽其它插件。
> 根因：宿主把该槽包在 `.heroOptions`（`margin-left:auto`）里。
> 正解：摊平 `.heroOptions` 由 `dsh-remote-web-ui` 独占；跨界区号本插件在自己根元素上自声明（`menu.module.css` 用「槽位 + 自有类」定默认区 30），槽位 `order: 10` 只定同区内先后。完整契约见 [`docs/dsh-web-ui.md`](dsh-web-ui.md) §3.1。

- **宿主类名带哈希，不能当选择器**：只依赖设计 token（`--dsw-*`）与槽位锚点 `[data-slot="<slot key>"]`，见 [`docs/dsh-web-ui.md`](dsh-web-ui.md) 第 0 节。
- **弹层定位必须先量后放**：`useLayoutEffect` 量完再 setState，同值必须 bail 返回上一个 state，否则死循环。
- **Client 端 `cordis_inspect` 的 `Slots.listSubTree` 有 bug**：带 input 报 `"input" must be an object`，查槽位结构直接读宿主源码。
