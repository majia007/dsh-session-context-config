# 上下文档位（@jia-tools/dsh-session-context-config）

为 DeepSeek Harness（DSH）提供可复用的**上下文档位（Context Profiles）**：按场景一键切换每个会话注入的**工具集、系统提示词、运行时上下文、注入消息过滤与 DSH 默认行为改写**，既能精细控 Token、保护前缀缓存，也能按需增强交互与容错体验。

### 核心功能

* **工具三层裁剪与延迟加载**：按「组 → MCP server → 单工具」四态控制（开启 / 延迟 / 关闭 / 默认）；设为延迟的工具只注入瘦身骨架、经 `tool_search` 按需拉取完整定义，省 Token 且不破坏前缀缓存。

* **系统提示词与人设定制**：逐段开关 system prompt（支持会话中途撤回）、配套引导段自动随工具终态联动、双槽位覆盖人设（支持 `{{model}}` / `{{provider}}` / `{{shell}}` 占位符），并支持按档位挂载附加规则与自定义文本。

* **上下文快照与注入消息过滤**：逐项开关工作目录、沙箱/审批策略、环境事实（平台 / Shell / Git）等运行时上下文；按通道拦截工作区指令、时间采样及自动发现的其他注入消息（支持新类型默认拦截）。

* **8 项 DSH 默认行为增强**：注入消息前置（提升前缀缓存命中）、`/技能名` 与 `skill` 工具结果及已读工作区指令三路去重、`ask_user_question` 超时接管（永不超时 / 超时待答 / 超时自动采用推荐项）、输出截断自动续轮、工具参数引号错位自动修复、子代理自动继承根档位。

* **开箱即用与随时切换**：内置 **Full / Standard / Balanced / Lite / Zen / Chat** 6 套预设，按工作区记住上次选择；新会话输入区与已开始会话头部均提供档位 chip，侧边栏「上下文档位」打开完整配置面板（含估算 Token 体量与工具说明中文翻译）。

* **多插件子代理协作**：除自动继承外，对外提供 Host 服务 `sessionContextProfiles`（v1），供其他插件显式指派/释放子代理档位或设置根会话档位。

## 安装与上手

### 安装

要求 DSH `>=0.2.2-rc.1 <0.4.0`。

* **桌面端 / Web**：在「插件」页安装 `@jia-tools/dsh-session-context-config` 并确认已启用（插件列表中显示为「会话上下文配置」）。

* **命令行**：

```
dsh plugin --profile <profile> add @jia-tools/dsh-session-context-config

```

安装后界面会出现三处入口：侧边栏「上下文档位」（打开配置面板）、新会话输入区档位 chip、已开始会话头部档位 chip。首次安装不会自动套用任何档位——先在 chip 上选一次，之后该工作区的新会话会自动沿用；已开始的会话需在头部 chip 上手动切换。

### 快速上手

1. 在侧边栏打开「上下文档位」。

2. 在顶部页签选择内置档位（6 个，见下文），或点「+ 新建档位」（直接点击建全启用模板；悬停可从任意内置预设复制为 `custom-*` 新档位）。

3. 按需调整「DSH 默认行为」「系统提示词」「运行时上下文快照」「注入消息通道」与「工具目录」。

4. 点击右下角「保存」落盘（未保存前均为草稿，「重新读取」会丢弃未保存改动；别处切档位不会覆盖有未保存改动的草稿）。

5. 回到对话：新会话在输入区 chip 选档位；已开始会话在头部 chip 切换，确认「工具表整体替换」后生效。

## 内置预设

插件自带 6 套通用预设，用于首次初始化（无状态文件时）与新建档位复制。它们不是用户配置的副本——**更新插件不会改写已有档位**。

