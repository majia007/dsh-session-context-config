# 上下文档位（@jia-tools/dsh-session-context-config）

为新会话选择注入到上下文的**工具集合**与**系统提示词**。左侧栏顶部「上下文档位」入口打开配置面板；新会话与已有会话都能在会话头部切换档位。插件列表里这一行叫「会话上下文配置」，产品内仍按「档位」称呼。

## 安装

要求 DSH `>=0.2.2-rc.1 <0.3.0`（prerelease 参与匹配）。

```sh
dsh plugin --profile <profile> add @jia-tools/dsh-session-context-config
```

桌面端 / Web 在「插件」页搜索 `@jia-tools/dsh-session-context-config` 安装。首装/新增 bundle 即运行期装载（client 走 stat-poll、Host 走重组合），无需重启；只有返回 `restart-required` 才需重启。档位只作用于新会话，已有会话不回改。

本地源码安装（开发）：`dsh plugin --profile <profile> add <本目录>`；改代码后 `pnpm build`——client bundle 由桌面自带 HMR 自动热更（约 1s，不要刷新页面），Host 侧改动用插件页该行关→开（`enabled:false` 再 `true`）或重启宿主。

## 档位模型

一个档位持有一份**三级状态表**：

```js
{
  groups:  { mcp: 'defer', platform: 'off', files: 'on' },  // 4 态：开启 / 关闭 / 延迟 / 默认
  servers: { playwright: 'defer', 'legal-db': 'off' },     // 4 态，MCP 专有，离线也保留
  tools:   { read: 'force', mcp_connector_policy: 'off' },  // 4 态：开启 / 关闭 / 延迟 / 默认
  prompt:  {                                                // 部署人设两个槽位，各自独立
    prefix: { enabled: true, override: false, text: '' },   // order 0，身份声明之后
    suffix: { enabled: true, override: false, text: '' },   // order 10200，提示词最末
  },
  contexts: { 'harness:source': false },                    // 运行时上下文逐项开关：只记关掉的项
  sections: { 'harness:source': false },                    // system 段逐项开关：只记关掉的项
  baseline: { contract: true, requestDiscipline: true, toolOutputDiscipline: true, contextBudget: true, cardReceipt: true, untrustedFiles: true, custom: false, customText: '' }, // 本档位的附加规则（六段固定提示词 + 自定义文本）
  channels: { timeContext: 'off' },                         // 可选：请求层拦截注入通道
  injectDuplicateSkills: true,                              // 可选：注入重复触发的 skill；false = 同一份正文不再重复注入
  injectedFirst: false,                                     // 可选：注入消息排到用户消息之前（默认保持宿主顺序）
  dedupeSkillToolResults: false,                            // 可选：skill 工具结果去重（默认宿主原样）
  dedupeReadInstructions: false,                            // 可选：跳过已完整 read 过的同内容 AGENTS.md 再注入（默认宿主原样）
  askUserTimeout: -1,                                       // 可选：改写 ask_user_question 的等待；-1 = 不设期限，N = N 秒后返回 pending，缺省/删除 = 不介入（宿主原样）
  autoContinueOnMaxTokens: false,                           // 可选：输出截断后自动续轮；true = 开启，缺省/其他 = 宿主原样（停在提示行等人发「继续」）
  summaries: { mcp: '…' }                                   // 兼容保留：面板不再编辑，Host 仍按它生成延迟占位摘要
}
```

`contexts` 的键是宿主实际注册的运行时上下文名，缺省=注入，只存 `false`。面板从当前会话的装配结果动态列出（`/api/state` 的 `contexts`）：当前工作目录、沙箱/文件策略、审批策略、根代理身份、子代理委派深度、环境事实、DSH 源码 checkout、DSH Web GUI 地址都会自动出现；新版本或第三方插件新增的上下文，即使没有内置中文名，也会按原始 name 自动补一行。旧版本读入时一次性迁移：`runtimeContext:false` → 所有可选上下文 `false`，`workingDirectory:false` → 当前工作目录 `false`，`baseline.environmentFacts:false` → 每个旧档位的环境事实 `false`；迁移后都按档位单独调整。

`sections` 的键是宿主/插件实际注册的 system 段名，缺省=包含，只存 `false`。面板从当前会话的装配结果动态列出（`/api/state` 的 `sections`），未知新段按原始 name 显示；人设两个槽位与附加规则段由专用开关控制。**配套段不进这张表**——`tool:*` 强绑定工具的启用状态、`mcp:<server>`（及 `mcp:<server>:tools`）强绑定对应 MCP server 的启用状态，都由 Host 自动隐藏/显示，面板不提供单独开关；旧状态里的这类键读入时剪掉。

组、server、工具三层共用同一套四态，**位置即优先级：开启(1) → 关闭(2) → 延迟(3) → 默认(4)**，数字小的压过数字大的；同号时靠上的层（组 > server > 工具）优先，但同号结果相同，不产生差异。判定顺序：

```
组 = 开启           → 注入
工具 = 开启         → 注入
组 = 关闭           → 关闭
server = 开启       → 注入
server = 关闭       → 关闭
工具 = 关闭         → 关闭
工具 = 延迟         → 延迟
组或 server = 延迟  → 延迟
否则                → 注入
```

`tools` 里没有条目就是「默认」。**「默认」不带优先级、也不落盘**——它就是跟随上一层：组是「延迟」时它生效为延迟，组是「关闭」时它生效为关闭。想让某个工具在延迟/关闭的组里仍然注入，必须选「开启」（1 压 2，这才是终态）；反过来，组选「开启」时工具层的关闭与延迟全部失效（1 压 2/3）。组被关闭时子项记录**原样保留**，组重新打开即恢复。

工具级的「开启」压过组与 server 的关闭/延迟，用来表达「组整体关闭、只把少数工具提回注入」——Lite / Zen 档位就是这么配的（搜索组 `关闭`，只把 `grep` / `glob` 两个工具 `开启`；Zen 除 `files` / `terminal` 组外全部 `关闭`，也只留这两个工具级 `开启`），不必再逐个把不要的工具写成 `关闭`。

## 三态怎么落地

| 状态 | 实现 | 效果 |
|---|---|---|
| 关闭（面板标签「关闭」，机制上是隐藏） | `agent.ctx.tools.restrict({ deny })` | 不发 schema，也调不到 |
| 延迟 | 在 agent 作用域重新注册一份瘦身定义，遮住继承来的完整定义 | tools 数组里保留名字 + 功能摘要 + **参数类型骨架**（每个参数的名称与类型都在，只剥说明/示例/默认值）；完整定义由 `tool_search` 以工具结果追加进历史 |
| 注入 | 不动 | — |

