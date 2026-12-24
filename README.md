# 上下文档位（@jia-tools/dsh-session-context-config）

为每个会话选择注入哪些**工具**与哪份**系统提示词**。

安装后：

- 侧边栏出现「上下文档位」入口，用来打开配置面板；
- 插件列表里这一行叫「会话上下文配置」；
- 新会话输入区与已开始会话的头部各有一个档位 chip，点开即可切换。

配置以「档位」为单位：一个档位保存一组工具开关、系统提示词、运行时上下文与附加规则。新会话创建时按**所在工作区**最近选择的档位套用；已开始的会话不会自动跟随配置改动，只在 chip 上确认切换时才重算。

## 安装

要求 DSH `>=0.2.2-rc.1 <0.4.0`。

桌面端 / Web：在「插件」页安装 `@jia-tools/dsh-session-context-config`，并确认该行已启用。

命令行：

```sh
dsh plugin --profile <profile> add @jia-tools/dsh-session-context-config
```

首次安装后不会自动套用任何档位：先在 chip 上选一次；之后该工作区的新会话会按它套用。已开始的会话需要在 chip 上手动切换。

## 快速上手

1. 侧栏打开「上下文档位」。
2. 在顶部页签选择档位（内置 6 个，见下文），或点「+ 新建档位」。
3. 在「工具目录」里按组 / server / 工具调状态；在「系统提示词」与「运行时上下文快照」里逐段开关；需要时再改人设与附加规则。
4. 点右下角「保存」写入配置。
5. 回到对话：新会话输入区的 chip 选择档位；已开始的会话在头部 chip 里切换，确认「工具表整体替换」后生效。

面板上的修改都是草稿：点「保存」才落盘，「重新读取」会丢弃未保存的改动。别处的快照更新（例如在 chip 上切档位）不会覆盖有未保存改动的草稿。

## 档位模型

档位持有三层工具状态表（组 → MCP server → 单个工具），外加提示词、上下文与段开关：

```js
{
  groups:  { mcp: 'defer', platform: 'off' },               // 四态：force / off / defer / on
  servers: { 'server-a': 'defer', 'server-b': 'off' },      // 四态，MCP 专有，离线也保留
  tools:   { grep: 'force', glob: 'off' },                  // 四态
  prompt: {                                                 // 部署人设两个槽位，各自独立
    prefix: { enabled: true, override: false, text: '' },   // order 0，身份声明之后
    suffix: { enabled: true, override: false, text: '' },   // order 10200，提示词最末
  },
  contexts: { 'harness:source': false },                    // 运行时上下文：只记关掉的项
  sections: { 'harness:source': false },                    // system 段：只记关掉的项
  baseline: { contract: true, requestDiscipline: true, toolOutputDiscipline: true, contextBudget: true, cardReceipt: true, untrustedFiles: true, custom: false, customText: '' },
  channels: { timeContext: 'off' },                         // 可选：注入通道开关表，off=拦截 / on=已决策放行
  autoBlockNewChannels: false,                              // 可选：新发现的注入类型是否默认拦截
  injectDuplicateSkills: true,                              // 可选：是否注入重复触发的技能正文
  injectedFirst: false,                                     // 可选：注入消息是否排到用户消息之前
  dedupeSkillToolResults: false,                            // 可选：skill 工具结果去重
  dedupeReadInstructions: false,                            // 可选：已读工作区指令去重
  askUserTimeout: -1,                                       // 可选：-1 不设期限，N = N 秒后返回 pending
  autoContinueOnMaxTokens: false,                           // 可选：输出截断后自动续轮
  repairToolArgumentQuotes: false,                          // 可选：工具调用参数闭合双引号错位自动修复
  windowsPathNote: true,                                    // 可选：交付物段是否追加 Windows 路径说明（默认添加，仅 Windows 生效）
}
```

`groups` / `servers` / `tools` 的取值是四态：`force`（面板「开启」）、`off`（关闭）、`defer`（延迟）、`on`（默认）。`on` 是默认值、不落盘，状态表里只记与默认不同的项。

四态按固定顺序逐条判定，命中即停（下面是唯一的优先级来源）：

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

- 「默认」不带优先级、也不落盘：它跟随上一层，组是延迟就延迟、组是关闭就关闭。要让某个工具在延迟 / 关闭的组里仍然注入，必须选「开启」——工具级「开启」压过组与 server 的关闭 / 延迟。
- 组被关闭时子项记录原样保留，组重新打开即恢复。
- 档位只减不增：本插件不能给会话加工具。
- **宿主保留名不参与判定**：PTC 程序入口（`run_code`）宿主禁止注册、禁止遮蔽、`restrict` 也不能点名，档位物理上关不掉，终态恒为「开启」，面板把它显示成只读行。讲它用法的 `tools:ptc-only` / `tools:sdk` 引导段因此始终随它保留——工具在请求里，说明也在。

## 延迟加载

「延迟」不删除工具，而是在 `tools` 数组里保留一份瘦身定义：

- 名字 + 描述首句（不超过约 50 token 时整句保留，更长就在子句或词边界截断并加 `…`）+ **参数名与类型骨架**；
- 说明、示例、默认值、标题被剥掉；超过 8 个取值的枚举也会去掉；
- 完整定义由 `tool_search` 以工具结果追加进历史。加载动作不改动 `tools` 数组，因此不打断前缀缓存。

占位本身要带 `【延迟】` 标记和「完整参数用 tool_search」提示，这行字也要花 token，所以只对**真能省**的工具启用：完整定义本来就短的工具（一句话描述、参数没有说明，例如 `job_list`、`schedule_view`）套上标记反而更长，甚至只省一两个 token——这类工具按完整定义原样注入，面板的体量标签也不画「省到多少」的箭头。要让它省下来，写工具时把用途写在首句、参数规则写在参数说明里（剥掉的说明越多，延迟省得越多）。

`tool_search` 是延迟机制的基础设施，不由档位配置：只要还有别的延迟工具，它就自动完整注入；一个延迟工具都没有时自动隐藏。它只返回定义，不执行工具。

`profile.summaries` 仍兼容：组 / server 的手写摘要优先于工具描述首句，但面板不再提供编辑入口。

面板的工具行在名字右侧显示状态标签（开启 / 延迟 / 关闭；被组或 server 改写时悬停可看本行选择）和体量标签（`约 N token`，延迟生效时写成 `约 N → M token`；占位不省的工具只写 `约 N token`，悬停说明它按完整定义注入）。名字下方一行写来源：插件的本地化标题或包短名，MCP 工具写 `MCP · <server>`；悬停可看完整包名与判定依据。显示「未识别」表示证据不足，不猜。

## 内置预设