| 预设 | 适用场景与核心配置 | 
| ----- | ----- | 
| **Full** | 全能力主力档：常用读写、搜索、技能入口与平台工具直接加载，其余能力按需延迟；沿用部署人设，附加规则、自定义寄语与行为增强全开。 | 
| **Standard** | 常规开发档：在 Full 基础上关闭调度与插件开发工具，其余同 Full。 | 
| **Balanced** | 轻量单代理档：在 Standard 基础上关闭协作与编排工具、精简子代理上下文，其余同 Standard。 | 
| **Lite** | 低 Token 编码档：仅文件、搜索与 `skill` 入口直接加载，Web / 终端 / MCP 等按需延迟；关闭平台、CUA、插件开发、调度与协作编排；启用精简 `LITE_PROMPT` 人设，附加规则全关，保留环境事实。 | 
| **Zen** | 极简命令档：仅文件与搜索直接加载，终端、交互与目标按需延迟；其余工具关闭，不注入可经命令行获取的环境事实与扩展上下文；保留文件链接格式说明，默认拦截新注入类型；`LITE_PROMPT` 人设，附加规则全关。 | 
| **Chat** | 纯对话档：关闭全部工具（宿主保留的 `run_code` 入口除外）、上下文、人设与附加规则，默认拦截新注入类型，行为保持宿主默认。 | 

预设细节约定：

* **直接加载与延迟**：五个非 Chat 预设均将终端（`pwsh` 等）、交互、目标、MCP 与第三方设为延迟，按需经 `tool_search` 拉取完整定义；`apply_patch` 随 `files` 组默认开启。

* **内置 Web 工具**：`web_search` / `web_fetch` 在 MCP 未关闭的档位（Full / Standard / Balanced / Lite）与 MCP 等效工具一并延迟；Zen / Chat 关闭 MCP，两者随之隐藏。

* **人设与附加规则**：Lite / Zen 前置使用精简版 `LITE_PROMPT`（首句沿用宿主默认人设 `You are a coding agent powered by the {{model}} model.`，规则仅留宿主工具提示未覆盖的要点：shell 仅用于列目录与运行命令、回答简洁、长任务放后台），后缘与附加规则全关。

* **上下文与行为增强**：六档统一关闭 `harness:source` 与 `app:web-surface`；除 Chat 外保留动态生成的 `sandbox:policy` / `approval:policy`（模型判断权限边界的唯一来源）。非 Chat 档位默认开启注入消息前置、三路去重、输出截断自动续轮、工具参数引号错位修复与问询永不超时。

* **CUA 与保留名**：Computer Use 的 `cua` 与 `cua_run_code` 同属独立 `cua` 组（Full / Standard / Balanced 延迟，Lite / Zen / Chat 关闭）。`run_code` 为宿主保留名，任何档位都无法关闭或延迟。

* **档位排序**：页签行右侧的「左移 / 右移」调整当前档位在 `profiles` 数组中的顺序（同步影响页签、新会话 chip 与会话头部弹层），保存后落盘。

## 核心功能详解

### 1. 工具目录与延迟加载

#### 三层四态判定

工具按 **组 → MCP server → 单个工具** 三层配置，每层支持四种状态：`force`（面板「开启」）、`off`（关闭）、`defer`（延迟）、`on`（默认，不落盘，跟随上层）。终态按以下固定顺序判定，命中即停：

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

* **穿透规则**：要让某个工具在「关闭」或「延迟」的组/server 里依然直接注入，需将该工具设为「开启」（`force`）。

* **只减不增**：档位只能保留、延迟或隐藏当前会话已有工具，不能凭空新增工具；组关闭时子项记录原样保留，重新打开即恢复。

* **目录补全**：工具目录取宿主所有 agent 预设的并集，并结合全局视图、活跃会话与随包静态定义补齐按会话放行的工具（如 `team_task_*`、Web 工具、`exit_plan_mode`、`cua` / `cua_run_code`）。

* **宿主保留名与降级兼容**：

  * `run_code` 是宿主保留名，物理上不可关闭或延迟，面板显示为只读开启行（配套段 `tools:ptc-only` / `tools:sdk` 同理常驻）；限制 PTC 能力需关闭其可调用的子工具。

  * 正常通过宿主执行宿主视图（`ctx.tools.setHosts`）落地状态，支持统一管控 `cua` 与 `cua_run_code`。若同时启用了 `tool-exec-host` 插件，本插件会自动降级回注册/限制路径：普通工具照常生效，但由 agent 作用域 `include()` 注入的工具（如 `cua_run_code`）将标为只读不可拦截，面板顶部会给出降级提示；卸载 `tool-exec-host` 后自动恢复。