延迟采用**占位折叠**而非删除：tools 数组在整个会话里不变，`tool_search` 只往历史里追加定义，因此加载动作**不打断前缀缓存**（`tool_search` 自身由插件自动注入，不走占位）。占位保留每个参数的名称与类型、只剥说明/示例/默认值，完整定义由 `tool_search` 追加——实测 25 个 MCP 工具从 12,889 字符降到 5,842 字符（-54.7%）。

占位里的功能摘要取工具描述的**首句**：首句不超过约 50 token 时整句保留，更长才在子句或词边界截断并加 `…`（按估算 token 计，中英文同一额度）。所以工具描述的首句应当一句话说清用途——写在后面的内容，模型在决定要不要 `tool_search` 之前看不到。

`tool_search` 是延迟加载的基础设施，不占档位配置：只要还有别的延迟工具，它就由 `planFor` 自动完整注入（不生成占位、不在面板列行）；一个延迟工具都没有时，它在当前 agent 里自动隐藏。它只返回定义，不执行工具。

面板里的工具行在名字右侧并排显示两枚标签，都走宿主 `Tag` 胶囊、带一圈描边：

- **状态标签**：显示**最终生效状态**的三个值——`开启`（绿）/ `延迟`（琥珀）/ `关闭`（中性灰）。组 / server 的选择按上面的四态优先级压过工具级；被改写时悬停标签可看到「生效 / 本行选择」的对照，未被改写时不带 tooltip。
- **token 标签**：该工具定义的估算占用，写作 `约 267 token`，用默认的描边灰标签，与状态标签并排；行尾不再有独立的 token 列。延迟生效时同一枚标签里写成 `约 382 → 134 token`：左边是开启时的总占用，右边是延迟时实际注入的占位成本（`【延迟】` 摘要 + 参数类型骨架），悬停可看完整说明。两个数字合并成一枚，是因为名字列宽有限——分开成两枚标签会把长工具名压成省略号，另起一行又显得拥挤。
- **来源行**：名字下方一行灰字 `来源 · 会话桥`，回答「这个工具来自哪个插件」。插件包有本地化标题就用标题，否则用包短名；悬停可看完整包名、Loader 入口与判定方式（注册时捕获 / 官方工具目录 / 入口产物推断，推断结果带虚线下划线）。MCP 工具显示 `MCP · <server>`；宿主自带但当前版本定位不到实现包的显示 `DSH 内置`；证据不足时显示 `来源 · 未识别`，不猜。

## 内置预设

`DEFAULT_PROFILES` 是插件自带的**通用预设**，不是某台机器当前配置的副本；用户状态文件里的 `profiles` 属于用户配置。更新插件（换代码、重装 bundle、改包版本）不会改写 `profiles`，只有首次安装（没有状态文件）才会克隆这些默认值。

这 6 个预设也只通过配置页「+ 新建档位」悬停下拉复制成新档位；v2/v3 旧状态迁移只做结构转换，不会用这些值替换旧档位。

| 预设 | 工具面 | 提示词 / 上下文 |
|---|---|---|
| 完整 | 文件、搜索、终端、交互、技能、平台开启；编排、目标、调度、插件开发、MCP、第三方延迟 | 人设沿用部署；全部上下文与段默认注入 |
| 精简 | 在完整基础上隐藏编排与计划、调度、目标、插件开发；MCP 与第三方工具保持延迟 | 同上，不额外关闭上下文或段 |
| 极简 | 文件、搜索、终端、平台开启；交互、技能、协作、编排、目标、调度、MCP、插件开发、第三方全部隐藏 | 人设使用插件内置的 `MINIMAL_PROMPT`；可选上下文只留沙箱与审批说明 |
| Chat | 全部组、工具、上下文、段隐藏 | 双人设槽关闭；工作区指令与时间采样两个通道关闭 |
| Lite | 文件、终端组开启；搜索组本身关闭，只用工具级「开启」点名 `grep` / `glob`；交互组只留 `present`；`skill` 用工具级「开启」提回；MCP 与第三方延迟 | 前置人设用插件内置的 `LITE_PROMPT`，后缘关闭；保留沙箱与审批说明，关掉身份、源码、Web、文件引用段；注入消息前置、三类去重与截断续轮默认开启 |
| Zen | 在 Lite 基础上把 MCP 与第三方也全部关闭——没有延迟工具，`tool_search` 一并隐藏 | 同 Lite，另外关闭工作区指令（含全局 AGENTS.md）与技能目录、交付物文件引用段；`skill` 也不可见 |

- **完整 / 精简** 沿用部署人设；**极简** 使用 `MINIMAL_PROMPT`；**Chat** 两个槽位都关闭；**Lite / Zen** 前置用 `LITE_PROMPT`（首行声明 `powered by the {{model}} model` 与运行在 DeepSeek Harness），后缘关闭。
- **baseline**：所有内置预设默认全关（六段固定提示词与自定义文本都不注入）。附加规则是用户偏好而非档位语义，用哪个档位就自己在面板里勾；这是模板值，已安装档位以状态文件里的 `baseline` 为准。
- **Chat** 是「只聊天」模板：所有工具与运行时上下文关闭，适合纯对话。
- **Lite / Zen** 是精简运行时就绪档。工具面固定为 `read/write/edit/read_image` + `grep/glob` + `pwsh/job_*`：搜索组**关闭**，`grep` / `glob` 用工具级「开启」提回——组级「开启」会连组内其它搜索工具一起放开（装载 session-query 后，五个会话检索工具会跟着注入），工具级 force 只点名这两个。`present` 同理从交互组提回，`ask_user_question` / `todo_write` 有意不给。两者提示词不列工具清单、也不复述参数用法（pattern 语法、条数上限、`old_string` 精确匹配都在工具自身的 description 与参数说明里），只写工具路由与回答风格。**Lite** 保留 `skill` 与技能目录、工作区指令，MCP 与第三方延迟（`tool_search` 照常注入）；**Zen** 把 MCP 与第三方全关（没有延迟工具，`tool_search` 一并隐藏），并关闭工作区指令、技能目录与交付物文件引用段，适合不想被项目约定影响的裸跑。两者都保留沙箱与审批说明——这两段在完全权限下也不是空文本（一个是「文件系统不限制修改」，另一个是「审批请求会被自动拒绝、别请求升级」）。
- **新建档位**：直接点按钮使用「全启用」模板（所有组/工具/上下文/段默认注入）；悬停按钮出现下拉，列出当前插件版本的 6 个内置预设，选中后复制成 `custom-*` 新档位。两种方式都只改面板草稿，保存前不写状态文件，也不会切换当前会话的档位。
- **档位顺序**：页签行右侧的「左移 / 右移」把**当前激活的档位**在页签里挪一位（首位不能左移、末位不能右移）；这个顺序就是状态文件里 `profiles` 的数组顺序，页签、新会话 chip 与会话头部弹层都按它排列。调整只改面板草稿，点「保存」才落盘，「重新读取」会丢弃。