插件自带 6 个通用预设，用于首次初始化与新建档位：直接点「+ 新建档位」= 全启用模板（附加规则仍默认关闭）；悬停按钮出现下拉，选中某个预设复制成 `custom-*` 新档位。它们不是已安装配置的副本——更新插件不会改写你的档位，只有首次安装（没有状态文件）才会以它们初始化。

| 预设 | 说明 |
|---|---|
| Full | 常用读写、搜索、技能入口与平台工具直接加载，其余能力按需延迟；行为增强、附加规则与自定义寄语全开。 |
| Standard | 在 Full 基础上隐藏调度与插件开发，其余同 Full。 |
| Balanced | 在 Standard 基础上隐藏协作与编排、精简子代理上下文，其余同 Standard。 |
| Lite | 文件、搜索与 skill 入口直接加载，其余能力按需延迟（含 Web、终端、MCP）；关闭平台、插件开发、调度与协作编排类能力；Lite 人设，附加规则全关。 |
| Zen | 仅文件与搜索直接加载，终端、交互与目标按需延迟；其余工具关闭，不注入可经命令行获取的环境信息；保留文件链接格式说明并默认拦截新注入类型；Lite 人设，附加规则全关。 |
| Chat | 关闭全部工具与注入（宿主保留的 `run_code` 入口除外），关闭人设与附加规则，默认拦截新注入类型。 |

- **直接加载与延迟**：六个非 Chat 预设都把终端（`pwsh` 等）设为延迟，按需经 `tool_search` 取回完整定义；交互、目标、MCP 与第三方等同样按需延迟。Full / Standard / Balanced 覆盖其余能力；Lite 关闭平台、插件开发、调度、CUA 与协作编排；Zen 再关闭 MCP、第三方、技能与平台。
- **内置 Web 工具**：`web_search` / `web_fetch` 在 MCP 未关闭的档位（Full / Standard / Balanced / Lite）与 MCP 中的等效工具一起延迟；Zen / Chat 的 MCP 关闭，两者随之隐藏。`apply_patch` 随 `files` 组默认开启。
- **人设与附加规则**：Full / Standard / Balanced 沿用部署人设，六段附加规则与自定义寄语全开；Lite / Zen 前置使用精简版 `LITE_PROMPT`（首句沿用宿主默认人设 `You are a coding agent powered by the {{model}} model.`，规则只留宿主工具提示未覆盖的内容：shell 列目录与运行命令（不用于枚举文件或搜内容）、回答简洁与长任务放后台），后缘关闭，附加规则全关；Chat 双槽位与附加规则全关。
- **上下文与注入**：六档统一关闭 `harness:source` 与 `app:web-surface`。除 Chat 外保留 `sandbox:policy`、`approval:policy`（按会话动态生成当前策略说明；完全权限下说明不限制修改、审批自动拒绝，是模型判断边界的唯一来源）。Lite 打开环境事实（platform / shell / git）；Zen / Chat 关闭环境事实与 workspace-mods 扩展上下文——Zen 的设计原则是**可经命令行获取、又非所有任务必需的信息不默认注入**。Zen 保留 `ui:deliverable-file-references` 段，在 `present` 不可用时仍提供 Markdown 链接格式说明（Windows 路径尤其需要）。
- **行为增强**：Full / Standard / Balanced / Lite / Zen 默认开启注入消息前置、两类技能正文去重、已读工作区指令去重、输出截断自动续轮、工具参数引号错位修复与问询永不超时；Chat 保持宿主默认。Zen / Chat 默认拦截新发现的注入类型（`channels` 里已记录的 `on` 项作为白名单）。
- **CUA 与保留名**：Computer Use 的 `cua` 与 `cua_run_code` 同属独立的 `cua` 组——Full / Standard / Balanced 延迟，Lite / Zen / Chat 关闭。`run_code` 是宿主保留名，任何档位都关不掉、延迟不掉；讲它用法的 `tools:ptc-only` / `tools:sdk` 引导段同理保留。
- **新建档位**：两种入口都只改面板草稿，保存前不写状态文件，也不会切换当前会话的档位。
- **档位顺序**：页签行右侧的「左移 / 右移」把**当前激活的档位**在页签里挪一位（首位不能左移、末位不能右移）。这个顺序就是状态文件里 `profiles` 的数组顺序，页签、新会话 chip 与会话头部弹层都按它排列。调整只改草稿，点「保存」才落盘，「重新读取」会丢弃。

## 配置面板

面板按「最终请求里的消息」分卡：`DSH 默认行为`、`系统提示词`、`运行时上下文快照`、`工作区指令`、`时间采样`、`其他注入消息（自动发现）`，下面是「工具目录」。后五张消息卡的角色由卡片右上角的 `role: developer` / `role: user` 标签表达。

每张卡都能点卡头收起 / 展开（标题前的箭头 `▸` 折叠、展开后转成朝下），下面的工具组卡片同样如此（收起后只留组名、工具数与组状态，组状态照常可切换）。折叠状态与「显示自动注入的条目」开关都只记在浏览器本地（localStorage），**不写档位文件**，换机器或清缓存后回到默认（全部展开、自动条目显示）。

体量一律按**估算 token** 显示（汉字 / 全角约 1.5 字符一个 token，拉丁与代码按 0.28 token/字符），是给人比较体量的量级估算，不是计费值。

### 工具目录

按组 → MCP server → 工具三层配置，四态与判定顺序见「档位模型」。工具目录是当前宿主所有 agent 预设（preset）的并集，所以某个工具即使不在当前会话的预设里也会列出来。少数按会话放行的工具（如团队任务板的 `team_task_*`、Web 工具、计划模式的 `exit_plan_mode`）不在任何 preset 的静态工具表里，目录会从宿主的全局视图、当前活跃会话与随包发布的静态定义一并补齐；CUA 的 `cua` / `cua_run_code` 同样由随包静态定义按预设补齐（否则没有 live `ptc` Agent 时看不到 `cua`）。`run_code` 归「其他」组；`cua` / `cua_run_code` 归独立的 `cua`（Computer Use）组。

`run_code` 是**宿主的保留名**：宿主禁止注册 / 遮蔽它，也禁止把它写进工具限制里，所以档位动不了它——面板里它是一行**只读**（开关禁用，行下写明「PTC 程序入口，由预设决定，不可在此关闭」），状态恒为开启。要限制 PTC 的能力，请关掉程序能调用的那些工具。