#### 延迟加载机制（Defer + `tool_search`）

「延迟」不删除工具，而是在 `tools` 数组中保留一份瘦身占位定义：

* 仅保留工具名 + 描述首句（超过约 50 token 时在子句或词边界截断加 `…`）+ **参数名与类型骨架**；剥离说明、示例、默认值、标题及超过 8 项的枚举。

* 模型需要完整参数规则时，调用 `tool_search` 将完整定义作为工具结果追加进历史，**不改动 `tools` 数组，不打断前缀缓存**。

* **防负优化**：仅对真正能省 Token 的工具启用占位；本身极短的工具（套上 `【延迟】` 标记反而更长或几乎不省）按完整定义原样注入。

* **`tool_search` 自动托管**：只要存在延迟工具即自动完整注入，无延迟工具时自动隐藏，无需手动配置。

* `profile.summaries` 保持向后兼容（手写摘要优先于首句），面板不再提供编辑入口。

#### 面板体量估算与工具说明中文翻译

* **体量估算**：面板统一显示估算 Token（汉字/全角约 1.5 字符/token，拉丁与代码约 0.28 token/字符）。工具行右侧显示状态标签与 `约 N token`（延迟省量时显示 `约 N → M token`），下方显示来源（插件标题/包短名或 `MCP · <server>`，无法确认时标「未识别」）。

* **中文说明**：工具描述默认展示中文，点行尾「文A」切换原文（按工具名记在 `localStorage`）。已知工具内置中文，不联网；未知第三方/MCP 工具挂载时通过宿主默认模型串行按需翻译（不设超时与输出上限），按原文缓存在 `$DSH_HOME/session-context-config-translations.json`；原文已是中文时直接显示。**翻译仅用于面板展示，不改动模型侧 schema 或延迟摘要。**

### 2. DSH 默认行为（8 项改写开关）

此卡片的开关语义为 **开启 = 本插件介入，关闭 = 宿主原样**。除「输出截断后自动续轮」为根会话专属外，其余项按档位作用域生效（根会话、显式指派子代理；开启 `inheritSubagents` 后部分开关随根档位继承，见下表）。

| 开关 | 档位字段（默认） | 行为说明 | 
| ----- | ----- | ----- | 
| **子代理继承当前档位** | `inheritSubagents`（`false`） | 未显式指派的子代理在创建、恢复、解除指派及每轮开始时沿用根档位的安全派生视图（保护协议工具、子代理身份/深度上下文与预设人设；不继承自动续轮、提问超时与自动拦截新注入类型）。 | 
| **注入消息前置** | `injectedFirst`（`false`） | 将工作区指令 → 技能目录 → 运行时快照三类起始上下文前移至用户消息之前，提升跨会话前缀缓存命中。时间采样、`/技能名` 正文与运行期通知保持原序；仅影响新提交批次，不重排历史。 | 
| **用户 `/技能名` 注入去重** | `injectDuplicateSkills`（`true`，语义相反） | 同一技能正文已在当前可见历史中时，跳过 `/技能名` 手势的重复注入；上下文压缩丢掉旧正文后会自动恢复注入。 | 
| **`skill` 工具结果去重** | `dedupeSkillToolResults`（`false`） | 调用 `skill` 工具时，若同一正文已在可见历史中，仅返回一行「已加载，参考上文」提示；压缩后仍给完整正文，报错时原样透传。 | 
| **已读工作区指令去重** | `dedupeReadInstructions`（`false`） | 模型已用 `read` 整份读过 `AGENTS.md`（含单行截断或大小上限截断前段）且内容指纹一致时，跳过宿主随后注入的 `Additional instructions from:`；文件更新（`Updated`）与删除（`Instructions removed`）通知永远保留。作用于根会话及已指派/继承档位的子代理（PTC 嵌套 read 不计）。 | 
| **调整 `ask_user_question` 超时** | `askUserTimeout`（未设）+ `askUserTimeoutMode`（`pending`） | 接管提问等待：秒数留空（`-1`）= 永不超时；填 `N` 秒后按模式落地——`pending`（等待用户）结束本轮等待但保留卡片可继续作答；`auto`（采用推荐项）按标注 `Recommended`/`推荐` 或首项自动结算并带 `[auto]` 标记，卡片随即消失。内置参数结构安全阀，上游契约变更时自动停用防误改。 | 
| **输出截断后自动续轮** | `autoContinueOnMaxTokens`（`false`） | 因输出 Token 上限截断时自动以插件来源发送「继续」，连续第 3 次超长即停止防死循环；若已有排队的用户输入则优先执行排队输入。**仅根会话生效**。 | 
| **工具参数引号错位修复** | `repairToolArgumentQuotes`（`false`） | 在 `llm/stream` 层拦截模型偶发的闭合双引号前移错位（如 `"pwsh-…e"1` → `"pwsh-…e1"`），仅在修复后为合法 JSON 对象时放行执行，避免无谓重试。覆盖 DeepSeek Messages 与 pi-ai 两条路由，作用于根会话及已指派/继承档位的子代理。 | 