状态版本为 v4：旧 v2/v3 读入只做**结构迁移**（prompt 双槽位、contexts/sections 旧字段、缺失的新字段与 version），所有档位的名称、组、提示词与开关原样保留（旧状态里的 `tools.tool_search` 读入时剪掉，由插件自动管理）；`DEFAULT_PROFILES` 不参与旧状态加载，也不会替换任何已有值。

## system 段开关（sections）

配置页按**最终请求里的消息**分卡：`DSH 默认行为`、`系统提示词`、`运行时上下文快照`、`工作区指令`、`时间采样`、`其他注入消息（自动发现）`（后五张是消息卡，角色由卡片右上角的 `role: developer` / `role: user` 标签表达；`DSH 默认行为` 卡不是消息，不带徽标，但用同一套卡片头与正文分区）。`DSH 默认行为` 卡用轨道开关（`role="switch"`）承载改写宿主行为的开关，语义是「开启 = 本插件介入、关闭 = 宿主原样」；其余各卡里可单独配置的项保留「checkbox + 内容说明」的统一格式，自动发现的每个 kind 也可按行关闭。

页面里的体量一律按 **token 估算**写（`约 267 token`）：段、上下文、人设沿用文本、附加规则、注入消息与工具定义都走同一个估算器（`src/tokens.ts`，汉字/全角约 1.5 字一个 token、拉丁与代码约 3.6 字符一个 token）。它是给人比较体量的量级估算、不是计费值，面板不再显示字符数，也不用 `≈` 标数字。

`system 消息` 卡内：

- **两个独立的人设槽位**：`deployment:persona-prefix`（order 0，固定身份声明之后、所有第一方指导之前，"你是谁"——角色、语气、能力边界与工作方式；改它会破坏前缀缓存）与 `deployment:persona-suffix`（order 10200，所有第一方指导之后、提示词最末，"收尾叮嘱"——环境提醒、输出格式、最后一条硬约束；改它不影响前面可复用的前缀）。两者各自一条开关 + 一条「覆盖部署文本」+ 文本域：关掉 = 不发送该槽位；不覆盖 = 沿用部署 `personaPrefix` / `personaSuffix`；覆盖且文本非空 = 替换该槽位；覆盖且为空 = 不发送该槽位。覆盖文本支持 `{{model}}` / `{{provider}}`（与部署模板同名）与 `{{shell}}` 三个占位符：前两个按当前 step 的模型选择展开，所以人设不必写死模型名；`{{shell}}` 按本会话的 shell 工具展开成 `pwsh` 或 `bash`（工具表里两者都没有时原样保留），它是本插件自己的占位符，写进工具描述或其它插件的段里会被宿主严格插值拒绝；不认识的占位符原样保留。
- 其余各段在同一个列表里按**实际装配顺序**排列（不再分「宿主固定段 / 工具使用引导」小区域）：`harness:identity`（-1000，最前）、人设前缀（0）、`context:file-reference`、`harness:source`、`app:web-surface`、人设后缘（10200）等，逐段开关。
- **工具引导段（`tool:*`）不在这里配置**：它们强绑定工具状态——工具或组隐藏时 Host 自动从装配里移除，工具恢复（开启/延迟）时自动回来。复合段（`tool:jobs` / `tool:goal` / `tool:schedule` / `tool:session-query`）看成员工具，至少一个成员不是隐藏才保留。面板不列这些行，避免出现「段开关和工具开关打架」。
- **MCP 服务器指令段（`mcp:<server>` / `mcp:<server>:tools`）不在这里配置**：它们跟随下面「工具目录」里 MCP 组与对应 server 的状态——server 隐藏（或 MCP 组关闭）时 Host 自动从装配里移除，server 恢复（开启/延迟）时自动回来。延迟只改工具的加载方式，服务器指令是使用说明，照常注入（与 `tool:*` 的延迟处理一致）。面板不列这些行。
- **条件段**：MCP 资源服务器、PTC 模式（`tools:ptc-only` / `tools:sdk`）、计划模式（`plan:policy`）、团队协作（`team:policy`）、浏览器 / Computer Use 等，出现时才在列表里生效；未识别的新段按原始 name 自动列入。新版本/第三方插件注册段不需要改本插件即可出现。
- **悬停看正文**：普通段、两个人设槽位与「覆盖部署文本」行都带 `title`，内容是该段当前实际注入的文本（模板变量已按本次装配渲染）；关闭的段也会给出关闭前的文本，便于确认关掉的是什么。上下文行同样如此（空文本显示「当前未出现」）。
- **附加规则**：工作契约 / 请求纪律 / 工具与输出纪律 / 上下文与长任务 / 卡片回执 / 不可信下载 / 自定义文本 7 项，按当前档位的 `profile.baseline` 开关（子代理跟随所属根会话的档位），用「额外注入」小标题与分割线分隔，固定排在列表最后（提示词 order 20000+，是所有宿主段之后）；六段固定文本在面板里悬停可见注入全文（保留换行），行标题与正文 H2 同源。

被关掉但当前装配里没有出现的已知段仍会列出来（否则条件段关掉后就找不到重新开启的入口），但 `meta` 会标成「当前未出现」，tooltip 说明可能是条件未触发或提供它的插件/预设未装载。**关闭不等于失去体量信息**：只要目录里还能拿到正文（另一个档位开着它），`meta` 照常写估算 token，关闭状态由复选框表达；只有完全拿不到正文时才写「当前未出现」。实现：在已有的 `system-prompt/assemble` 瀑布里按 `profile.sections` 过滤 `assembly.sections`（与过滤 contexts 同一处），同时按来源的生效状态裁掉配套段（`hiddenCompanionSection`：`tool:*` 看工具/组终态、复合段看成员；`mcp:<server>` / `mcp:<server>:tools` 看该 server 的终态）。`refreshContext` 不会重跑 sections，所以不需要像 contexts 那样注册影子段。**该瀑布按 agent scope 过滤派发，监听器必须带 `global: true`**（否则真机上收不到事件，单测直接调 listener 发现不了）。`sccFullSections` 是面板列目录用的私有旁路，返回未过滤的完整段名单，不影响请求路径；面板目录会再剔除 `tool:*` 与 `mcp:<server>`（它们不单独配置）。段顺序由宿主 `order` 固定，本面板只控制是否包含。

