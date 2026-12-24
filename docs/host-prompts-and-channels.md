# Host 系统段、运行时上下文、人设、通道与翻译

本文档承接 [`src/host/AGENTS.md`](../src/host/AGENTS.md) 拆出的提示词装配、注入通道、附加规则、环境事实与工具说明翻译机制及坑库；跨模块构建与热重载见 [`AGENTS.md`](../AGENTS.md)。

## 运行时上下文逐项开关

- `ContextProfile.contexts` 只存关掉的上下文名（缺省=注入）；兼容字段 `runtimeContext` / `workingDirectory` / `baseline.environmentFacts` 在 `normalizeState` / `normalizeProfile` 里一次性迁移成逐项 false。
- `profiles.ts` 对每个 false 在 agent 作用域注册同名非 required 空上下文（required 段靠它遮住 required 标志；**本插件自己注册的上下文（环境事实）跳过**：影子是用来遮宿主注册的，同作用域再注册同名条目会被宿主直接拒，而它的文本本来就由同一份过滤器按名字删），`index.ts` 的全局 `system-prompt/assemble`（`prepend`）在 `next()` 之后按名字过滤；因此 `refreshContext` 不会把 required 段补回。
- **面板的上下文名单由一次干跑装配动态发现**（快照 `contexts`，含空文本条目）：常量只提供已知项的中文名/说明/顺序，装配里出现的未知 name 会按原始 name 自动补行并立即可开关；`subagent:identity` 是已知项之一（order 取 `SUBAGENT_DELEGATION`）。
- 验收：`/api/assemble` 的 `contexts` 与 `refreshedContexts` 都要遵守同一份开关。

## system 段逐项开关（撤回语义，不是删除）

- `ContextProfile.sections` 只存关掉的段名（缺省=包含）。同一份 `system-prompt/assemble` 过滤器在 `next()` 之后把要关掉的段**保留在数组里、把 `text` 置空**——绝不能从 `assembly.sections` 里删掉：宿主把「装配里没出现的段」读作**维持原状**，删掉撤不回已经写进 system 消息的正文。
- 空文本才是撤回：宿主按「正文变了」提交一条 `The earlier instructions from <段名> no longer apply.`；首次装配时这段本就没提交过，空文本在 admission 里被跳过。
- `refreshContext` 不重跑 sections，所以不需要影子段。**已退役条目（`retire: true`，text 是退役通知本身）不能置空**。运行时上下文相反，快照整体 supersede，删掉即生效（两者别一起改）。
- **过滤器必须 `{prepend:true, global:true}` 注册**（见下坑库）。
- 受保护段：`deployment:persona-prefix` / `deployment:persona-suffix` 与 7 条附加规则段受保护——人设走 `prompt.prefix` / `prompt.suffix` 两个独立槽位，附加规则走 `profile.baseline`（`baseline-runtime.ts` 的 per-agent scoped 段）。
- **配套段强绑定来源状态，不进 `profile.sections`、面板列成只读行、不单独配置**（名字口径统一走 `src/tool-guides.ts` 的 `isCompanionSectionName`）：同一过滤器经 `hiddenCompanionSection` 判定后**同样置空而非移除**：
  - `tool:*` 按工具/组终态（复合段 jobs/goal/schedule/session-query 看成员，至少一个成员开启/延迟才保留）；
  - `mcp:<server>` / `mcp:<server>:tools` 按该 server 的终态（server 隐藏即撤回，`defer` 仍保留）；
  - `COMPANION_SECTION_MEMBERS` 里的段（`team:policy`、`mcp-resource-servers`、`workspace-mods:session-catalog`、`browser-use:stagehand-native`、`computer-use:dsh-cua`、`computer-use:cua-driver-native`、`tools:ptc-only` / `tools:sdk`）按成员工具终态，成员全隐藏才撤回；成员可写 `前缀*`（`stagehand_*`），Host 只在存在前缀成员时才取**可见**工具名（`hasPrefixMembers` → `kit.visibleToolNames`）：名单里一个都没匹配上 = 整族不可见，按隐藏处理，只有查询面不可用（返回 `undefined`）才保守不裁——**不要改成「没匹配上就不裁」**（这类段的正文多为静态常量，整族隐藏后不会自己变空）。面板明细用 `expandCompanionMembers` 按工具目录展开；
  - **裸 server 名段**（`linear` / `notion` / `tencent-docs`）靠 `host/mcp-servers.ts` 读宿主 `mcpManager.list()` 的名单识别，**不靠工具目录**（`toolLoading: 'on-demand'` 时工具可能还没进目录）；两类都拿不到名单时保守不裁；
  - 旧状态里残留的裸 server 名 `sections` 键在装配时一并忽略，`normalizeSections` 剪掉旧状态的这几类键。