> **提示**：
>
> * `ask_user_question` 接管会在工具声明中补齐可选 `timeout` 参数以兼容宿主 timed 投影（等待时长始终以档位配置为准）；该工具设为延迟时，改写与占位自动合并。
>
> * `repairToolArgumentQuotes` 修复成功的那次回答不含提供商原生 replay metadata；DeepSeek Messages 路由下该次请求无 usage 上报（本轮用量统计会少计一次）。

### 3. 系统提示词、人设与附加规则

面板按实际装配顺序扁平列出所有 system 段，悬停任意行可预览实际注入正文（关闭项显示关闭前正文）；顶部「显示自动注入的条目」可收起只读配套段（偏好仅存浏览器 `localStorage`）。

* **撤回语义（而非删除）**：关闭某段时，插件保留段条目并将正文置空，使宿主在已开始会话中提交 `The earlier instructions from X no longer apply.` 以撤回旧指令；新会话则一开始就不注入。

* **人设双槽位**：`deployment:persona-prefix`（order 0，身份声明后）与 `deployment:persona-suffix`（order 10200，提示词末尾）独立控制：

  * 关闭 = 不发送；开启且不覆盖 = 沿用部署默认；开启且覆盖 = 使用自定义文本（留空则不发送）。

  * 覆盖文本支持 `{{model}}`、`{{provider}}` 与 `{{shell}}`（自动展开为本会话的 `pwsh` / `bash`），未知占位符原样保留。

  * **独占预设（`complete`）接管**：若预设使用独占系统提示词，档位未动人设时独占照旧生效；一旦关闭或覆盖任一槽位，插件会以普通段接管人设，独占语义解除、被压制的其余段随之恢复（面板会明确提示）。

* **自动联动的配套段（只读）**：`tool:*`、`mcp:<server>` / `mcp:<server>:tools`、裸 MCP server 名段（如 `linear` / `notion`）以及工具族段（`team:policy`、`mcp-resource-servers`、`plan:policy` / `plan:status`、`browser-use:stagehand-native`、`computer-use:*`、`tools:ptc-only` / `tools:sdk`）强绑定成员工具/server 终态（成员全关闭才撤回，延迟不算关闭），面板列为只读行并可展开查看绑定明细。

  * `exit_plan_mode` 被隐藏时，`plan:policy` / `plan:status` 随之撤回，面板同时提示进入计划模式后需用 `/plan off` 退出。

  * 检测到第三方插件注册了工具却未登记配套段时，面板顶部会显示「未登记的配套段」提醒（只报不改）。

