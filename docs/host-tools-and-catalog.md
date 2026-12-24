# Host 工具解析、延迟占位与目录来源

本文档承接 [`src/host/AGENTS.md`](../src/host/AGENTS.md) 拆出的工具子系统深度机制与坑库；跨模块构建、安装与热重载见 [`AGENTS.md`](../AGENTS.md)。

## 四级状态解析（位置即优先级）

- 组、server、工具三层共用同一套四态，面板标签为 **开启(force) → 关闭(off) → 延迟(defer) → 默认(on)**，数字小的压过数字大的；同号时靠上的层（组 > server > 工具）优先，但同号结果相同、不产生差异。
- 判定顺序：组 force → 工具 force → 组 off → server force/off → 工具 off/defer → 组/server defer → 注入。
- **`on`（「默认」）不参与判定、也不落盘**：它就是跟随上一层，组 `defer` / `off` 会把它覆盖成延迟 / 关闭。
- 组状态与工具级覆盖配合使用：Lite 把 `skill` 组设为 `defer` / `interaction` 组 `defer`，用工具级 `force` 只把 `skill` 提回直接注入；Zen 只保留 `files` / `search` 直接加载、`terminal` / `interaction` / `goal` 延迟，其余组全关。不要改成组级 force——组 force 会连组内其它工具一起放开，且组 force 之下的工具 `off` 压不住。
- 解析同时存在于 Host（`src/host/tools.ts`）与 Client（`src/client/state/resolve.ts`），改一侧必改另一侧。

## 延迟不是删除

- 延迟工具在 tools 数组里保留「名字 + 功能摘要 + 参数类型骨架」的占位定义（每个参数的名称与类型都在，只剥说明/示例/默认值），完整 schema 由 `tool_search` 以工具结果的形式追加进历史。
- 这样 tools 数组整场不变，加载动作不打断前缀缓存——这是整套设计的核心取舍，别顺手改成「按需注册/注销」。
- **类型不能从骨架里省**：只留 required 参数会把可选布尔/数字当字符串传（`plugin_manager` 的 `enabled: false` 会报 “must be a boolean”）。

## 工具状态落地分两条路径：宿主视图优先，`tool-exec-host` 在位时降级

- **正常路径**：在 agent 作用域安装 `ctx.tools.setHosts(profileView)`（`src/host/tool-view.ts`），模型声明 / 查找 / 执行取定义时按计划返回占位或隐藏，**不往 agent 作用域 register 同名占位**——所以 CUA 经 `include()` 并进 agent 作用域的 `cua_run_code` 也能被延迟 / 关闭（同层 own 注册与 inclusion 同名会被宿主判歧义并回滚，`restrict` 又管不到 own 层）。视图按「原定义对象 + 摘要 + ask 签名」缓存派生定义，刷新只更新计划、不换未变化的占位对象；`definitionsForPlan` 必须走 `view.bypass()` 读原始完整表。
- **降级路径**：`ctx.get('toolExecHosts')` 存在（`tool-exec-host` 已装）时自动撤掉视图、回退旧路径（agent 作用域 register 占位 + restrict），避免覆盖它的 `resolveHost`。旧路径下 `probeOwnScopeNames` 用「临时 restrict 全部名字后仍可见」探出同作用域 own 贡献（含外部 include 与 own 注册；排除本插件自己注册的占位 / ask 遮蔽），与 register 失败、restrict 后仍可见的名字一起记为 `unmodifiable`：从 plan 剔除、界面只读并写明原因，配套段判定把它们按开启处理。
- `toolStateMode()` 自报告 mode / reason / blocked，`/api/state` 的 `toolState`、`readonlyReason` 与 `/api/session` 同源；`tool-exec-host` 卸载后下一次 `tools/change` 刷新恢复宿主视图。
- 已知边界：`prefix` 风格执行主机的带前缀派生名与探测口径未覆盖；PTC 根的 `run_code` 内部绑定 SDK 也不经过 host 视图。