## 注入内容的自动发现

面板不维护「段 / 上下文 / 注入消息」的全量名单，每次 `/api/state` 现算：

1. 对每种 live agent preset 挑一个限制最少的根会话干跑一次 `systemPrompt.assemble({ ..., sccFullSections: true })`（最多 8 份），按 name 取并集（空影子被另一档位的非空正文覆盖）。`sections` 与 `contexts` 来自宿主和所有已装载插件（含第三方）的注册面，模板变量按各自装配渲染；空段不列、`tool:*` 与 `mcp:<server>` 不列（强绑定工具/server 状态，不单独配置），空上下文保留（面板显示「当前未出现」）。
2. 从 live 根会话的历史消息聚合 user 角色、非人类输入的 `source.kind`（工作区指令/时间采样/技能目录/计划模式等）；**按档位分组**：每个档位只统计使用了该档位的会话，同 kind 的次数在组内相加，并行会话的 kind 不串档。组内再合并 `agent/pre-step` 运行时观察到的消息（被通道关掉、没落盘的消息也能看见，且同样按档位归属）。
3. 工具目录枚举全部 preset 组合里的工具，第三方工具随目录出现。

所以 DSH 升级或新装插件带来新的 system 段、运行时上下文、工具或注入消息时，不需要改本插件代码；重新打开面板（或点「重新读取」）就会看到。已知中文名/说明只决定呈现质量，不决定是否出现。

调用时机：**不是按模型请求或定时器跑的**。快照在以下场景计算：每次打开配置面板（打开即重读一次；store 还没有快照时与 chip 的首读共用同一个在途请求，不会连发两份）、手动「重新读取」、保存（POST 响应带快照）、切换档位（`/api/session` POST 响应带快照）、页面首次挂载用到快照的 chip（store 为空时一次）。「重新读取」会丢弃面板里所有未保存改动，按最新快照重建草稿；其它外部快照更新（如 chip 切档位）不会覆盖有未保存改动的草稿。**打开面板时的自动重读失败**不会注销面板：旧快照继续显示，只在底部脚注提示失败原因。同一页面内快照由 client store 复用，不轮询，chip 不触发重读。单次最多 8 份装配；工具目录另有 15 秒缓存。版本/插件变化不会主动触发重算，下次打开面板（或点「重新读取」）就自然看到新内容。

## 工具说明中文显示

工具行描述**默认显示中文**，末尾的「文A」按钮切回/切回中文：

- **已知工具**：中文说明内置在插件里（`src/client/panel/translations.ts`，key 是原始描述文本），直接显示，不联网。内置表是历史上按描述前 240 字符收录的，现在描述下发全文，长条目的内置译文只覆盖前半段——面板先显示这段译文，同时在后台静默补翻全文（不亮「翻译中」，失败就保留这段译文）。
- **未知工具**（新装的第三方插件、MCP 服务等）：挂载时自动按需翻译——`POST /session-context-config/api/translate` 用当前 profile 的默认模型翻译，期间按钮显示「翻译中…」，完成后显示中文；失败显示「翻译失败」，点一下重试。请求串行执行，避免一次打开面板同时打很多模型请求。
- **本来就是中文的描述**（以中日韩文字为主，允许夹工具名/参数名/枚举值）：直接显示，不过翻译、也不显示「文A」——第三方插件可以直接用中文写工具描述，不再叠一层译文。
- 每个工具的显示语言（中文 / 原文）按工具名记在 localStorage（`dsh-session-context-config:tool-lang`），默认中文；切回原文的工具下次打开仍显示原文。
- 译文按**原始文本**做 key 缓存在 `$DSH_HOME/session-context-config-translations.json`，同一段描述只翻一次；工具描述变化后旧译文不会被误用（key 对不上就重新翻译）。
- 描述**完整显示**：列宽不够就折行（不再用省略号截断），一行工具因此可能占多行；组 / server 标题里不再有「摘要」编辑入口。延迟占位用的摘要仍由 Host 按「server 手写 > 组手写 > 该工具描述首句」生成，`profile.summaries` 只作兼容保留（历史值继续生效）。
- 只影响配置面板显示，**不改模型侧的工具 schema、延迟摘要或 `tool_search` 输出**。翻译调用不写会话记录。

## 生效边界

- **新会话**：`agent/created` 时按**该会话所在工作区**的最近选择应用（工作区 = 会话头 `cwd` 规范化后的绝对路径；同一目录大小写/分隔符不同算一个工作区），结果记进会话表。工作区没有记录时按「不处理」起步，不沿用其它工作区的选择；在 chip 上给某个会话切档位，记住的是该会话所属工作区的默认档位。拿不到 `cwd` 时才回落全局 `lastUsedId`。
- **fork 出来的会话**：**继承来源会话的档位**。宿主的 fork 只拷事件前缀、不写来源 id，插件按「继承前缀」的日志指纹认来源（前 `inheritedEventCount` 个事件的 `seq|type|time`）：先找还开着的会话，再按最新优先回读最多 6 条已结束会话（600ms 预算）；来源本身记为「不处理」时 fork 也不处理。
- **认不出来源时**（不是 fork、来源日志不可读、或来源自己没记录）：显式记成「不处理」，chip 显示「不处理」、弹层首行写「未套位 · 工具按模式原样注入」、每个工具标「原样」；在 chip 上点一个档位确认即生效（工具表整体替换，前缀缓存从第一个变化的 schema 处重建）。
- **已开始的会话不自动跟随配置改动**：改档位配置不影响它；只有在 chip 上确认切换时才重算。
- **工具表变化（新连上的 MCP、插件热重载）**：监听 `tools/change`，可见集合变化时就地按同一档位**增量**刷新延迟占位与隐藏面——只注册新增的、撤销消失的，未变化的工具保持原注册对象。不能整份重建：宿主每个 step 按「定义 + 注册」的对象身份校验准入集，整份重建会让该 step 内所有延迟工具立刻报 `unknown tool`（实测插件重载后必现，下一个 step 自愈）。插件被停用、工具从工具表消失时，对应占位也会撤销，不会留下仍可调用的旧工具。
- 子代理不套用档位，只作用于根会话；附加规则不是全局例外：根会话用自己档位的 `profile.baseline`，子代理沿会话头 `parentSession` 跟随所属根会话的档位；解析不到根档位时才回落顶层 `baseline` 兜底。环境事实是运行时上下文：根会话按档位 `contexts` 过滤，子代理没有档位，默认保留。

## 附加规则（按档位）