* **交付物段（`ui:deliverable-file-references`）**：不绑工具，可单独开关；`present` 被隐藏时自动切换为精简的「仅文件链接格式规则」正文。下方提供缩进子开关「Windows 路径说明」（`windowsPathNote`，**默认开启**），在 Windows 下追加盘符绝对路径格式纠偏（如 `[file.tsx](<D:\path\to\file.tsx:20>)`），避免照抄 POSIX 示例拼出 `/D:/...`。

* **附加规则（按档位）**：位于「系统提示词」卡底部，固定排在所有宿主段之后（order 20000–20060），包含 6 段内置规则（工作契约、请求纪律、工具与输出纪律、上下文与长任务、卡片回执、不可信下载）与 1 段自定义文本（上限 20000 字符）。未指派且未继承的子代理沿 `parentSession` 跟随根档位（兜底取顶层 `baseline`）。

### 4. 运行时上下文与注入消息通道

#### 运行时上下文快照

默认全开，仅记录关掉的项，包含：当前工作目录、沙箱/文件策略、审批策略、根代理身份、子代理委派深度、环境事实、DSH 源码 checkout、DSH Web GUI 地址（新出现的上下文名会自动补行）。

* 环境事实（platform / shell / git 分支与工作树）每会话探测一次并固定，`git status` 限 600ms、同目录缓存 60s，失败降级为 `unknown` 不阻塞会话。

* 与系统段不同，运行时上下文采用快照整体覆盖；全部关闭时新会话不发送该消息。

#### 注入消息通道过滤

在消息落盘前的请求层按 `source.kind` 过滤独立 user 注入消息（不影响已写入历史，不改动注入方本身配置）：

| 通道 | 拦截的 `source.kind` | 覆盖范围 | 
| ----- | ----- | ----- | 
| **工作区指令** | `agent-instructions` | `~/.dsh/AGENTS.md`、项目各级 AGENTS.md / CLAUDE.md、`*.local.md`、子目录增量指令与变更更新 | 
| **时间采样** | `time-context` | 宿主定时插入的 `Time sampled …` 消息 | 
| **其他注入消息（自动发现）** | 动态聚合 | 自动列出当前档位会话观察到的其他 `source.kind`，并支持手动输入 kind 提前拦截 | 

* **新发现的类型默认拦截（`autoBlockNewChannels`）**：开启后，首次遇到未记录的 `source.kind` 时在请求发出前拦截并记为 `'off'`；关闭则放行并记为 `'on'`。**仅作用于新类型**，修改开关不会回改已记录条目；已知两条通道不受此开关影响。记录条数达到上限后自动按放行处理，防止异常动态 kind 撑爆配置。

* 运行期消息可能承载子代理完成、压缩检查点、目标轮次等状态同步，不确定用途时建议保持开启。

## 生效边界与子代理机制

### 会话生效规则

* **新会话**：按所在工作区（规范化后的 `cwd` 绝对路径，Windows 忽略大小写与分隔符差异）最近选择的档位套用；该工作区无记录时按「不处理」（`none`）起步，不借用其他工作区记录（仅无 `cwd` 时回落 `lastUsedId`）。

* **Fork / Side 会话继承**：side 会话直接读取会话头 `parentSession` 继承来源档位；桌面 UI 普通 fork 通过比对继承事件前缀指纹回溯来源（先查活跃会话，再按最新优先最多回读 6 条已结束会话、600ms 预算）。无法识别来源时显式记为「不处理」，可在 chip 上手动选择。

* **已开始会话**：不自动跟随档位编辑改动，仅在头部 chip 确认切换时重算（工具表整体替换，前缀缓存从首个变化处重建）。

* **快照刷新**：打开面板、点「重新读取」、保存或切档位时刷新，不轮询；工具目录另有 15 秒缓存。所有消息卡与工具组卡均支持折叠，折叠状态仅存 `localStorage`。

### 子代理档位与对外 Host 服务（`sessionContextProfiles` v1）

子代理按以下优先级决定是否套用档位：**显式指派 > 自动继承（`inheritSubagents`）> 原样不处理**（未指派且未开启继承时仅附加规则跟随根档位、环境事实默认保留）。