## 占位只在真能省时才用

- 占位描述带 `【延迟】` 前缀与「完整参数用 tool_search」后缀，标记本身有成本（`DEFERRED_MARKER_TOKENS`）。小工具（一句话描述 + 无参数说明）套上标记反而更长——实测 `job_list` 35→41、`schedule_view` 39→43、`team_task_get` 59→61，延迟是净亏；只省 1~2 token 的（`web_fetch`）也不划算：模型真要用它时还得先花一次 `tool_search` 往返。
- `planFor` 逐工具走 `worthDeferring`（省下的必须**超过**标记成本），判不过的照配置记成「延迟」但落地时直接注入完整定义。
- **别把它改回「按状态一律延迟」**：判据依赖 `definitions` 里的真定义，旧路径 `refresh` 时已延迟工具看到的是本插件自己的占位，必须经 `isDeferredPlaceholder` 跳过重估，否则会把刚注册好的占位当成「消失的工具」撤掉（宿主视图路径走 `bypass()` 读原始完整表，不依赖这个跳过；`isDeferredPlaceholder` 仍是兜底）。
- 目录快照的 `deferWorthwhile`、`/api/preview` 的干跑清单与面板的体量标签都走同一条判据。

## `tool_search` 是延迟加载的基础设施，不进档位表

- `planFor` 在算完其它工具的终态后特判——只要还有别的延迟工具，就把它排除出 `deferred` / `hidden`，让 `syncToolSearch` 注册的完整定义直接可见；一个延迟工具都没有时，把它放进该 agent 的 `hidden`（全局注册可能来自别的会话，不能让无延迟会话看到空转的搜索工具）。
- 因此 `other: defer` 不会再把 `tool_search` 自己也延迟成自指占位；`/api/state` / `/api/session` / `/api/preview` 的工具清单与面板都不列它，旧状态里的 `tools.tool_search` 在归一化时剪掉。
- 这是对「开关一律挂档位」的显式例外：它是延迟机制本身，不是可配置能力。

## 宿主保留名进只读项，档位动不了

- `run_code` 是 PTC 的程序入口（checkout 的 `RUN_CODE_NAME`），宿主对它有两层硬拒绝——注册同名（`entries.ts` 的「cannot be registered or shadowed」）、`restrict()` 的 allow/deny 点名（`index.ts` 的「cannot name reserved PTC program entry」）。
- 档位把它记成「关闭」时**不能**进 `hidden`（`restrict({deny:['run_code']})` 会整条抛错，一次档位应用就此中断、人设与上下文全都不落地），也不能进 `deferred`（宿主禁止遮蔽）。
- `src/tool-names.ts` 的 `RESERVED_TOOL_NAMES` / `isReservedTool`（Host 与 Client 共用一份，别在两侧各写）：`planFor` 与 `/api/preview` 都跳过，`/api/state` 的目录与 `/api/session` 的工具清单标 `readonly: true`，面板渲染成禁用行 + 原因。
- **`effectiveState` 也早退返回「开启」**（与 Client `resolve.ts` 的 `effective()` 同一条规则，双端双份）：配套段判定与面板都走这一个函数——不早退的话，「其他」组一关，工具仍在请求里、`tools:ptc-only` / `tools:sdk` 却被撤回（工具在、说明没了）。因此所有预设的「全关」都不含保留名，Chat 的验收清单里 PTC 两段仍保留（回归 `tests/defaults.test.mjs` / `tests/host.test.mjs` / `tests/sections.test.mjs`）。
- `applyTo` 的 `restrict` 仍要 `try/catch` 降级为「不裁」+ 诊断：那是给宿主**以后新增**的保留名兜底，不允许一处失败拖垮整次应用。
- **不要按「PTC 相关」自行扩大**：`cua_run_code` 是普通 PTC 程序工具，没有保留名约束；正常路径由宿主视图拦截，只有 `tool-exec-host` 降级时因拦不住而标只读。

## 占位摘要取原描述首句与工具定义描述规范