附加规则现在跟着档位走：每个档位持有自己的 `baseline`（六段固定提示词 + 一段自定义文本）。六段默认关闭，自定义文本默认关闭且为空；想用哪一段就在面板里勾选。在配置面板「额外注入」里逐项调整，保存后对新会话生效；子代理跟随所属根会话的档位。**每段的面板标题就是注入正文的 H2**：标题、说明、正文行、段名都定义在 `src/baseline.ts` 的 `BASELINE_SECTIONS` 表里，新增一段只加一条注册项，面板与正文不会再各写一份。

旧状态里只有顶层 `baseline` 的，加载时复制到每个缺 `baseline` 的档位（只做结构迁移，不替换值）；顶层字段仅保留为「解析不到根档位」时的兜底。从旧 Host 快照升级时，面板同样用顶层 `baseline` 兜底（不是模板默认值），避免把已关闭的开关误显示成开启。

| 开关 | 内容 | 落点 |
|---|---|---|
| 工作契约 | 不可逆动作先确认、如实汇报、信息足够就行动、跟随周边风格、不回读刚改的文件、声明 `<system-reminder>` 来源 | 当前档位的 system 段，order 20000 |
| 请求纪律 | 先定性（执行 / 修改 / 信息）、按类型动手、拿到即答、禁止拖延理由、两种例外、延伸后置；声明它是「信息足够就行动」在信息类任务上的分则 | 当前档位的 system 段，order 20010 |
| 工具与输出纪律 | 工具批次、不重读、只凭实证下结论、汇报口径、默认中文 | 当前档位的 system 段，order 20020 |
| 上下文与长任务 | 声明 DSH 会自动压缩较早历史；大任务用临时目录里的计划文件续接，不为省上下文缩工减项 | 当前档位的 system 段，order 20030 |
| 卡片回执 | UI 已渲染卡片时只回一句、不复述字段；失败仍给错误细节 | 当前档位的 system 段，order 20040 |
| 不可信下载 | 隔离空目录、以参数传路径、`python -I`（< 3.11 再补 `-P` 或换安全 cwd） | 当前档位的 system 段，order 20050 |
| 自定义文本 | 自由输入（支持多行，≤20000 字符）；勾选才注入，未勾选也可先编辑，留空不发送 | 当前档位的 system 段，order 20060 |

- 前六段在面板里悬停任意一行，可看到原样注入 system 的完整文本（tooltip 保留换行）；自定义文本行悬停显示当前输入的内容。
- 六段固定文本都是静态内容、不随会话变化（文本快照是 `src/baseline.ts` 的 `BASELINE_TEXT`）。面板显示的是**估算 token**（`src/tokens.ts` 按 CJK 与拉丁分档折算），不要拿单一「4 字符/token」或某个 token/字符系数去反推中文正文；要精确 token 只能看模型侧的实际用量。
- 七段按 agent 作用域注册，同名段遮住全局兜底；order 从 20000 起按 `BASELINE_SECTIONS` 的顺序每项 +10（自定义文本收尾），排在所有宿主段（最大 10200）之后，成为 system 消息的收尾。没有 complete 整段独占模式，也没有「极简提示词也保留附加规则」开关（随 complete 移除）。
- 根会话用自己的档位；子代理沿 `header.parentSession` 找所属根会话的档位。工具/上下文仍只作用于根会话，但附加规则不是「全局对所有 agent」——只有解析不到根档位时才用顶层 `baseline` 兜底。
- **环境事实不再属于附加规则**：它是 `contexts` 里的 `session-context-config:environment`，在「运行时上下文快照」卡里按档位开关；每会话探测一次并固定，`git status` 单次调用、600ms 上限、同目录 60s 缓存，缺失/超时降级为 `unknown`，不抛出、不阻塞会话。

## 提示词与运行时上下文的边界

`prompt` / `sections` / `contexts` 分别覆盖 system 消息内的人设段、其它 system 段与 runtime-context 快照：

- `prompt.prefix` / `prompt.suffix` 分别控制两个部署人设槽位，各自 `enabled/override/text`：`enabled = false` → 该槽位不发送；开启且 `override = false` → 沿用部署 `personaPrefix` / `personaSuffix`；`override = true` → 用 `text` 替换该槽位（空文本 = 不发送该槽位）。两个槽位互不影响。`text` 里的 `{{model}}` / `{{provider}}` 在注入时按当前模型展开，等效于部署模板的同名变量；`{{shell}}` 按本会话的 shell 工具展开成 `pwsh` / `bash`（本插件独有，不在宿主的变量表里）；其它 `{{…}}` 原样保留，不做严格插值（写错的花括号不会让装配失败）。
- `sections` 按段名过滤 system 消息：identity、宿主/插件段、checkout/Web 说明、MCP/PTC/计划模式等都可逐段关闭。人设两个槽位与附加规则段受保护，分别走专用开关；**配套段不落 `sections`**——`tool:*` 强绑定工具的启用状态（工具隐藏则引导隐藏）、`mcp:<server>` 强绑定对应 MCP server 的启用状态（server 隐藏则指令不注入），面板都不提供单独开关。段顺序由宿主 `order` 固定。
- `contexts` 把运行时上下文逐个开关：当前工作目录、沙箱/文件策略、审批策略、根代理身份、子代理委派深度、环境事实、DSH 源码 checkout、DSH Web GUI 地址；装配里出现的新 name 会自动补行。缺省=注入，只记录关掉的项。
- 关掉的上下文在 agent 作用域注册同名非 required 空上下文遮住 required 标志，再由最外层 `system-prompt/assemble` 按名字删除；这样 `refreshContext` 不会把 required 段（如当前工作目录）补回来。关闭当前工作目录后，模型需要自己跑 `pwd` 确认目录。

档位管不到、只能部署级配置的 user 消息通道（档位级的请求层拦截见下方「通道拦截」）：

| 通道 | 注入者 | 部署级开关 |
|---|---|---|
| `<system-reminder>` 工作区指令 | agent-instructions 插件 | 配置 `maxBytes: 0`（禁用加载）或 `instructionFileCandidates: []`；或清空 `~/.dsh/AGENTS.md` 与项目指令文件 |
| `Time sampled …` 时间采样 | time-context 插件 | 每个 step 检查一次，默认 `refreshIntervalMs=600000`（10 分钟）最多一条；调大该值或从模型预设组成里摘掉该插件行 |
| 快照里的 `当前工作目录` | working-directory 服务 | 档位级 `contexts` 里的 `working-directory:current: false`（关掉后模型需自己 `pwd`） |

注意：**设置→插件里的 agent-instructions 开关管不到这些注入**。桌面端主组成里该行本就是停用状态，真正注入来自「模型预设」自带的插件行（如 standard 预设带 agent-instructions 与 time-context）；来源级变更要走预设编辑器。