`cua_run_code` 没有保留名约束，正常情况下随 `cua` 组延迟或关闭；`cua` 组同时覆盖 `ptc` 预设的 `cua` 与程序入口 `cua_run_code`，所以组级「关闭」会把两套预设里的 CUA 一起收回。它由 CUA 通过 `include()` 并进每个 agent 的作用域，宿主不允许同作用域再 `register` 一个同名占位（会报「同一作用域有多个定义」并回滚）；所以本插件正常走宿主的执行宿主视图（`ctx.tools.setHosts`）：在模型声明、查找与执行取定义时返回占位或隐藏，不往 agent 作用域注册同名定义。若组合里启用了执行主机切换插件 `tool-exec-host`，该视图槽位已被它占用，本插件自动降级回旧的注册 / 限制方式：普通全局 / preset 工具照常生效，但由 agent 作用域 `include()` 提供的工具（如 `cua_run_code`）无法延迟或关闭——面板顶部会出「工具状态拦截已降级」说明，这些工具行标为只读并在行下写明原因。卸载 `tool-exec-host` 后自动恢复宿主视图。

工具引导段（`tool:*`）、MCP 服务器指令段（`mcp:<server>` / `mcp:<server>:tools`），以及描述某一族工具的段（`team:policy`、`mcp-resource-servers`、`browser-use:stagehand-native`、`computer-use:dsh-cua`、`computer-use:cua-driver-native`、`tools:ptc-only` / `tools:sdk`）不单独配置：它们强绑定成员工具的终态（全关闭才移除，延迟不算关闭），由插件自动显示或移除。这些段在「系统提示词」卡里以**只读行**列出，行下可展开「因 tool 注入」明细，逐项看到绑定了哪些工具、各自当前是开启/延迟/关闭，以及本段最终注不注入。`team:policy` 尤其需要这条——它的正文由宿主按「本会话是否开启 Agent Teams」决定、不看工具是否可见，所以协作组关闭时由本插件裁掉，避免模型照着它去调已被隐藏的 `team_task_*`。

`ui:deliverable-file-references` **不绑工具**：它一半是文件链接格式规则（`present` 关掉后仍有用），仍由你单独开关。计划模式的 `plan:policy` / `plan:status` 是规则声明（限制在宿主侧执行），随 `exit_plan_mode` 工具的终态自动注入或移除，不单独配置。

### DSH 默认行为（八个改写开关）

这里的开关语义与其它卡相反：**开启 = 本插件介入，关闭 = 宿主原样**。根会话按自己的档位生效，显式指派的子代理按指派档位生效，开启继承后未指派子代理沿用根档位；其中「输出截断后自动续轮」仍是根专属（子代理含显式指派与继承都不自动续轮）。

| 开关 | 档位字段（默认值） | 开启后 |
|---|---|---|
| 子代理继承当前档位 | `inheritSubagents`（`false`） | 未显式指派的子代理在创建、恢复、解除指派和每轮开始时沿用根档位（保护协议工具、`workspace-mods` 身份/档位上下文与预设人设；不继承自动续轮、提问超时与自动拦截新注入类型；其余行为开关与已读指令去重等随根档位继承） |
| 注入消息前置 | `injectedFirst`（`false`） | 工作区指令、运行时快照、技能目录三类起始上下文排到用户消息之前 |
| 用户 /技能名 注入去重 | `injectDuplicateSkills`（`true`，语义相反） | 同一份技能正文已在可见历史里时，跳过 `/技能名` 的重复注入 |
| skill 工具结果去重 | `dedupeSkillToolResults`（`false`） | `skill` 工具结果的同正文已在可见历史里时，只回一行「已加载」 |
| 已读工作区指令去重 | `dedupeReadInstructions`（`false`） | 模型用 `read` 整份读过的 AGENTS.md 再被注入 `Additional instructions from:` 时跳过（含长行/大小上限截断；根会话与已指派或继承档位的子代理按各自会话生效） |
| 调整 ask_user_question 超时时间 | `askUserTimeout`（未设置 = 不介入）+ `askUserTimeoutMode`（`pending`） | 接管等待：秒数留空 = 不设期限；填 N = N 秒后按模式落地——`pending` 返回 pending、问题仍可回答；`auto` 按推荐项结算、问题出队 |
| 输出截断后自动续轮 | `autoContinueOnMaxTokens`（`false`） | 因输出 token 上限截断时自动发「继续」，连续 3 次超长就停 |
| 工具参数引号错位修复 | `repairToolArgumentQuotes`（`false`） | 模型把闭合双引号提前落在末尾内容字符之前时（如 `"pwsh-…e"1`），在请求交给工具执行前把引号挪回字符串末尾（`"pwsh-…e1"`）；修不成合法 JSON 对象就保持宿主原样，仍按失败重试或报错 |

`injectDuplicateSkills` 的值与开关相反：`true` = 宿主默认（注入），`false` = 去重开启。

#### 注入消息前置

宿主默认把用户消息放在第一位，随后追加注入消息。开启后只前移三类起始上下文，按固定顺序排列：工作区指令 → 技能目录 → 运行时快照（同类内保持宿主顺序），用户消息内部也保持原顺序。

- 时间采样（每轮重新采样，前移没有缓存收益）、`/技能名` 的技能正文与运行期通知保持宿主顺序；没有用户消息的批次（工具续跑）不前移。
- 只影响新提交到会话记录的消息批次；已经写进历史的顺序不会重排。
- 代价是模型看到的顺序变了：用户消息不再紧跟 system，会话记录里注入消息也会排在用户消息之前。

#### 用户 /技能名 注入去重

模型已经用 `skill` 工具加载过某个技能后，消息里再写 `/技能名`，宿主的用户手势会再注入一整份同样的正文。开启后重复的那一份不再追加：

- 只去掉重复的那一份：历史里已看不到同一份正文（例如被压缩掉）就照常注入，不会少指令。
- 只管用户 `/技能名` 手势注入；`skill` 工具那一路由下一个开关控制。
- 与按来源关闭通道互不冲突，可以同时使用。

#### skill 工具结果去重

模型调用 `skill` 工具时，如果同一份正文已经在可见历史里，工具结果只回一行「已加载，参考上文」的提示，不再重复整份正文：

- 判定同样看「将要发送的历史」，被压缩掉之后重新加载仍拿完整正文。
- 只替换正文，不动技能定义、工具 schema 与工具名；技能未知或加载失败时原样报错。
- 拿不到可见历史、结果是错误或判定抛错时保持宿主原样，宁可重复。

#### 已读工作区指令去重

宿主的 `agent-instructions` 会在文件触碰（read/write/edit）后，把被触碰文件目录链上的 `AGENTS.md` 以「Additional instructions from」再注入一次。模型刚用 `read` 整份读过同一份全文时，这次注入就是纯重复。开启后：