权威源是 DSH checkout 的 `packages/preset/agent-preset/skills/dsh-doc/references/tool-design.md`（随 `dsh-doc` 技能装进每台 DSH），本文保留本地完整结论：

- `summaryFor` 的优先级是 server 手写 > 组手写 > **原描述首句** > 工具名，`firstSentence` 在 `。．！？.!?` 处切，首句不超过 `SUMMARY_TOKEN_BUDGET` 时整句保留，更长才在预算内从子句边界回退到词边界再截、加 `…`，省略号计入预算（常量处有实测依据，别在文档里抄值）。
- **预算按 token 不按字符**：汉字与拉丁的 token 密度差 2–3 倍，同样 60 个字符英文首句只拿到不到一半的额度，按字符硬截会得到「glob patt…」这种模型认不出的摘要（回归 `tests/host.test.mjs` 的「描述首句」四条）。
- 写工具的插件的规矩是首句独立成句、一句话说清「做什么」，边界与路由提示另起一句；原描述里塞了参数说明（`action=enter…`）或结果里看得到的标记时，延迟占位照样只带首句——描述越啰嗦，延迟省得越多、占位却不更清楚。`/api/state` 给每个工具的 `tokens` / `deferTokens` 两份体量就是给工具作者量化改动用的（`estimateTokens`，`src/tokens.ts`）。
- **工具定义五条规则**：① 删掉显而易见的约束（调用结果能教会的规则不写）；② 写行为不写实现；③ 参数规则写在参数上（默认值、范围、互斥、何时该设归参数，`required` 已表达的不写「必填」）；④ 一件事只说一次；⑤ 改前后量 token。
- 延迟机制对应的上位原则：先给最小上下文；每个延迟资源都要有一句清楚的描述和一个可靠的取回方式（占位摘要 + `tool_search`，骨架必须保留参数名与类型）；权限、破坏性效果、必做的校验写在动作之前；输出有界、省略与截断显式标记并给出取更多的办法；省上下文只有在不多引发搜索、重复读取或错误时才划算。
- 本插件自己写给模型的文本（`DEFERRED_DESCRIPTION_PREFIX` + 摘要 + 「完整参数用 tool_search」、`ask` 占位合并定义的描述）同样按五条规则过。
- **占位不是必然出现**：省不过标记成本的工具直接注入完整定义，所以「首句即摘要」只影响真被延迟的工具。

## 工具来源（面板显示，只读）

宿主 tools 注册表**不记录注册者**（`register` 只存定义与一条 `tools.register()` effect），所以来源按四级证据解析：

1. 装载后包一层 `tools.register`，从**调用栈**第一个业务文件帧反查包（`src/host/sources.ts`；`this.ctx` 是调用方 ctx，但 agent 作用域的 fiber 会指到 `agent-preset-registry`，只有栈指向真正注册方）。
2. 官方工具目录静态表（`src/host/known-tools.ts`，与当前真正装载的入口求交；同名多实现如 `pwsh` 用工具描述在候选包里消歧）。
3. 入口产物扫描（只取「确实注册过工具」的入口，只认唯一命中，面板标为推断）。
4. MCP 命名约定（`mcp__<server>__` / `mcp_connector_`，比插件归属更有信息量，优先级最高）。

都不命中显示「未识别」，不猜。**只能回溯本插件装载后的注册**：装载前就注册、又不在静态表里的工具显示「未识别」；`known-tools.ts` 随 checkout 的 `docs/tool-catalog.md` 生成，宿主升级后重跑 `pnpm gen-known-tools`。`/api/state` 的 `tools[].source` 与 `sources`（诊断计数）同步暴露。

## 关键技术边界与坑