## 通道拦截（channels）

档位可以把上面前两条 user 消息通道从**发给模型的请求**里滤掉：

```js
channels: { workspaceInstructions: 'off', timeContext: 'off' }  // 只记录 off 项
```

| 通道 | 拦截的消息（`source.kind`） | 覆盖范围 |
|---|---|---|
| `workspaceInstructions` | `agent-instructions` | 全部工作区指令：`~/.dsh/AGENTS.md`、项目各级 AGENTS.md/CLAUDE.md、`*.local.md` 覆盖、会话中发现的子目录指令、文件变更增量更新 |
| `timeContext` | `time-context` | "Time sampled …" 时间采样 |

- 在 `agent/pre-step` 最外层按 `source.kind` 过滤；只作用于根会话，子代理不受影响。
- **过滤发生在消息落盘之前**：被滤掉的消息不写会话记录，已记录的历史不回改。
- 会话中途开启拦截（切换档位或改配置）会让请求前缀一次性变化，缓存从变化处重建。
- 与 `contexts` 的运行时上下文开关互不重叠：上下文走 assembly 按名过滤，channels 只管这两条独立注入通道。
- **自动发现清单**：面板在两张通道卡下方列出**当前档位**的 live 根会话里观察到的其它 user 消息来源（`source.kind`，含第三方插件），按 kind 聚合次数并给出最近一次正文。来源是组内会话历史 + `agent/pre-step` 运行时观察（被通道关掉的消息也会被记下），新版本/新插件开始注入后自动出现。**每行可关闭**：写 `channels[kind]='off'`，Host 的 pre-step 过滤器按同一键剔除；已知两条通道仍走上面的专用卡。列表底部还可以**手动输入一个 kind** 提前关闭（当前会话还没出现过的来源也能先拦住，会以「手动」行保留在配置里）。运行期消息可能承载插件状态同步（子代理完成、压缩检查点、目标轮次），不确定就保持开启。
- **`kind` 与 `channels` 的区别**：`source.kind` 是消息上的来源标签（如 `agent-message`、`compact-checkpoint`、`runtime-context`、`skill-catalog`）；`profile.channels` 是开关表，键是 kind、值是 `'off'`。已知两条通道的键是界面 id（`workspaceInstructions` / `timeContext`），Host 会映射到 `agent-instructions` / `time-context`；其余键直接当作 `source.kind`。所以「关掉某个 kind」= 往 `channels` 里写这个 kind。
- 已知通道行的 `title` 显示最近一次注入正文；通道关闭时提示「后续请求会滤掉该来源」。

## DSH 默认行为改写

配置页顶部的「DSH 默认行为」卡里是六个**改写宿主默认行为**的开关：开启 = 由本插件介入，关闭 = 保持宿主原样。都属于档位配置，只作用于当前档位的根会话，子代理不套用。

| 开关 | 档位字段 | 默认 | 开启后 |
|---|---|---|---|
| 注入消息前置 | `injectedFirst` | 关闭 | 工作区指令、运行时快照、技能目录这三类起始上下文排到用户消息之前，跨会话时能共享前缀缓存 |
| 用户 /技能名 注入去重 | `injectDuplicateSkills: false` | 关闭（注入） | 同一份技能正文已在可见历史里时，跳过这次手势注入 |
| skill 工具结果去重 | `dedupeSkillToolResults` | 关闭（原样） | 模型调 skill 工具时同正文已在可见历史里，工具结果只回一行「已加载」提示 |
| 已读工作区指令去重 | `dedupeReadInstructions` | 关闭（原样） | 模型已用 read 完整读过的 AGENTS.md，宿主后续文件触碰再注入同一份内容时跳过；文件改动后的更新与删除通知仍保留 |
| 调整 ask_user_question 超时时间 | `askUserTimeout` | 不介入（宿主原样） | 开启后由本插件接管等待：秒数框留空 = 无限期等待（timeout -1，卡片带调用 id），填 N = N 秒后返回 pending |
| 输出截断后自动续轮 | `autoContinueOnMaxTokens` | 关闭（宿主原样） | 回答因输出 token 上限被截断时自动续一轮，连续 3 次都超长就停、中间正常结束清零 |

### 注入消息前置（injectedFirst）

宿主默认把用户消息放在第一位，随后追加工作区指令、运行时快照、技能目录、时间采样等注入消息。前缀缓存按「从 token 0 开始的最长公共前缀」命中，所以跨会话时这些注入块（实测一次约 2.5 万字符）永远接不上缓存。开启后这三类起始上下文排到用户消息之前，就能落进同一段可复用前缀。

- 代价是模型看到的顺序变了（用户消息不再紧跟 system），会话记录里这些注入消息也会排在用户消息之前。
- 只有 `agent-instructions`、`runtime-context`、`skill-catalog` 三类前移（名单在 `LEADING_CONTEXT_KINDS`，要纳入别的 kind 只能在那里加名字）。`time-context` 刻意不动：每轮重新采样，前移只会把截断点提前、把时间戳放到它所描述的那条消息之前，没有缓存收益；用户消息、`/技能名` 注入的技能正文（`skill-invocation`）与运行期通知（子代理完成、压缩检查点、agent-message 等）同样保持宿主顺序——宿主刻意把技能正文放在所有注入之后、贴着模型回答。
- 没有用户消息的批次（工具续跑的那一步）不前移，顺序保持原样。
- 注入块之间按**固定顺序**排列：工作区指令 → 技能目录 → 运行时快照（同类内保持宿主顺序），用户消息内部也保持原顺序。
- 只影响**新提交到会话记录**的消息批次；已经写进历史的顺序不会重排，所以切换开关后旧会话的前缀不变。

### 用户 /技能名 注入去重（injectDuplicateSkills）

模型已经用 `skill` 工具加载过某个技能后，如果消息里又写了 `/技能名`，宿主的用户手势会再注入一整份同样的正文。开启后重复的那一份不再追加：

- 只去掉重复的那一份：模型已经能看到同一份正文时跳过；历史里没有（例如已被上下文压缩掉）就照常注入，不会少指令。
- 只管用户 `/技能名` 手势注入；`skill` 工具那一路由下一个开关控制。
- 与 `channels` 按来源关闭互不冲突，可以同时使用。
- 旧状态里的 `dedupeSkillInjection: true` 读入时按相反语义迁移成 `injectDuplicateSkills: false`。

### skill 工具结果去重（dedupeSkillToolResults）
模型调用 `skill` 工具时，如果同一份正文已经在可见历史里（例如用户刚才用 `/技能名` 注入过），工具结果只回一行「已加载，参考上文」的提示，不再重复整份正文：