配置面板不允许直接切换 live 子代理的档位（头部 chip 显示只读的「继承 / 指派 · 档位名」或「历史 · …」）。其他插件（如工作台编排类插件）可通过 `ctx.provide('sessionContextProfiles', api)` 提供的 v1 服务控制子代理与根会话档位（消费方按可选服务接入，校验 `protocolVersion === 1`）：

| 方法 | 行为 | 
| ----- | ----- | 
| `listProfiles()` | 按 `profiles` 数组顺序返回全部档位摘要 `{ id, name, description, workspaceInstructionsOff }`（不含 `none`）。 | 
| `assign(sessionId, profileId)` | 为子代理写入持久指派（LRU 上限 500）并防抖落盘；若为 live 子代理则立即挂通道过滤并套用（同会话并发 assign 串行，后一次为终态）。遇到 live 根会话或非法参数抛 `SESSION_CONTEXT_INVALID_ARGS`，未知档位/`none` 抛 `SESSION_CONTEXT_UNKNOWN_PROFILE`。 | 
| `setRootProfile(sessionId, profileId)` | 为根会话设置档位或 `'none'` 清除，只写 `sessions` 记录、**不改工作区默认档位**；有 live 根 Agent 时立即套用，live 非根子代理直接拒绝。v1 增量方法，调用前建议 `typeof service.setRootProfile === 'function'` 探测。 | 
| `release(sessionId)` | 同步清除显式指派并立即撤销 live 子代理运行时套用（随后重评是否回落自动继承）；不动根会话。 | 
| `assignmentOf(sessionId)` | 只读有效显式指派 id，不回退根 `sessions` 记录。 | 
| `currentProfileOf(sessionId)` | 按「已套用 `applied` > 有效 `assignments` > 根 `sessions`」返回当前生效档位摘要，自动跳过无效/已删档位。 | 

> **失败与淘汰语义**：`applyTo` 注册阶段若抛错，会按逆序撤销本次已注册项并原样抛错（不留下半套运行时，但已写入的 `assignments`/`sessions` 不回滚）。`agent/disposed` 仅释放运行时、保留持久指派供 resume 复用；`assignments` LRU 淘汰等价于 `release`。

## 参考：档位模型、数据存储与 HTTP 接口

### 档位结构（`ContextProfile`）

```
{
  groups:  { mcp: 'defer', platform: 'off' },               // 四态：force / off / defer / on（默认不落盘）
  servers: { 'server-a': 'defer', 'server-b': 'off' },      // 四态，MCP 专有，离线保留
  tools:   { grep: 'force', glob: 'off' },                  // 四态
  prompt: {                                                 // 双槽位人设，各自独立
    prefix: { enabled: true, override: false, text: '' },   // order 0
    suffix: { enabled: true, override: false, text: '' },   // order 10200
  },
  contexts: { 'harness:source': false },                    // 运行时上下文：只记关闭项
  sections: { 'harness:source': false },                    // system 段：只记关闭项
  baseline: {
    contract: true, requestDiscipline: true, toolOutputDiscipline: true,
    contextBudget: true, cardReceipt: true, untrustedFiles: true,
    custom: false, customText: '',
  },
  channels: { timeContext: 'off' },                         // 注入通道决策表：off=拦截 / on=放行
  autoBlockNewChannels: false,                              // 新发现注入类型是否默认拦截
  inheritSubagents: false,                                  // 未显式指派子代理是否继承根档位
  injectedFirst: false,                                     // 起始上下文是否前移至用户消息前
  injectDuplicateSkills: true,                              // false = 开启用户 /技能名 去重
  dedupeSkillToolResults: false,                            // skill 工具结果去重
  dedupeReadInstructions: false,                            // 已读工作区指令去重
  askUserTimeout: -1,                                       // 未设=不介入；-1=永不超时；N=N 秒超时
  askUserTimeoutMode: 'pending',                            // 'pending' | 'auto'（仅 N > 0 时生效）
  autoContinueOnMaxTokens: false,                           // 输出截断自动续轮（根专属）
  repairToolArgumentQuotes: false,                          // 工具参数闭合双引号错位修复
  windowsPathNote: true,                                    // 交付物段是否追加 Windows 路径说明
}

```