> ⚠️ **工具来源只能靠调用栈：`fiber.entry` 会指到造作用域的插件**
> 症状：给 `tools.register` 包一层后，所有 agent 作用域工具（`tool_search`、preset 里的 `schedule_*`）都被标成 `@deepseek-ai/dsh-agent-preset-registry`。
> 根因：`layers.effect(this.ctx, …)` 用的是 use-site ctx；agent 作用域注册的 fiber 属于 `createScope` 铸的 scope fiber（`fiber.runtime.name === 'scope'`），它的 `fiber.entry` 是 owner（`agent-preset-registry`），不是真正注册方。只有调用栈指向注册代码所在文件。
> 正解：栈里「先跳过本插件自己的帧（整包单文件）→ 再跳过 cordis / tools 服务的代理帧 → 取下一帧」；帧路径要剥掉 `:line:col`，自己的文件要 `realpathSync` 对齐（loader 用 profile 的 junction 路径 import，栈按 realpath 打帧，直接用 `import.meta.url` 永远对不上）。回归 `tests/sources.test.mjs`。

> ⚠️ **旧路径下本插件给延迟工具注册的占位不是「原注册」**
> 症状：装上来源标注后，`session_recall` / `schedule_task` / `plugin_manager` 全被标成本插件。
> 根因：旧路径（旧宿主或 `tool-exec-host` 降级）下 `profiles` 会把延迟工具重新注册成占位（`【延迟】…`），这次注册同样经过 `tools.register` 拦截，把真实归属覆盖成了本插件。宿主视图路径的占位不经过 `tools.register`，不会污染来源。
> 正解：按 `host/tools.ts` 的 `DEFERRED_DESCRIPTION_PREFIX` 跳过占位注册；真归属交给官方目录/入口产物扫描，或在插件稍后重新注册时捕获。

> ⚠️ **目录按 preset 作用域枚举会漏掉按 Agent 放行的工具（`AgentToolRegistry`）**
> 症状：`team_task_*` 在对话里能实际调用，配置页工具目录里整行没有（组卡里只有协作组的其它工具）；同类还有 `web_fetch` / `web_search`、`exit_plan_mode`、`document_*`。
> 根因：这类工具注册在上游的 `AgentToolRegistry` 里，只对被 `set(agent, …)` 放行的 Agent 可见；目录用 preset 租约作用域（`lease.key`）读 `getAll(scope)` 时，注册表按作用域过滤后恒为空集。工具其实已经登记在组表（协作组正则含 `team_task`）与官方工具表里，缺的只是目录枚举这一路。
> 正解：目录在 preset 并集之外补三路——无作用域视图 `getAll()`（列出全局行注册的放行注册表，如 `team_task_*`，记为全部 preset 可达）、每个 live Agent 的**完整工具表**（`definitionsForPlan` 绕过本插件的宿主视图与 restrict；preset 拥有的放行注册表如 `tool-web` / `plan-mode` 记到该 Agent 所属 preset 名下；延迟占位不会出现在这里，只经 agent 作用域 include 的 `cua_run_code` 也补得回来）、随包静态定义（`dynamic-tools.ts`，`scripts/gen-dynamic-tools.mjs` 从官方工具目录的章节生成，只收这十个放行工具；`cua-tools.ts` 手写补 CUA 的 `cua` / `cua_run_code`，`cua` 只归 `ptc`、`cua_run_code` 归其余预设；只对 `sources.loadedPackages()` 里真装载了的包生效，没装的包不留幻影行）。真定义永远优先，静态条目只在三路枚举都拿不到时兜底，描述与参数只支撑面板展示与体量，运行期判定仍用 Agent 上的真定义。补进来的工具同步加进对应 preset 的工具名单，面板统计口径才不变。回归：`tests/catalog.test.mjs` 的「按 Agent 放行的工具」「CUA 静态定义」「静态定义兜底」三条。