- **刻意不收的一类：`ui:deliverable-file-references`**（一半是文件链接格式规则，`present` 关掉后仍有用）：走**换正文**而不是撤回（`host/file-references.ts`：同一过滤器里把该段 `text` 换成 `FORMAT_ONLY_FILE_REFERENCES`，且放在 `sccFullSections` 早退之前，面板干跑看到的就是真实注入文本）。档位子开关 `windowsPathNote`（默认开启）开启且平台为 win32 时，两个分支都在该段末尾追加同一句 `WINDOWS_PATH_NOTE`（避免 POSIX 示例 `</absolute/path/...>` 在 Windows 下拼出 `/D:/...`）；`present` 开时只追加这一句、原文其余部分逐字不动，基线守卫对不上则既不替换也不追加。
- **计划模式两段**：`plan:policy` / `plan:status` 是规则**声明**而非约束本身（写类调用的限制在宿主侧执行），已按配套段绑 `exit_plan_mode` 终态自动进退；面板在退出工具被隐藏时仍加「只能用 /plan off 退出」提示。
- `sccFullSections: true` 是面板列目录的私有旁路（返回未过滤名单，所以面板的段开关状态不能靠它判断）；`promptCatalog` **不撤回**配套段，而是给它们打 `companion: true` 下发（空文本的配套段也保留，用于显示「当前未出现」）。真正的请求路径不带这个字段。

## 人设双槽位与预设独占（`complete`）接管

- `deployment:persona-prefix`（order 0，“你是谁”）与 `deployment:persona-suffix`（order 10200，“收尾叮嘱”）各自配置：`enabled=false` → 注册空影子；`enabled=true && !override` → 不注册（沿用部署 `personaPrefix`/`personaSuffix`）；`override=true` 且 text 非空 → 替换该槽位；`override=true` 且 text 为空 → 该槽位不发送。
- **覆盖文本支持 `{{model}}` / `{{provider}}` / `{{shell}}` 占位符**：前两个按每次装配的 `context.modelSelection` 展开、回落 `context.agent.options`；`{{shell}}` 是本插件自己加的（按可见工具名经 `detectShellTool` 取 `pwsh` / `bash`，与环境事实段共用这一份判定）。三者取不到值都原样保留。实现固定 `interpolate: false` 自己替换（避免严格插值把人设里一个错花括号变成整次装配失败）；有占位符才注册成函数，无占位符仍是静态字符串。
- **预设独占系统提示词（`complete: true`）**：独占段在装配 waterfall **之后**被宿主恢复成唯一一段，插件注册的人设段会被整段压掉。规则：① 档位没动人设 → 什么都不注册，独占照旧生效，面板提示「段开关在该会话里没有对象」；② 档位动了人设（关掉任一槽位或勾了覆盖）→ **接管**：按同名注册一份**不带 `complete`** 的普通段（覆盖文本用用户的、没覆盖的槽位照抄预设原文；只覆盖 suffix 时也必须一并接管 prefix，否则覆盖不生效）；代价是独占语义消失、原本被压制的段全部回来，面板如实提示。
- **探测必须在注册接管段之前**（`exclusivePrompt`：干跑一次 `assemble({ agent, scope, sccFullSections: true })` 读 `complete` 标记与原文），结果按 agent 缓存（`rememberExclusive` 只允许 null→有值，不许反向覆盖）。只有「动了人设」的档位才付这次干跑。

## 未登记配套段自动发现

- 宿主 `PromptSection` 没有「依赖哪些工具」的声明，成员表只能人工维护。`host/section-sources.ts` 在装载时包一层 `systemPrompt.section`，用 `sources.callerPackage()`（同一套栈解析）记「段 → 注册包」，再与 `sources.toolPackages()` 交叉：**注册包也提供工具、而段名不在 `COMPANION_SECTION_MEMBERS` 也不在 `EXEMPT_SECTIONS`** → 进 `/api/state` 的 `unboundSections`，面板「未登记的配套段」卡列出「段 ← 包」。
- **只报不改**；只看本插件装载后的注册；栈拿不到包名时不报。
- `/api/state` 带 `sectionSources`（`patched` / `captured`），拦截没装上时 `patched` 为 false、面板单独出「配套段检测未生效」卡。开发期全量复核用 `pnpm scan-sections`。