- 判定同样看「将要发送的历史」（`deriveMessages`），被压缩掉之后重新加载仍拿完整正文。
- 只替换正文，不动技能定义、工具 schema 与工具名；技能未知或加载失败时原样报错。
- 实现上监听宿主的 `tools/post-execute`，只在「结果被接受、正文未被别的插件改写」时替换正文；**不碰工具注册**（在 agent 作用域重注册同名 `skill` 会让宿主判定技能工具不可见，连技能目录一起消失）。拿不到可见历史、结果是错误或判定抛错时保持宿主原样。

### 已读工作区指令去重（dedupeReadInstructions）

宿主的 `agent-instructions` 会在文件触碰（read/write/edit）后，把被触碰文件目录链上的 `AGENTS.md` 以「Additional instructions from」再注入一次。模型刚用 `read` 完整读过同一份全文时，这次注入就是纯重复。开启后：

- 只删 `Additional instructions from:` 这一种 section，且要求「路径 + 内容摘要」都一致：read 之后文件被改过时摘要不同，注入保留——旧 read 已过时，不能吞掉新指令。
- 文件的更新通知（`Updated instructions from:`）与删除通知（`Instructions removed:`）永远保留。
- 「完整读取」= read 从第 1 行读到最后一行、没有行内截断；用 offset/limit 只读了一段不算。
- 记录只在本进程内、按会话保存；重启桌面或恢复会话后需要重新读过才生效。只作用于根会话（子代理自己的 read 不记录，因为它的结果不在父会话历史里）。

### 调整 ask_user_question 超时时间（askUserTimeout）

宿主的 `ask_user_question` 默认是阻塞等待，但它的卡片不带调用 id：连接断开时空闲重连，请求会被网关重新投递成一张**新卡片**，而断开那一刻已提交、尚未送达的回答会静默丢失——这就是「第一次回答无效、过一会儿又问一次」。

本项改写它的等待行为。实现是**在会话作用域注册一份同名工具**遮住宿主那份（DSH 工具注册表的既定语义：作用域注册遮蔽全局同名），所以不需要改 agent preset、不写 profile patch，新模式/新会话自动跟随。开关表示「本插件是否接管等待」，下方的秒数框决定接管后等多久：

- **开关开启 + 秒数留空**：`askUserTimeout: -1`，工具用 `ask({ wait: { callId } })` 无限期等待，不会超时。
- **开关开启 + 填 N 秒**：`askUserTimeout: N`，工具用 `askTimed` 等待 N 秒；到点返回 `pending`（**不是跳过**——AI 继续做别的事，问题仍可回答，之后的回答会作为一条消息补进会话）。
- 两种形态都走本插件的同名工具，卡片都带调用 id：断线重连后还是同一张卡（草稿保留）、没有通道时提交会报错而不是静默丢失、工具调用行也能重新打开面板。
- **开关关闭**：不介入，保持宿主默认行为；秒数框随之禁用（不在接管状态时秒数不生效）。

该档位把 `ask_user_question` 设为「延迟」时，改写与占位**合并成一份注册**：描述仍是「【延迟】摘要 + 骨架参数」（延迟省下的说明文本不会被还原），执行与输出换成改写版，经 `tool_search` 加载后照常按设定的等待时间执行。

安全阀：插件在注册遮蔽之前先读取**宿主官方定义**，把参数结构（参数名/类型/required，忽略说明文本）与内置基线比对。结构不一致（上游改了调用契约）时整项自动停用——控件禁用并显示提示，不会按旧参数强行改写。工具名与参数 schema 始终来自官方定义，只替换执行逻辑。校验通过时面板不显示状态行；没有活会话、或当前档位把该工具延迟加载时只给一句中性提示，不禁用控件。

去掉该字段（或设为非法值）即回到「不介入」，没有需要清理的落盘状态。

### 输出截断后自动续轮（autoContinueOnMaxTokens）

宿主在一轮回答因达到输出 token 上限而截断时，只在对话里留一行提示「发送继续可让模型接着输出」，然后停下来等人手动发消息。开启本项后，插件代替用户自动续一轮，模型接着输出，不用手动发「继续」。

- **防死循环**：按会话记「连续因超长退出」的次数——第 1、2 次超长自动续轮，**连续第 3 次超长就停下**，不再自动续。中间任何一次不是因为超长而结束（正常答完、失败、被中断等）都会把计数清零，下次超长重新从 1 计。
- 续轮以本插件自己的消息来源发送，不冒充人类输入；正文就是「继续」。
- **已排队的输入优先**：轮次结束时已经有排队的下一轮输入（你先发了下一条消息，或别的插件排了下一轮），就不再追加续轮，那一轮照常进行。
- 计数只在本进程内、按会话保存；重启桌面或恢复会话后重新计。关闭本项或该会话未套档位时也会清掉计数。
- 只作用于当前档位的根会话，子代理不套用。
- 判定依据是宿主 `session/event` 里的 `turn/end` 事件、且结束原因为 `max-tokens`；宿主改了这个契约会静默不续（不会误续）。

## 数据

`~/.dsh/session-context-config.json`（`DSH_HOME` 存在时以其为准）：

```json
{
  "version": 4,
  "lastUsedId": "none",
  "lastUsedByWorkspace": { "<规范化工作区路径>": "lean" },
  "profiles": [{ "id": "lean", "baseline": { "contract": true, "..." : "..." }, "...": "..." }],
  "sessions": { "<sessionId>": "lean" },
  "baseline": { "contract": true, "requestDiscipline": true, "toolOutputDiscipline": true, "contextBudget": true, "cardReceipt": true, "untrustedFiles": true, "custom": false, "customText": "" }
}
```

`profiles[].baseline` 是档位级附加规则。顶层 `baseline` 只保留为**兜底**：子代理沿 `parentSession` 找不到根档位时用它；面板不再编辑顶层值。旧状态只有顶层 `baseline` 的，加载时复制到每个缺 `baseline` 的档位（只做结构迁移，不替换值）。

`sessions` 是**一次性恢复记录**：写入后用于重开旧会话时恢复档位；`none` 表示“不处理”。映射有界保留最近 500 条；被淘汰的会话重开时不再自动套档位（非新会话且无记录 → 显式「不处理」，由用户在 chip 上重新选择）。

`lastUsedByWorkspace` 是**每个工作区的默认档位**：键是会话头 `cwd` 规范化后的绝对路径（Windows 统一小写，分隔符差异归一），值是档位 id 或 `none`。空白新会话按它取默认档位，一个工作区的选择不影响其它工作区；没有记录的工作区按「不处理」起步，在该工作区任一会话的 chip 上选一次档位即记住。映射有界保留最近 200 条。顶层 `lastUsedId` 只保留为**拿不到 cwd 时的兜底**（以及旧状态兼容）。