> ⚠️ **不要在 agent 作用域重注册 `skill`：会连带把技能目录弄没**
> 症状：开启「skill 工具结果去重」后，新会话里不再出现 `<available_skills>`；已发布过目录的会话被替换成一条「当前没有可用技能」的替换目录。
> 根因：宿主 `tool-skill` 用**定义身份**判断技能工具是否可见——`ctx.tools.get('skill', agent) === 它注册的 skillTool`；agent 作用域的同名注册会遮住继承层定义（`view()` 里 own 层优先），判定失败后它按空快照发布目录（`{ skills: [], complete: true }`，已发布过的走「替换目录」分支）。
> 正解：工具结果一律走 `tools/post-execute` 改写，不重注册工具；需要同名遮蔽的只能是「本插件自己造的占位」（延迟占位，宿主本来就该看不到真实工具）。
> 验证：真机开启后新会话里 `<available_skills>` 仍在。

> ⚠️ **同层 `include()` 的工具不能被 agent 作用域 `register` 遮蔽，也逃不过 `restrict`**
> 症状：档位把 `cua_run_code` 设为延迟时诊断记 `defer:cua_run_code`（`tool "cua_run_code" has several definitions in the scope that decides it`），工具保持完整定义；设为关闭时面板说关了、实际仍完整注入且不报错。
> 根因：CUA 把私有 `PtcToolRegistry` 用 `scope.tools.include()` 并进每个 agent 的**同一作用域层**；宿主 `ToolLayer.candidates` 把 own 注册与同层 inclusion 合并求值，不同定义即歧义，`ToolsService.register`/`include` 都在插入前校验并回滚。`restrict` 只过滤继承层，`visible()` 里本作用域 own 贡献（注册与 include）直接覆盖且绕过 `admits`，所以对它是静默无效。
> 正解：正常路径改用 `ctx.tools.setHosts()` 的宿主视图（`host/tool-view.ts`）；`tool-exec-host` 在位时降级回旧路径并探测 `unmodifiable`（详见上文「工具状态落地分两条路径」）。
> 验证：`tests/tool-view.test.mjs`（`ProfileToolView` 隐藏/延迟/缓存身份/bypass/降级配套段与面板统计）。

> ⚠️ **延迟占位只能增量刷新，整份重注册会让当前 step 的延迟工具全部 UNKNOWN_TOOL**
> 症状：开启「延迟」档位后，模型调用 `plugin_manager` / `cordis_inspect_query` 等延迟工具报 `Error: unknown tool "..."`；同一 step 内所有延迟工具都失败，下一个 step 自愈（用户描述为「第一次报错、第二次正常」）。
> 根因：`tools/change` 的去抖回调若走 `applyTo`（整份 `release`→重注册），会换掉每个占位定义的**对象身份**。宿主每个 step 的准入集（`tools.resolve` 的 `ResolvedToolSet`）在执行时逐名复核「当前定义 === 准入时定义」且「当前注册 === 准入时注册」，任一不等就把该名字排除、抛 `ToolNotFoundError`。典型触发：`plugin_manager set_plugin` 热重载带延迟工具的插件（如 governance），工具表变化后的去抖回调正好落在下一步的模型生成期间。
> 正解：`tools/change` 走 `profiles.refresh()` 增量更新——宿主视图路径只更新计划，缓存按原定义对象 / 摘要 / ask 签名复用派生对象；旧路径已注册的名字直接跳过（摘要以注册簿为准，不能拿占位描述重算，否则【延迟】会套两层）、新增的注册、消失的撤销；旧路径的 `restrict` **每次刷新都按新计划重建**（因为刷新为了读到完整表会先把旧的撤掉）。`applyTo` 只用于 `agent/created` 与用户切档位，且重入守卫必须包住 `release` / `setHosts`（否则它们触发的 tools/change 会白排一次去抖）。
> 「消失」的判据：宿主视图路径每次实时读根视图，提供方卸载后工具自然从完整表消失；旧路径下 0.3.0 移除了 `restrictableNames`，卸载检测退化为不检测，占位保留（仍能调用原实现），切档位或重开宿主可清掉。
> 验证：`tests/tool-view.test.mjs`（宿主视图刷新保持对象身份、变更失效重建）。