- 只删 `Additional instructions from:` 这一种 section，且要求「路径 + read 可见内容指纹」一致：read 之后文件被改过时内容不同，注入保留——旧 read 已过时，不能吞掉新指令。
- 文件更新通知（`Updated instructions from:`）与删除通知（`Instructions removed:`）永远保留。
- 「整份读取」= `read` 从第 1 行开始读、且没有用 `limit` 显式限制到总行数以内；`offset` 不是 1、或显式 `limit` 小于总行数只读一段的不算。
- `read` 把超长行截断（行尾有 `... (line truncated to N chars)` 标记）时不视为没读完：比对时按同一上限重渲染注入正文再比指纹。
- 文件超过 `read` 的大小或行数上限、只返回了前段（`Output capped` / `Showing lines 1-x of y`）时，按已读前段比对，并要求注入正文总行数仍等于读取时的总行数（未读尾部增删行会保留注入）。`read` 结果自带续读提示；这类被剪掉的注入不会补发未读尾部（需要后续行时按提示续读）；指纹看不出被截掉的行尾或未读尾部只改内容不改行数的改动。
- 记录只在本进程内、按会话保存；重启桌面或恢复会话后需要重新读过才生效。根会话与有有效显式指派的子代理各自记录本会话的 read（未指派子代理不记录也不剪）；PTC 程序里的嵌套 read 不记录。剪枝还要求那次读取仍在会话可见面里——压缩把 read 结果移出上下文后，同一份内容会重新注入。

#### 调整 ask_user_question 超时时间

宿主的 `ask_user_question` 工具由宿主装配。本项接管它的等待行为，接管后卡片带调用 id：

- 开关开启 + 秒数留空：`askUserTimeout: -1`，无限期等待，不会超时。
- 开关开启 + 填 N 秒：N 秒后按**超时后的处理**落地（见下）。
- 开关关闭：不介入，保持宿主默认行为；秒数框禁用，秒数不生效。
- 断线重连后仍是同一张卡（草稿保留）、提交失败可见、工具调用行也能重新打开面板。

**超时后的处理有两种**（`askUserTimeoutMode`），区别是模型被告知的结论、以及问题在界面上还留不留：

| 取值 | 面板文案 | 界面与模型 |
|---|---|---|
| `pending`（缺省） | 等待用户 | 超时只结束这一回合的等待：问题**留在界面上仍可回答**，模型收到 `pending` 并被告知「用户之后可能回答，答案会作为一条消息补进会话」——它据此继续做别的或停下 |
| `auto` | 采用推荐项 | 超时按题目**自己给出的推荐**直接结算：每题取标注 `Recommended` / `推荐` 的选项，没标则取第一项（沿用宿主约定：推荐项放第一位），结果里以 `[auto]` 开头写明「这是自动采用的、不是用户的回答」。这个结果是答案批次，问题**随即从界面消失、之后不能再回答**，模型照此继续 |

自动采用的标记写在答案的 `custom` 里：宿主答案条目的 schema 是 `additionalProperties: false`，没有第二个字段能承载「这不是用户回答」的说明，所以工具描述里也声明了这个约定，模型才知道 `[auto]` 的含义。没有候选选项的题（纯自由文本题）无法推荐，会如实回一条 `[auto] … unanswered`，不假装用户作答。两种模式互斥，且只在「填了秒数」时出现——留空 = 永不超时，没有超时后可言。

该档位把 `ask_user_question` 设为「延迟」时，改写与占位合并成一份注册：描述仍是【延迟】摘要，参数只留骨架，执行与输出换成改写版，经 `tool_search` 加载后照常按设定的等待时间执行。

**工具声明会补一个 `timeout` 参数**（宿主 timed 形态的唯一标记）：宿主的提问投影按「请求头里这个工具的参数里有没有 `timeout`」判定该会话的 ask 是不是 timed，不是 timed 的调用压根不进「可回答」投影（既没有等待期间的卡片，超时后的 pending 也没处可回答——问题事实上丢了）。这个参数只用于声明，模型不用填、填了也不生效——等待时长始终以档位配置为准。延迟形态的占位参数骨架里同样保留它。

安全阀：插件在注册遮蔽之前先读取**宿主官方定义**，把参数结构（参数名 / 类型 / required，忽略说明文本）与内置基线比对。结构不一致（上游改了调用契约）时整项自动停用——控件禁用并显示提示，不会按旧参数强行改写。基线有 legacy（无 `timeout`）与 timed（带可选 `timeout`）两种，宿主的官方行配成任一种都算一致；真结构性变化才会停用。工具名与参数 schema 始终来自官方定义，只替换执行逻辑。校验通过时面板不显示状态行；没有活会话、或当前档位把该工具延迟加载时只给一句中性提示，不禁用控件。

去掉该字段（或设为非法值）即回到「不介入」，没有需要清理的落盘状态。

#### 输出截断后自动续轮

一轮回答因达到输出 token 上限而截断时，宿主默认停在提示行等人手动发「继续」。开启本项后，插件代替用户自动续一轮。

- **防死循环**：按会话记「连续因超长退出」的次数——第 1、2 次超长自动续轮，**连续第 3 次超长就停下**。中间任何一次不是因为超长而结束（正常答完、失败、被中断等）都会把计数清零。
- 续轮以本插件自己的消息来源发送，不冒充人类输入；正文就是「继续」。
- **已排队的输入优先**：轮次结束时已有排队的下一轮输入，就不再追加续轮，那一轮照常进行。
- 计数只在本进程内、按会话保存；重启桌面或恢复会话后重新计。关闭本项或该会话未套档位时也会清掉计数。
- 只作用于当前档位的根会话，子代理（含显式指派的子代理）不自动续轮。

#### 工具参数引号错位修复

模型生成工具参数时偶发把字符串的闭合双引号提前落在最后一个字符之前，例如 `{"job_id": "pwsh-44a0aeb9c54447e"1}` 本应是 `{"job_id": "pwsh-44a0aeb9c54447e1"}`。宿主原本把这种参数按 `INVALID_TOOL_ARGUMENTS` 重新请求，耗尽重试后整轮失败。开启本项后：

- 在模型流（`llm/stream`）上拦截工具调用参数，只处理「闭合双引号提前落在内容字符之前」这一种错位：把错位的引号丢掉、在字符串末尾（分隔符之前）补回闭合引号。修完是合法 JSON 对象才交给工具执行，参数里其它内容不动。
- 只修这一种错位：未转义的内引号不按转义处理，其它 JSON 错误（缺括号、非对象参数等）原样放行；修不成合法 JSON 对象时保持宿主原样，照常按失败重试或报错。
- 在宿主校验参数之前改写，所以修复成功的请求直接进入工具执行，不再触发一次失败重试。两条模型路由都覆盖：DeepSeek Messages 用 `block-end` 的原始参数，pi-ai 从 `tool-call-delta` 累积原始参数并在错误 finish 处补出 `block-end`。
- 作用域按档位：根会话按当前档位生效，显式指派的子代理按指派档位生效；未指派子代理不介入（与其它默认行为开关一致）。只改工具调用参数，不改系统提示词、工具定义或已合法的参数。
- 已知代价：修复成功的那条模型回答没有提供商原生 replay metadata（推理签名、响应 id 等），下次请求按普通历史重放；经 DeepSeek Messages 路由修复的请求没有 usage 记录（适配器在校验失败时还没上报用量），本轮统计会少计这一次。