`profiles` 是**用户配置**；`DEFAULT_PROFILES` 是插件自带的通用模板，只用于首次安装与新建下拉。两者是分开的：更新插件、重新安装 bundle、甚至升级包版本，都不会改写 `profiles`；v2/v3 旧状态迁移只做结构转换，不替换任何档位的名称、组、提示词、开关或 `baseline`，也不会把 `chat` / `lite` / `zen` 自动注入旧状态。要使用这些模板，请在配置页「+ 新建档位」的悬停下拉里选。

版本 2/3 读入时自动迁移到 4：`prompt.mode` 的 `inherit` → `override:false`，`replace`/`complete` → `override:true`（文本保留；complete 的整段独占语义已移除），`sections` 默认空，`baseline.inCompletePrompt` 丢弃。人设从单个 `prompt.{enabled,override,text}` 扩成 `prompt.prefix` / `prompt.suffix` 两个槽位时，旧扁平字段整体迁到 `prefix`，`suffix` 默认 `{enabled:true, override:false, text:''}`（沿用部署）。v3→v4 只补新字段与结构，不替换已有档位的值。

改名前这份文件叫 `context-profile.json`。首次启动会读旧文件、写新文件，然后把旧文件改名成 `context-profile.json.migrated`；已有档位与会话记录不会丢。要回滚旧版本，把 `.migrated` 改回原名即可。

## 接口

| 路由 | 用途 |
|---|---|
| `GET/POST /session-context-config/api/state` | 读快照 / 保存档位（`sections[].text` 与 `contexts[].text` 是实际注入正文，`defaults` 是当前插件版本的内置预设模板，`channelsByProfile` 是按档位分组的两条已知通道最新正文，`observedChannelsByProfile` 是按档位分组的注入消息清单；`tools[].source` 带来源标注，`sources` 是解析诊断计数） |
| `GET /session-context-config/api/session?id=` | 某会话的逐工具状态（开启 / 延迟 / 关闭 / 已取定义） |
| `POST /session-context-config/api/session` | 为某会话选定档位（`none` = 不处理） |
| `GET /session-context-config/api/preview?id=&profile=` | 干跑：某档位在该会话下的注入/延迟/隐藏清单 |
| `GET /session-context-config/api/assemble?id=` | 干跑一次装配，返回占位后的 schema、字符总数，以及 `refreshContext` 复核后的上下文名单 |
| `POST /session-context-config/api/translate` | 按需翻译一段工具描述（`{text}` → `{ok, zh}`），文本 key 命中缓存直接返回；仅供面板显示 |

全部先过宿主 connection 信任栅栏（Host/Origin/浏览器会话认证，与官方 open-in-app 路由同款；宿主无该服务时回退回环 Host 校验）；POST 只接受 application/json。

## 已知限制

- 档位只减不增：不能给会话加工具。
- fork 的来源是**推断**出来的（宿主 fork 不写来源 id，只能靠日志前缀指纹认亲）：来源会话的日志已被清理/迁移失败、超出回查范围（最多 6 条、600ms），或继承前缀短于 3 个事件（不认亲，避免同毫秒创建的无关会话撞指纹）时认不出来，此时 fork 记「不处理」，需要手动在 chip 上选一次；chip 会明确显示「不处理 / 未套用」，不会冒充成某个生效中的档位。
- 占位保留每个参数的名称与类型（说明/示例/默认值已剥）；跳过 `tool_search` 直接调用时缺的是参数语义说明，不是类型，布尔/数字仍按正确类型传。
- 占位摘要只取描述首句：工具的首句若不是用途陈述（如上游 `exit_plan_mode` 的「Use only in plan mode.」），占位就说不清功能，只能靠工具名辨认；原文改不了，本插件不加特判。
- MCP 业务工具若在会话内未激活（连接器的 `session_tools` 那层），加载 schema 也不等于激活。
- 同模式不同档位的会话不共享前缀缓存。
- 系统段的顺序由宿主 `order` 固定，本面板只能包含/排除，不能改先后。
- 系统段开关是档位级，只作用于根会话；附加规则也按档位，子代理沿 `parentSession` 跟随所属根会话的档位；解析不到根档位时用顶层 `baseline` 兜底。
- 运行时上下文/系统段的名字由一次干跑装配动态发现：**当前没出现、也没被关掉的空条件段不会占行**；需要提前配置一个尚未触发的条件段时，先让它在会话里出现一次。
- 自动发现清单的 kind 开关是档位级；关闭 `subagent-settled` / `compact-checkpoint` / `runtime-context` 这类运行期消息会让对应插件收不到自己的通知，只在明确知道作用时关。
- 工作区指令只能整组关：宿主已把同一批 AGENTS.md/CLAUDE.md 拼成一条 `<system-reminder>`，无法按文件过滤；要排除某类文件名只能在部署级配 `instructionFileCandidates` / `maxBytes`。
- Lite / Zen 是精简运行时就绪档：`read/write/edit/read_image` + `grep/glob` + `pwsh/job_*` 直接可见，搜索组关闭、只用工具级「开启」点名 `grep` / `glob`（组级开启会顺带放开组内其它搜索工具）；`present` 从交互组提回，`ask_user_question` / `todo_write` 有意不给；Lite 保留 `skill`、技能目录与工作区指令，MCP 与第三方延迟；Zen 连 MCP 与第三方一起关闭（`tool_search` 随之隐藏），不注入工作区指令与技能目录。两者都保留沙箱与审批说明，跳过身份、源码、Web 段。
- 新建下拉的预设来自 `/api/state` 的 `defaults`（当前插件版本），不是 state 里的已安装档位；复制结果是 `custom-*` 新档位，保存前只存在于面板草稿，不会改当前会话或已安装状态。

## 开发文档

- `AGENTS.md`：给编码代理的项目说明——根文档是构建/安装、全局危险区、跨模块约定与模块索引，`src/host/AGENTS.md` 与 `src/client/AGENTS.md` 分别是 Host 机制与 Client 面板的坑与流程；发版纪律在 `AGENTS.md` 的「发版」节。
- `docs/dsh-web-ui.md`：DSH Web UI 的设计 token、控件几何、槽位接入与验证配方——改界面先读它。
- `scripts/smoke.mjs`：`pnpm build && node scripts/smoke.mjs`，在 happy-dom 里渲染配置面板与两个 chip 并断言结构（依赖来自本项目 devDependencies）。