## 附加规则与环境事实分离

- 「附加规则」只保留六段固定提示词与一段自定义文本（勾选才注入，未勾选也可编辑，纯空白视同空段）；它按档位存 `profile.baseline`，根会话用自己档位，未指派子代理沿 `parentSession` 跟随根档位（解析不到用顶层 baseline 兜底），显式指派子代理用自己档位 `baseline`（`baseline-runtime.ts`），自动继承子代理优先用 `entry.inherited.effective.baseline`。
- 环境事实是 `contexts` 里的 `session-context-config:environment`，按档位开关；注册不随 `release` 释放（未指派子代理默认保留，显式指派/继承子代理按自己档位的 contexts 过滤）；条目带 agent 持有者，同 sessionId 换 agent 先撤旧再注册，迟到 dispose 不误清新条目。

## 注入内容自动发现（Host 侧生成）

- 每次 `/api/state` 对**每种 live preset 挑一个限制最少的根会话**干跑 `assemble({ agent, scope, sccFullSections: true })`（份数有上限，见 `routes.ts`），按 name 合并段与上下文（先出现的顺序优先，空影子不覆盖另一档位的非空正文），变量按各自 `assembly.variables` 渲染；普通段过滤空文本、配套段不过滤且带 `companion: true` 下发、空上下文保留。
- **另跑一次不带 `scope` 的 `assemble({ sccFullSections: true })` 当「全开基线」**（`promptBaseline`）：agent 作用域的空影子与覆盖都不参与，被档位关掉的段仍返回原文，面板才能给关闭项报体量；合成规则 `withBaseline` 是「顺序取基线，实际装配的非空正文优先，实际为空时不挤掉基线原文」。局限：只覆盖全局注册的段与 `global` 监听器的加工结果，agent 作用域注册的段拿不到。`roots` 为空的早退仍存在。
- user 消息来源由 `injected.ts` 按**根会话实际归属的档位**分组（applied 优先，回落 `sessions` 记录；无档位归 `none`），组内合并 `deriveMessages()` 历史与 `agent/pre-step` 观察（被通道关掉的消息也记录）。
- **调用时机**：每次打开配置面板、手动「重新读取」、保存、切换档位时计算（chip 本身不触发重读）。没有版本/插件键缓存；单次装配份数与工具目录缓存时长都有上限（`routes.ts` / `catalog.ts`）。

## 注入通道拦截与新类型决策

- `profile.channels` 是「kind → 决策」表——已知两条通道用界面 id（`CHANNELS` 映射到 `source.kind`），其余键直接就是 `source.kind`；`off` = 在请求层剔除，`on` = 显式记下的放行，缺省 = 还没决策过。
- **放行也要落盘**（`normalizeChannels` 收 `on`）：`autoBlockNewChannels` 只处理没有键的新 kind，决策之后改策略不能反过来把已放行的 kind 拦掉；面板按状态写显式 `on`/`off`、**不删键**。
- 决策落点在同一个 pre-step 过滤器（`host/channel-decisions.ts` 的 `decideNewChannels`）：首次出现的 kind 按策略写记录并**同步落盘**（`persistNow`），判 `off` 的在本次请求里直接滤掉。判据共用 `injected.ts` 的 `inspectInjected`，已知两条通道不参与。
- 记录条数有上限（`CHANNEL_RECORD_LIMIT`）：到上限后 fail-open（不再决策、放行），防止恶意/唯一 id kind 撑爆状态文件或把对话滤空。回归 `tests/channel-decisions.test.mjs`。
- 过滤器作用域：根与有效显式指派观察并自动决策；继承子代理只按派生 `channels` 过滤，不观察、不自动决策；未套用档位的子代理消息原样放行。

## 工具说明翻译（Host 侧链路，只供面板显示）

- `POST /session-context-config/api/translate` 命中 `$DSH_HOME/session-context-config-translations.json`（key 是**原始文本**）即返回，否则用 `agentDefaultModel.currentSelection()` + `llm.prepareCall` 翻译并落盘。
- **不设超时、不传 `maxTokens`**：译文长度随原文走，输出预算交给模型自身的默认上限（传 800 这类小值会把长描述截断）。
- **`finish` 必须判读**（`finishFailure`）：非 `stop` 一律抛带原因的错、不落盘——半截译文或中止不能当成成功缓存。模型侧工具 schema / 延迟摘要 / `tool_search` 完全不动。