### 系统提示词

一张卡里按**实际装配顺序**列出 system 段，逐段开关；悬停任意一行可看当前注入的完整文本（关闭的段给出关闭前的文本）。卡内首行的「显示自动注入的条目」开关把只读的配套段行整体收起（默认显示，只影响面板显示、不影响注入），段多时用它能先看清可配置的那部分。

- **关闭一段 = 撤回，不是「不出现」**：宿主把「这次装配里出现的段」当作当前生效的指令集，省略某段等于维持原状，所以删掉条目撤不回已经提交进 system 消息的正文——已开始的会话中途关段会失效。插件保留条目、把正文置空，宿主据此提交一条「The earlier instructions from X no longer apply.」；全新会话里关掉的段则一开始就不注入。运行时上下文走另一条路（快照整体覆盖），关掉即从快照里消失。

- **人设两个槽位**：`deployment:persona-prefix`（order 0，身份声明之后）与 `deployment:persona-suffix`（order 10200，提示词最末），各自「开关 + 覆盖部署文本 + 文本域」：
  - 关掉 = 不发送该槽位；
  - 不覆盖 = 沿用部署 `personaPrefix` / `personaSuffix`；
  - 覆盖且文本非空 = 替换该槽位；覆盖且为空 = 不发送。
  覆盖文本支持 `{{model}}` / `{{provider}}`（与部署模板同名）与 `{{shell}}`（按本会话的 shell 工具展开为 `pwsh` / `bash`；两者都没有时原样保留）。不认识的占位符原样保留，不会让装配失败。
- **预设独占系统提示词（`complete`）的会话**：有些预设会把人设注册成「独占提示词」——整个 system 只剩那一段，其它段与自定义人设都被压掉。这时：
  - **档位没动人设**（两个槽位都「沿用部署」）→ 插件什么都不注册，独占照旧生效。面板顶部会提示「本档位下的会话只发送 X 这一段，段开关在它里面没有对象」。
  - **档位动了人设**（关掉某个槽位，或勾了覆盖）→ 插件**接管**：按同名注册一段**不带 complete** 的普通段，正文用你的覆盖文本；只覆盖后缘时前缘照抄预设原文一并接管（否则覆盖不生效）。代价是独占语义消失——原本被压制的段**全部回来**，面板会再给一条提示说明这件事。把人设两个槽位都恢复成「沿用部署」即回到独占。
- 其它段按宿主 `order` 排列（`harness:identity` 在 -1000，人设前缀 0，人设后缘 10200 等）。段顺序由宿主固定，面板只能包含 / 排除。
- **受保护段**：人设与附加规则段由专用开关控制；配套段（`tool:*`、`mcp:<server>`、`team:policy`、`mcp-resource-servers`、`browser-use:stagehand-native`、`computer-use:dsh-cua`、`computer-use:cua-driver-native`、`tools:ptc-only` / `tools:sdk`，以及 `linear` / `notion` / `tencent-docs` 这类**按 MCP server 名注册**的连接器指令段）随成员工具 / server 状态自动出现或移除，以只读行列出（带「因 tool 注入」明细），不提供开关。
- **交付物段（`ui:deliverable-file-references`）随 `present` 换正文**：`present` 可用时注入宿主原文；`present` 被隐藏时该段**保留**，但正文换成只讲文件链接格式的版本（逐句裁剪宿主原文，去掉所有「用 present 交付」的指令）。链接格式规则在不能交付文件时仍然有用，所以不整段删。该段行下另有一枚缩进子开关「Windows 路径说明」（档位字段 `windowsPathNote`，**默认开启**）：开启且系统为 Windows 时，两个分支都在段末尾追加同一句路径纠正——链接目标直接写盘符绝对路径，行号写在尖括号内（如 `[file.tsx](<D:\path\to\file.tsx:20>)`），不要在盘符前加前导斜杠；宿主示例是 POSIX 形态，照抄会拼出点不开的 `/D:/...`。段本身关掉时子开关一并禁用。
- **计划模式两段**（`plan:policy` / `plan:status`）由计划模式驱动、不绑工具；本档位把 `exit_plan_mode` 隐藏时，这两行的说明里会提示「进入计划模式后只能用 `/plan off` 退出」。
- **条件段**（计划模式、PTC、浏览器 / Computer Use、MCP 资源服务器等）出现时才生效，但**一律常显**：条件未触发、或提供它的插件没装载时也占一行，标「当前未出现」，方便提前配置或重新开启。新版本或第三方插件注册的新段会按原始 name 自动列出。

### 运行时上下文快照

按档位逐个开关运行时上下文，缺省注入，只记关掉的项。当前包括：当前工作目录、沙箱 / 文件策略、审批策略、根代理身份、子代理委派深度、环境事实、DSH 源码 checkout、DSH Web GUI 地址；装配里出现的新 name 会自动补行。

- 关掉当前工作目录后，模型需要自己跑 `pwd` 确认目录。
- 环境事实（platform / shell / git 分支与工作树）每会话探测一次并固定：`git status` 单次调用、600ms 上限、同目录 60s 缓存，失败降级为 unknown，不抛出、不阻塞会话。
- 内容变化时整条重发并声明取代旧快照；全部关闭时新会话不发这条消息。

### 工作区指令 / 时间采样 / 其他注入消息

两条已知 user 消息通道可以按档位从**发给模型的请求**里滤掉：

| 通道 | 拦截的 `source.kind` | 覆盖范围 |
|---|---|---|
| 工作区指令 | `agent-instructions` | `~/.dsh/AGENTS.md`、项目各级 AGENTS.md / CLAUDE.md、`*.local.md` 覆盖、会话中发现的子目录指令、文件变更增量更新 |
| 时间采样 | `time-context` | 每次 `Time sampled …` 采样；宿主默认 10 分钟最多一条 |