### 数据文件

* **主状态文件**：`$DSH_HOME/session-context-config.json`（默认 `~/.dsh/session-context-config.json`，当前 schema 版本 `6`）：

  * `profiles`：用户档位数组（升级插件不改写）；

  * `sessions`：根会话 → 档位记录（LRU 上限 500，`none` 表示不处理）；

  * `assignments`：子代理显式指派表（LRU 上限 500，不存 `none`）；

  * `lastUsedByWorkspace`：各工作区默认档位（上限 200）；`lastUsedId` 仅作无 `cwd` 兜底；

  * `baseline`：解析不到所属档位时的兜底附加规则。

* **自动迁移**：版本 2–5 状态自动结构迁移至 v6（含 v6 从 `other` 拆分 `cua` 组），保留所有用户值不变；旧文件 `context-profile.json` 首次启动自动迁入并重命名为 `.migrated`。

* **附属缓存**：工具说明翻译缓存于 `$DSH_HOME/session-context-config-translations.json`；子代理只读历史快照缓存于 `$DSH_HOME/session-context-config-history.json`（LRU 上限 150）。

### HTTP 接口

全部路由先过宿主 connection 信任栅栏（缺服务时回退回环 Host 校验），POST 仅接受 `application/json`：

| 路由 | 用途 | 
| ----- | ----- | 
| `GET / POST /session-context-config/api/state` | 读取完整面板快照（含 `defaults`、`live`、`mcpServers`、`unboundSections`、`sectionSources`、`diagnostics`） / 保存档位配置 | 
| `GET /session-context-config/api/session?id=` | 查询会话逐工具状态；已释放子代理返回只读 `archived` 快照，无记录返回 `{ unavailable: true }` | 
| `POST /session-context-config/api/session` | 为根会话切换档位（`none` = 不处理）；live 子代理返回 `400`，子代理历史快照返回 `409` | 
| `GET /session-context-config/api/preview?id=&profile=` | 干跑某档位在该会话下的注入 / 延迟 / 隐藏清单 | 
| `GET /session-context-config/api/assemble?id=` | 干跑一次系统提示词与上下文装配（含字符量与准入复核名单） | 
| `POST /session-context-config/api/translate` | 按需翻译工具描述（`{ text }` → `{ ok, zh }`），仅供面板展示 | 

## 已知限制

* **工具只减不增**：无法通过档位向会话添加原本不存在的工具。

* **普通 Fork 来源推断**：仅 side 会话在头部写入来源 id；普通 fork 依赖事件前缀指纹推断，来源日志被清理、超出回查预算（6 条 / 600ms）或继承前缀少于 3 个事件时将记为「不处理」，需手动切换。

* **延迟加载边界**：占位仅保留描述首句与参数名/类型骨架，若工具首句未说明用途只能靠名字辨认；占位不省 Token 的极短工具不会延迟。

* **系统段约束**：段顺序由宿主 `order` 固定，只能包含或撤回；第三方插件未触发注册过的未知段无法提前列出。

* **工作区指令粒度**：宿主已将同批 AGENTS.md / CLAUDE.md 拼为单条消息，仅支持整组开关，无法按文件过滤。

* **新通道默认拦截上限**：只对首次出现的 `source.kind` 生效，修改开关不回改已记录条目；记录达到上限后新类型默认放行。

* **前缀缓存隔离**：不同档位的工具表不同，跨档位会话不共享前缀缓存。

* **`tool-exec-host` 降级**：同时启用 `tool-exec-host` 时，本插件自动退回旧注册/限制路径，由 agent 作用域 `include()` 提供的工具（如 `cua_run_code`）无法延迟或关闭，且卸载提供方后占位不会自动消失（需切档位或重启宿主）。

## 反馈

问题与建议：<https://github.com/majia007/dsh-session-context-config/issues>