## 关键技术边界与坑

> ⚠️ **`system-prompt/assemble` 监听器必须 `{global: true}`，跨 scope 稳定触发**
> 症状：段开关/上下文开关只写状态，装配结果毫无变化；单测全绿。
> 根因：宿主在 `core/system-prompt` 用 `scopeTarget(this, scope)` 派发这个 waterfall，Cordis 的 context filter 只放行 `hook.global`、无 filter、或 scope 链上的监听器（`vendor/cordis/src/events.ts` 的 `_resolve`）。
> 正解：`ctx.on('system-prompt/assemble', listener, { prepend: true, global: true })`。`tests/sections.test.mjs` 断言 `hook.options.global === true`。

> ⚠️ **把段从装配结果里删掉，撤不回已经提交进 system 消息的正文**
> 症状：已开始的会话中途关掉某个 system 段（或关掉某组的工具引导段），面板与状态都对，但模型的 system 消息里那段正文一直在；新建会话却正常。
> 根因：宿主 `system-prompt/assemble` 的 `admission` 只提交**正文变化**与**尚未提交过的新段**，省略某段等于维持原状。
> 正解：**保留条目、把 `text` 置空**——宿主提交 `The earlier instructions from <段名> no longer apply.`；未提交过的空文本段被跳过。配套段隐藏走同一条路。**别和运行时上下文混用**（上下文快照整体 supersede，删掉即生效）；`retire: true` 条目不能置空。回归 `tests/sections.test.mjs`。

> ⚠️ **通道过滤器必须按 agent 在 `agent/created` 注册**
> 症状：档位里关掉「注入时间采样」后，请求里仍会出现 `source.kind: "time-context"` 的 user 消息；工作区指令却能正常滤掉。
> 根因：`time-context` 是 agent preset 插件，在会话创建时挂载，且用 `prepend` 注册 `agent/pre-step`；它晚于全局监听器注册，unshift 后排到全局过滤器**前面**，追加的时间消息在全局过滤器 `next()` 返回之后才出现。`agent-instructions` 用默认 push（内层），所以能滤掉。
> 正解：`agent/created` 时在 `agent.ctx` 上再注册一次同样的过滤器（`{prepend:true}`）。setup 里挂载的预设插件先于 `agent/created`，此时注册才能包住 `time-context`。全局那份只作兜底。

> ⚠️ **工具引导段与团队协作段都不是按工具可见性产出的**
> 症状：Chat 档位把工具全部隐藏/关闭后，system 提示里仍追加 pwsh / jobs / goal / workflow 引导文本；关掉协作组后 `team:policy` 仍整段注入。
> 根因：`tool-pwsh`、`tool-jobs`、`tool-goal`、`tool-workflow` 注册无条件静态 text；`team:policy` 的 `text` 只按 `ctx.agentTeams.isEnabled(agent)` 出正文，与工具 restrict 无关。
> 正解：强绑定来源状态，不单独配置。`hiddenToolGuide` / `hiddenCompanionSection` 在同一 assemble 过滤器里按终态撤回（复合段走 `tool-guides.ts` 别名组与成员表、`mcp:*` 按 `effectiveServerState`、`team:policy` 等走 `COMPANION_SECTION_MEMBERS`）。**判定统一交给 `effectiveState`，不要先用「组 = OFF」短路**（工具级 `force` 能提回成员）。验证：`tests/host.test.mjs`、`tests/sections.test.mjs`、`scripts/smoke.mjs`。

> ⚠️ **stream 只看 `text-delta` 会把中止/报错当成成功，还会把半截译文永久缓存**
> 症状：长描述翻译后显示「翻译失败」却看不到原因；或某段描述之后一直显示一句被截断的译文，再点也不重翻。
> 根因：宿主 `llm` 服务把供应商报错和中止都只放进终止的 `finish` chunk（不抛异常），只累加 `text-delta` 的消费方看不到失败；半截结果会被永久写进缓存。
> 正解：`host/translations.ts` 的 `finishFailure` 判读 `finish.reason`——`error` / `aborted` / `max-tokens` 一律抛带原因的错且不写缓存。回归 `tests/translations.test.mjs`。官方 `translator` 显式设了 `reasoningEffort: 'off'` + 8192 输出预算，本插件按用户要求不设上限，不要加回去。