- 过滤发生在消息落盘之前：被滤掉的消息不写会话记录，已记录的历史不回改；作用于根会话与显式指派的子代理（未指派子代理维持原状，消息原样放行）。
- 与运行时上下文开关互不重叠：上下文走装配时按名过滤，`channels` 只处理这两类独立 user 消息。
- 这两条通道的注入源不在本插件里；本插件的开关只做请求层过滤，不改变注入方的配置。
- 两张通道卡下方是「其他注入消息（自动发现）」：按当前档位的 live 根会话聚合观察到的其它 `source.kind`，每行可关；底部也能手动输入一个 kind 提前关闭。
- 这张卡顶部的「新发现的类型默认拦截」（`autoBlockNewChannels`，默认关）决定**还没见过的类型**怎么办：开启后，对话里第一次出现某个 `source.kind` 时，本插件在请求发出前把它挡下，并在档位里记一条「关闭」；关闭则照常放行，记一条「开启」。**只处理新类型**：已经记录过的 kind 按各自那一行执行，改这个开关不会回改它们。
- 记录即配置：`profile.channels` 是 `kind -> 'off' | 'on'` 的决策表（`on` = 已决策、放行）。已记录但当前会话没观察到的 kind 仍列在卡片下方，标「已拦截」/「已放行」，随时可以改回去。
- 已知两条通道（工作区指令 / 时间采样）走它们自己的卡，不受「新类型默认拦截」影响。如果某个注入方把每条消息的唯一 id 写进 `source.kind`，记录条数到达上限后本插件不再自动决策、按放行处理——避免状态文件被撑爆，也避免把整场对话滤空。
- `source.kind` 是消息上的来源标签，`profile.channels` 是开关表；已知两条通道的键是界面 id，Host 会映射到对应 kind，其余键直接当作 `source.kind`。
- 运行期消息可能承载状态同步（子代理完成、压缩检查点、目标轮次），关闭会让模型看不到对应更新，不确定就保持开启。

### 附加规则（按档位）

「系统提示词」卡底部的「额外注入」区有 7 项：工作契约、请求纪律、工具与输出纪律、上下文与长任务、卡片回执、不可信下载、自定义文本。前六项是固定文本（从全局指令提炼并同步：实证优先、指令遵循、工具调用与输出、命令与脚本/临时文件、排查与子代理、Git 等），自定义文本支持多行（上限 20000 字符）；勾选才注入，未勾选也可先编辑，留空不发送。

- 新建/自定义档位默认六段固定规则全关；内置 Full / Standard / Balanced 默认全开并附自定义寄语，Lite / Zen / Chat 全关。
- 六段固定规则的标题就是注入正文的 H2。
- 七段都排在所有宿主段之后（order 20000 起，每项 +10，自定义文本 20060），成为 system 消息的收尾。
- 未指派子代理沿 `parentSession` 跟随所属根会话的档位，显式指派的子代理用自己档位的 `baseline`；解析不到档位时用状态文件顶层的 `baseline` 兜底。
- 固定文本不随会话变化；面板显示的是估算 token，要精确值只能看模型侧的实际用量。

### 工具说明的中文显示

工具行里的说明默认显示中文，点行尾的「文A」切回原文；每个工具的选择按工具名记在 `localStorage`（键 `dsh-session-context-config:tool-lang`）。

- **已知工具**：中文说明内置于插件，不联网。历史条目只覆盖描述前缀时，面板先显示这段译文，再在后台静默补翻全文（不亮「翻译中」，失败就保留这段译文）。
- **未知工具**（新装的第三方插件、MCP 服务等）：面板挂载时按需翻译，`POST /session-context-config/api/translate` 用宿主默认模型翻译；请求串行执行，**不设超时、不设输出上限**（长描述可能要几分钟，译文长度由模型自身的默认上限决定）。失败时描述下方显示「翻译失败：原因」——没配默认模型、文本超长、模型报错、输出被截断各有自己的话；点「文A」再试一次。
- **描述本身就是中文**：直接显示，不翻译、也不显示「文A」。
- 译文按**原始文本**做 key 缓存在 `$DSH_HOME/session-context-config-translations.json`，同一段描述只翻一次。
- 只影响配置面板显示，**不改模型侧的工具 schema、延迟摘要或 `tool_search` 输出**。

## 生效边界

- **新会话**：创建时按**该会话所在工作区**的最近选择套用（工作区 = 会话头 `cwd` 规范化后的绝对路径；Windows 下同一目录大小写 / 分隔符不同算一个工作区），结果记进会话表。该工作区没有记录时按「不处理」起步，不沿用其它工作区的选择；拿不到 `cwd` 时才回落全局 `lastUsedId`。
- **fork 出来的会话**：继承来源会话的档位。**side 会话**（会话记录里 `origin: 'side'` 的侧栏分支）的会话头直接写着来源会话 id，按它查一次就继承。桌面 UI 的普通 fork 不写来源 id，插件只能按「继承前缀」的日志指纹认来源（逐条比对继承下来的事件前缀）：先找还开着的会话，再按最新优先回读最多 6 条已结束会话（600ms 预算）；来源本身记为「不处理」时 fork 也不处理。
- **认不出来源时**（不是 fork、来源日志不可读、或来源自己没记录）：显式记成「不处理」；chip 显示「不处理」，弹层写「未套用档位 · 工具按模式原样注入」，每个工具标「原样」。在 chip 上点一个档位确认即生效（工具表整体替换，前缀缓存从第一个变化的 schema 处重建）。
- **已开始的会话不自动跟随配置改动**：改档位配置不影响它；只有在 chip 上确认切换时才重算。
- **子代理默认不套用档位**：只作用于根会话；**显式指派的子代理例外**（见下节「子代理的显式指派」）——被 `sessionContextProfiles` 服务 `assign` 的子代理按该档位套用工具表、人设、段/上下文、通道过滤与附加规则，未指派子代理仍维持原状（附加规则沿 `parentSession` 跟随所属根会话的档位，解析不到时回落顶层 `baseline`；环境事实默认保留）。自动续轮、根面板的 `live` 列表、工作区默认档位与 fork 认亲、从面板切换 live 子代理档位（直接拒绝）仍是根专属。
- **快照何时更新**：打开配置面板（即重读一次）、手动「重新读取」、保存、切换档位时计算；页面首次挂载用到快照的 chip 时，store 为空会拉一次；快照里没有本会话时，chip 会为该会话补拉一次。同一页面内由 client store 复用，不轮询。工具目录另有 15 秒缓存。打开面板时的自动重读失败不会注销面板：旧快照继续显示，只在底部脚注提示原因。

## 子代理的显式指派（Host 服务 `sessionContextProfiles`）

默认子代理不套用档位。其它插件（如「工作台配置」的 `session_spawn`）可以通过本插件对外提供的 Host 服务 **`sessionContextProfiles`** 把某个子代理显式指派到档位，或用 `setRootProfile` 为根会话设置/清除档位；被指派的子代理按该档位运行，未指派子代理与未设置根档位的根会话维持原有行为。本插件的配置面板不提供给子代理切档位：`POST /session-context-config/api/session` 遇到 live 的子代理会话会直接返回 400 `{ ok: false, error: '子代理会话的档位由显式指派决定，不能直接切换' }`，不写会话记录与工作区默认档位；没有 live Agent 的会话保持旧行为，GET 不变。