> ⚠️ **重算档位计划的输入必须是完整工具表：宿主 `getAll` 已按作用域 restrict 过滤**
> 症状：Chat（全关）档位的会话 chip 报「开启 31 · 关闭 0」、每行都「开启」，而该会话请求里恰好是另外 18 个工具；`/api/session` 与 `/api/preview` 的说法互相矛盾。同 preset、同档位、晚一分钟建的会话却正常（工具总数 0）。
> 根因：0.3.0 起 `ctx.tools.getAll(scope)` 走 `visible()`，**按作用域 restrict 过滤继承工具**（本作用域注册不受影响），而本插件正是用 restrict 隐藏工具。`tools/change` 的去抖刷新若直接拿它当 `planFor` 的输入，重算出的 `hidden` 就等于「当前可见的那批」：旧 restrict 一撤、新的一建，两个集合整个对调，每次工具表变化翻一次。同一版还移除了 `tools.view().restrictableNames`，没有旁路可绕。
> 正解：`host/profiles.ts` 的 `definitionsForPlan` 是**计划的唯一输入**：宿主视图路径用 `entry.toolView.bypass()` 绕过自己的视图读原始完整表；旧路径先撤自己的 restrict → 读表 → 按 plan 装回。旧路径 `refresh` 内联同一序列、末尾按新计划重建 restrict（`catch` 里按旧计划兜底装回，失败不能留下「本该隐藏的工具全暴露」）；`/api/preview` 也走它（干跑不能只看可见集）。`/api/session` 另按 `plan.hidden` 补 `off` 行——被挡掉的工具不在 `getAll` 视图里，不补行面板永远只能报「关闭 0」。
> 验证：`tests/tool-view.test.mjs`（`bypass()` 读完整未改写表）、`tests/routes.test.mjs`（preview 的 hidden、session 补 `off` 行）；真机 `/api/session` 对全关档位应报「关闭 N」。

> ⚠️ **工具定义的 output schema 必须是注册表方言（属性级 `required: true` 会被整份拒掉）**
> 症状：`askUserTimeout` 怎么配都不生效，`/api/state` 的 `askUser.reason` 一直是 `ok`（说明根本没有占位/遮蔽）；延迟档位里 `ask_user_question` 露出完整定义、丢了 `【延迟】` 标记。单测全绿。
> 根因：`OUTPUT_SCHEMA` 照 `defineTool` 的**书写形态**写了属性级的 `required: true`，而 `tools.register` 按**编译后的 JSON Schema 方言**校验，直接拒绝整个定义（诊断原文：`unsupported JSON schema: schema.oneOf[0].properties.answers.required is not supported on type "array"`）。注册失败只在 catch 里留一条 `defer:ask_user_question` / `ask shadow` 诊断，`status()` 只校验参数结构、照样报 `ok`，所以面板、单测都看不出来。
> 正解：必填一律写成父对象的 `required: [...]` 数组（参数与输出两份 schema 同规矩），形状按会话记录 `request/header` 里实际发给模型的 schema 核对。**假宿主必须照抄这条校验**——本包用共享镜像 `tests/host-schema.mjs` 的 `assertHostOutputSchema`，否则「注册被拒 → 占位整条消失」这类回归测不出来。延迟档位还要有兜底：合并定义注册失败时退回纯占位（`profiles.ts` 的 `registerDeferred`）——改写可以没有，占位不能丢。回归：`tests/ask-shadow.test.mjs`（方言 walk + 两个分支的必填集合）。

- **宿主服务方法解构后再调用会丢 `this`**：`const acquire = registry.acquireScope; await acquire(id)` 把方法从服务对象上摘了下来，当前宿主实现内部用 `this.retain`，严格模式下 `this` 为 `undefined`；目录枚举又是软失败（catch 后记诊断继续），症状只表现为「配置面板的工具区整块没了、`tools: 0`」。正解：始终 `registry.acquireScope(id)` 原样调用；租约释放优先 `Symbol.asyncDispose`，同时兜住 `.dispose()`。回归 `tests/catalog.test.mjs`。