服务由 `ctx.provide('sessionContextProfiles', api)` 注册，协议 v1（消费方按可选服务接入、校验 `protocolVersion === 1` 与方法类型，服务缺失时自行降级）：

| 方法 | 行为 |
|---|---|
| `listProfiles(): ContextProfileSummary[]` | 按状态文件 `profiles` 数组顺序返回全部档位摘要（不含 `none`）。摘要是 `{ id, name, description, workspaceInstructionsOff }`：`description` 缺失时为空串，`workspaceInstructionsOff` 表示该档位 `channels.workspaceInstructions === 'off'` |
| `assign(sessionId, profileId): Promise<void>` | 去空白校验非空（sessionId 最长 256 字符，`__proto__` 等非法键/值拒绝）后写 `assignments`（LRU 有界）并防抖落盘；该 sessionId 有 live 根会话时在写指派之前直接拒绝（`code = 'SESSION_CONTEXT_INVALID_ARGS'`，冷会话/未创建会话仍可预指派）；若已有 live 子代理 Agent，先注册通道过滤器再立即套用该档位（`applyTo` 抛错原样抛给调用方，**不回滚**已落盘的指派）。同一会话的并发 assign 按调用序串行、后一次是终态；assign 在 `applyTo` 期间被 `release`/LRU 淘汰取代时，旧套用恢复后会撤销刚套上的运行时且不留 `applied`。空/非法参数抛带 `code = 'SESSION_CONTEXT_INVALID_ARGS'` 的 Error，档位不存在或为 `none` 抛 `code = 'SESSION_CONTEXT_UNKNOWN_PROFILE'` |
| `setRootProfile(sessionId, profileId): Promise<void>` | 为根会话设置/清除档位：sessionId 走与 `assign` 相同的归一化（空/超长/`__proto__` 抛 `SESSION_CONTEXT_INVALID_ARGS`）；`profileId` 只能是已有档位 id 或 `'none'`（去空白后为空、非字符串或不存在均抛 `SESSION_CONTEXT_UNKNOWN_PROFILE`）。写 `sessions` 记录（有界 LRU）并防抖落盘，**不更新工作区默认档位**（不改 `lastUsedId` / `lastUsedByWorkspace`）。该 sessionId 有 live 根 Agent 时立即 `applyTo`（失败原样抛给调用方，**记录不回滚**）；live 非根子代理在写记录前拒绝（`SESSION_CONTEXT_INVALID_ARGS`，子代理档位走 `assign`/`release`）；冷会话/未创建会话只写记录，之后 `agent/created` 照旧按记录套用。`'none'` 写记录而不是删除，表示清除（`currentProfileOf` 返回 null） |
| `release(sessionId): void` | 清掉持久指派并防抖落盘（同步生效，同时使该会话在途 assign 失效）；若该 sessionId 有 live 子代理，立即撤销运行时套用（工具表、人设、段/上下文与通道过滤器恢复原状；环境事实与附加规则段保留，附加规则改回跟随所属根会话）。不动根会话 |
| `assignmentOf(sessionId): string \| null` | 只读有效显式指派（去空白、键安全、档位仍存在于 `profiles`）；不回退根 `sessions` 记录 |
| `currentProfileOf(sessionId): ContextProfileSummary \| null` | 当前生效档位摘要：按「已套用（applied）> 有效显式指派（assignments）> 根 `sessions` 记录」依次取第一个非空、非 `none` 且存在于 `profiles` 的档位；坏 applied（空串/已删档位）会被跳过并继续回退，不是被它截断 |

- 被显式指派的子代理按档位套用**工具表、人设、段/上下文开关、通道过滤与附加规则**；未指派子代理维持原状（附加规则沿 `parentSession` 跟随所属根会话的档位，解析不到时回落顶层 `baseline`）。
- `assign` 不能用于根会话：遇到 live 根会话直接抛 `SESSION_CONTEXT_INVALID_ARGS`，不写 `assignments`、不动根运行时；冷会话（尚无 live Agent）仍可先预指派。需要设置根会话档位时用 `setRootProfile`（见上表）。
- 根会话的档位设置有两处入口：配置面板的 `POST /session-context-config/api/session` 会同时记住该工作区的默认档位；对外服务的 `setRootProfile` 只写该会话的 `sessions` 记录，不改工作区默认档位，也不动 `assignments`（`assignmentOf` 不变）。
- `setRootProfile` 是协议 v1 的**增量方法**：`protocolVersion` 仍为 1，旧消费方按原有方法集合使用不受影响；新消费方调用前按 `typeof service.setRootProfile === 'function'` 特性探测，方法缺失时按服务不可用降级（不要假定协议 v1 一定带这个方法）。
- 持久指派只在 `release()` 或 LRU 淘汰时清除：`agent/disposed` 只释放运行时，同 id resume 时重新套用；LRU 淘汰等价 release（被挤掉的 live 子代理同样撤销运行时套用，并取消其尚未落地的在途 assign）。
- 失败语义：`applyTo` 在注册阶段抛错会按注册逆序撤销本次已注册的占位、restrict、人设/上下文等（不把 `applied` 更新成半套），错误原样抛给调用方；已写入的 `assignments` / `sessions` 记录不回滚，需调用方决定是否处理，之后同一会话的 assign 队列仍可继续使用。
- 仍是根专属的行为：工作区默认档位、fork 认亲、根面板 `live` 列表、输出截断自动续轮、从面板直接切换 live 子代理档位（拒绝）。

## 数据

状态文件：`$DSH_HOME/session-context-config.json`（没有 `DSH_HOME` 时是 `~/.dsh/session-context-config.json`），当前版本 `6`：

```json
{
  "version": 6,
  "lastUsedId": "none",
  "lastUsedByWorkspace": { "<规范化工作区路径>": "standard" },
  "profiles": [{ "id": "standard", "baseline": { "contract": true, "custom": false, "customText": "" }, "...": "..." }],
  "sessions": { "<sessionId>": "standard" },
  "assignments": { "<sessionId>": "standard" },
  "baseline": { "contract": true, "requestDiscipline": true, "toolOutputDiscipline": true, "contextBudget": true, "cardReceipt": true, "untrustedFiles": true, "custom": false, "customText": "" }
}
```

- `profiles` 是**用户配置**；`DEFAULT_PROFILES` 只是新建模板，更新插件、重装 bundle 或升级包版本都不会改写 `profiles`。
- `sessions` 记录会话 → 档位，用于重开旧会话时恢复；`none` 表示「不处理」。有界保留最近 500 条，被淘汰的会话重开时按「不处理」起步。
- `assignments` 是显式指派表（sessionId → profileId），只表达「显式指派的子代理用哪个档位」；只存有效档位、不存 `none`，读入时丢弃空键/空值/`none`/未知档位与超过 256 字符的键（键与值都去空白，`__proto__` 键丢弃），键只按 `Object.hasOwn` 读、不从原型取成员。有界保留最近 500 条（LRU，最近写入在尾、超限淘汰最旧；淘汰等价 release，会撤销该会话 live 子代理的运行时套用并取消在途 assign）。
- `lastUsedByWorkspace` 是每个工作区的默认档位（键是规范化后的绝对路径，Windows 统一小写、分隔符归一），有界保留最近 200 条；`lastUsedId` 只在拿不到 `cwd` 时兜底，并兼容旧状态。
- 顶层 `baseline` 只在解析不到所属档位时兜底（未指派子代理跟根、显式指派子代理用自己档位）；面板按档位编辑 `profiles[].baseline`。
- 版本 2 / 3 / 4 / 5 状态读入时自动迁移到 6：`prompt.mode` 的 `inherit` → 覆盖关闭，`replace` / `complete` → 覆盖开启（文本保留）；旧扁平人设迁到 `prefix`，`suffix` 默认沿用部署；旧字段 `runtimeContext` / `workingDirectory` / `baseline.environmentFacts` 迁成逐项关闭；旧状态只补空 `assignments`；v6 从 `other` 组拆出 `cua` 组——旧档位的 `groups.cua` 缺省时沿用旧 `groups.other` 的值（`on` 不落盘），`tools.cua` / `tools.cua_run_code` 的单项覆盖原样保留，旧档位的工具终态不变；旧档位的名称、组、提示词与开关原样保留。
- 旧文件名 `context-profile.json`：首次启动会读入、写新文件，再把旧文件改名成 `context-profile.json.migrated`。要回滚旧版本，把 `.migrated` 改回原名即可。

## 接口

| 路由 | 用途 |
|---|---|
| `GET/POST /session-context-config/api/state` | 读快照 / 保存档位 |
| `GET /session-context-config/api/session?id=` | 某会话的逐工具状态（开启 / 延迟 / 关闭 / 已取定义）；子代理释放后返回只读历史快照（`archived`），无记录返回 `200 { unavailable: true }`，空 `id` 返回 `400` |
| `POST /session-context-config/api/session` | 为根会话选定档位（`none` = 不处理）；live 非根子代理会话返回 400 `{ ok:false, error:'子代理会话的档位由显式指派决定，不能直接切换' }`，已离线但命中子代理历史快照的会话返回 `409`，不写会话与工作区默认档位 |
| `GET /session-context-config/api/preview?id=&profile=` | 干跑：某档位在该会话下的注入 / 延迟 / 隐藏清单 |
| `GET /session-context-config/api/assemble?id=` | 干跑一次装配：工具数、原始 / 占位字符总量、段与上下文正文、请求准入复核后的上下文名单 |
| `POST /session-context-config/api/translate` | 按需翻译一段工具描述（`{text}` → `{ok, zh}`），仅供面板显示 |

全部先过宿主 connection 信任栅栏（Host / Origin / 浏览器会话认证；宿主没有该服务时回退回环 Host 校验）；POST 只接受 `application/json`。`/api/state` 的快照还带 `defaults`（当前插件版本的内置预设）、`channelsByProfile`、`observedChannelsByProfile`、`live`、`mcpServers`（宿主 MCP server 名单）、`unboundSections`（未登记的配套段告警）、`sectionSources`（段来源检测的自报告）与 `diagnostics`。此外本插件对外提供 Host 服务 `sessionContextProfiles`（`ctx.provide`，协议 v1），供其它插件指派/释放子代理档位与为根会话设置档位，见「子代理的显式指派」。

## 已知限制

- 档位只减不增：只能保留、隐藏或延迟工具，不能给会话加工具。
- fork 的来源：side 会话有会话头里的来源 id，直接采用；桌面 UI 的普通 fork 没写来源 id，只能**推断**——来源日志已被清理、超出回查范围（最多 6 条已结束会话、600ms），或继承前缀短于 3 个事件时认不出来，此时 fork 记「不处理」，需要手动在 chip 上选一次。
- 延迟占位保留每个参数的名称与类型，剥掉的是说明 / 示例 / 默认值与标题；超过 8 个取值的枚举也会去掉。跳过 `tool_search` 直接调用时，缺的是参数语义说明，不是类型。占位省不过标记成本的工具不延迟（见「延迟加载」），它们照常给完整定义。
- 占位摘要只取描述首句：工具的首句若不是用途陈述，占位就说不清功能，只能靠工具名辨认。
- 系统段的顺序由宿主 `order` 固定，面板只能包含 / 排除，不能改先后。
- 段 / 上下文开关与附加规则都按档位：根会话按自己的档位生效，显式指派的子代理按指派档位生效；未指派子代理默认不套用工具/段/上下文（开启 `inheritSubagents` 后按保护派生视图继承），附加规则跟随所属根会话的档位。
- 段清单来自「实际装配过的东西」：第三方插件如果压根没注册某个段，本插件也无从知道它的存在（已知的宿主段与配套段例外，见上文）。注册了但没登记成配套段的段，面板顶部会出一张「未登记的配套段」卡逐条列出；这项检测只看得到本插件装载之后的注册，检测本身失效时面板会出「配套段检测未生效」卡提示。
- 工作区指令只能整组关：宿主已把同一批 AGENTS.md / CLAUDE.md 拼成一条消息，无法按文件过滤。
- 关闭运行期消息 kind 会让模型看不到对应的状态更新，只在明确知道作用时关。
- 「新发现的类型默认拦截」只对**第一次出现**的 kind 生效：已经记录过的按记录走，改开关不会回头改它们；记录条数有上限，到上限后新类型一律放行（不拦）。它也只作用于套用档位的会话（根会话与显式指派的子代理）——未指派子代理不套用档位。
- 不同档位的工具表不同，会话之间的前缀缓存不共享。
- 延迟占位在宿主视图路径下会随提供方卸载自动消失（视图每次查询实时读完整表）；旧路径（旧宿主或 `tool-exec-host` 降级）仍保留旧限制：宿主不提供继承层名单，插件分不清工具卸载与被本档位挡住，于是保守保留占位。需要清掉时切一次档位或重开宿主。
- 启用 `tool-exec-host` 时工具状态拦截降级：本插件不覆盖执行主机视图（避免远端执行失效），由 agent 作用域 `include()` 提供的工具无法延迟或关闭，面板顶部与对应只读行会说明原因；`tool-exec-host` 卸载后恢复。该降级只影响这些拦不住的工具，其余工具照常按档位生效。

## 反馈

问题与建议：<https://github.com/majia007/dsh-session-context-config/issues>。
