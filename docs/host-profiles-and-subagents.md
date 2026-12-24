# Host 档位生命周期、对外服务、子代理与预设迁移

本文档承接 [`src/host/AGENTS.md`](../src/host/AGENTS.md) 拆出的会话生命周期、`sessionContextProfiles` 服务、子代理继承、预设与迁移机制及坑库；跨模块构建与热重载见 [`AGENTS.md`](../AGENTS.md)。

## 生效边界（`agent/created` / `tools/change` / `agent/disposed`）

- **根会话**：`agent/created` 时有会话记录就按记录套用；空白新会话按**会话工作区**（`session.header.cwd` 的规范化键，Host 在 `host/state.ts` 的 `lastUsedFor` / `recordLastUsed` 里维护）的最近选择套用并记录，工作区没有记录时按 `none` 起步、不回落其它工作区的 `lastUsedId`（拿不到 cwd 才用 `lastUsedId` 兜底）。
- **`tools/change` 刷新**：可见工具集合变化时按同一档位**增量**刷新延迟占位与隐藏面（只加新增、撤消失，未变化的工具不重注册）——读表前必须先绕开视图或撤掉本插件自己的 restrict（详见 [`host-tools-and-catalog.md`](host-tools-and-catalog.md)）。
- **fork 认亲**：先读会话头 `parentSession`（side 会话 / 带来源的 rewind 子会话会写，直接给出来源会话 id，零 I/O），没有时才按继承前缀认回来源会话、继承它的档位（`host/fork-inherit.ts`）；认不出来（不是 fork、来源日志不可读、或来源自己没记录）就显式记成 `none`——留空会被客户端当成 `lastUsedId`。
- **已开始的会话**不跟随配置变化，只在用户确认切换时重算。
- **`sessions` 有界保留**：经 `recordSession` 保留最近若干条（上限见 `state.ts`）：宿主 dispose 一个 agent 后同 sessionId 仍可被 resume 复用（切回已有会话 = 同 id 重新 `agent/created`），不能按事件删条目；被淘汰的会话重开时没有记录、又不是新会话，按「不处理」处理。
- **非根分支走 `syncChild(agent)`**：
  - `assignments[sessionId]` 命中且档位存在 → `ensureChannelFilter(agent)` + `await applyTo(agent, profileId)`；
  - 无显式指派且根档位 `inheritSubagents` 开启 → `ensureChannelFilter(agent)` + `applyTo(agent, { inherit: 根档位, rootEntry })`（继承路径无 await）；
  - 否则释放已有 entry 并撤通道过滤器（不写 `sessions` 记录、不参与 fork 认亲与工作区默认档位）。
- **`agent/disposed` 只释放运行时**（`releaseChannelFilter` / `baseline.release` / `environment.releaseEnvironment` / `profiles.release`；同 sessionId 被新 agent 接管时跳过旧清理），不删持久指派——同 id resume 时 `agent/created` 重新套用，持久指派只由服务的 `release()` 或 LRU 淘汰清除（并触发 `onReleased` 重评继承）；重载补挂同样覆盖已指派与继承子代理。

## 显式指派子代理与档位服务 `sessionContextProfiles`（协议 v1）

让子代理按档位运行的唯一入口是对外服务（形状见 `src/host/profiles-service.ts` 与 README 接口表）；根会话与未指派子代理的既有路径不变。

- **注册与依赖**：`apply` 里先 `createProfilesService(...)` 再 `ctx.provide('sessionContextProfiles', api)`；通道过滤器的 `ensureChannelFilter` / `releaseChannelFilter` 由 `index.ts` 注入同一个闭包，不复制第二份过滤逻辑（`HostContext.provide` 按可选方法判形：测试桩/老宿主没有它时只留诊断、服务不注册，消费方按可选服务降级）。服务不是本插件 `inject` 依赖，装/卸它不改变本插件其余行为。
- **方法语义**：
  - `listProfiles()`：按 `state.profiles` 数组顺序返回全部档位摘要（不含 `none`），`description` 用 `profile.description ?? ''`、`workspaceInstructionsOff` = `channels.workspaceInstructions === OFF`。
  - `assign(sessionId, profileId)`：用 `normalizeSessionId` 去空白（空键/超过 `SESSION_ID_LIMIT`/`__proto__` 或空 profileId 抛 Error 带 `code = 'SESSION_CONTEXT_INVALID_ARGS'`）、未知档位或 `none` 抛 `code = 'SESSION_CONTEXT_UNKNOWN_PROFILE'`；**live 根会话（`kit.isRootAgent(agent) === true`）在写 `assignments`/落盘之前直接抛 `SESSION_CONTEXT_INVALID_ARGS`**（冷会话/未创建会话仍可预指派），写 `assignments` 并 `persistSoon()`；若该 sessionId 有 live 子代理则 `ensureChannelFilter(agent)` 后把 `await profiles.applyTo(agent, profileId)` 放进该会话的串行队列——`applyTo` 抛错原样带给调用方且**不回滚**指派，错误后队列仍可继续。
  - `setRootProfile(sessionId, profileId)`：给根会话写 `sessions` 记录并 `persistSoon()`（sessionId 走 `normalizeSessionId`，非法抛 `SESSION_CONTEXT_INVALID_ARGS`；profileId 去空白后允许 `'none'` 或已有档位 id，空/非字符串/未知抛 `SESSION_CONTEXT_UNKNOWN_PROFILE`）；**live 非根子代理在写记录前拒绝**（`SESSION_CONTEXT_INVALID_ARGS`，子代理档位只能 assign/release），有 live 根 Agent 时立即 `await applyTo`（失败原样抛、已写记录不回滚），冷会话只写记录供 `agent/created` 根分支套用；**不调 `recordLastUsed`**（不改 `lastUsedId` / `lastUsedByWorkspace`）；协议 v1 不变，消费方按 `typeof setRootProfile === 'function'` 特性探测。与 `routes.ts` 的 `handleSession` POST 共享导出的 `applyRootProfileRecord`（记录 → 可选 `recordLastUsed` → `persistSoon` → `applyTo`，`recordLastUsed` 仅路由经回调触发）。
  - `release(sessionId)`：同步清 `assignments` 并 `persistSoon()`、推进该会话代次使在途 assign 失效，对 live 非根 Agent 调 `releaseChannelFilter` + `profiles.release`（不释放 baseline 段——它按 agent 注册、取值动态；环境事实保留；不动根会话）并触发 `onReleased` 让上层同步重评自动继承。
  - `assignmentOf(sessionId)`：走 `effectiveAssignmentOf`（只读有效指派：去空白、键安全、档位存在；不回退根 `sessions`）。
  - `currentProfileOf(sessionId)`：走 `currentProfileIdOf` 的候选序 `applied > 有效 assignments > 根 sessions`，逐候选跳过空/`none`/已删档位并继续回退。
- **状态与 LRU**：
  - `VERSION` 升到 v6（v5 引入 `assignments: Record<sessionId, profileId>`，v6 从 `other` 拆出 `cua` 组）。
  - `normalizeState` 接受 v2/v3/v4/v5/v6，旧状态只补空 `assignments`、v6 迁移时旧档位 `groups.cua` 缺省则沿用旧 `groups.other`（`on` 不落盘）、工具级 `tools.cua` / `tools.cua_run_code` 覆盖原样保留、不改任何档位的值。
  - `assignments`（默认 `{}`）读入丢弃空键/空值/`none`/未知 profile、超过 `SESSION_ID_LIMIT` 与 `__proto__` 的条目（键与值都去空白，`Object.hasOwn` 读），并按 LRU 保留最近 500 条（最近写入在尾、超限淘汰最旧）。
  - `recordAssignment` 重复写入移到最新端、返回被淘汰的 sessionId，`releaseAssignment` 删除（两者同样 trim、拒绝 `__proto__`/超长键）。
  - **LRU 淘汰等价 release**：`assign` 对被挤掉的会话同样推进代次并撤销其 live 子代理的运行时套用（在途 assign 恢复后也会自行回收）。`sessions` 与 `assignments` 互不替代：前者是根会话记录，后者只表达「显式指派的子代理用哪个档位」。
- **并发与失败清理**：
  - 同一 sessionId 的 live 套用按调用序串行（前一项失败不阻塞后续项），每个 assign / release / LRU 淘汰推进该会话代次。
  - assign 在 `await applyTo` 期间被取代时，恢复后 `isStale` 命中就撤销它刚套上的运行时（只撤自己那份 `applied`）、不留僵尸 applied，`discardStaleApply` 精确比对 profileId 且排除继承 entry（避免旧 assign 拆掉已恢复的继承运行时）；`release` 不等待队列、仍同步清指派并撤当前运行时。
  - `applyTo` 的注册阶段全程 `try/catch`：占位、`restrict`、宿主视图、`setHosts` 与段/上下文/ask disposers 中任一步抛错，按注册逆序全部撤销后记 `applyTo` 诊断并原样 rethrow（`applied` 不更新）；成功路径不变。
- **根门分叉**：
  - `agent/created` 对全部 agent 仍 `environment.applyEnvironment` + `baseline.apply`；非根分支统一走 `syncChild(agent)`。
  - `tools/change` 增量 `refresh` 对继承 entry 用 `entry.inherited.effective`。
  - `channelFilter` 以 `discover = 根会话 || 有效显式指派` 决定观察/自动决策，继承子代理只按派生 channels 与行为开关过滤。
  - `profileOf(agent)` 对继承 entry（`entry.agent === agent && entry.inherited`）直接返回 `entry.inherited.effective`，其余先取 applied 的有效值（`validProfileIdOf`，坏值跳过），根会话回落 `recordedProfileIdOf`（`sessions` 记录），显式指派子代理回落 `effectiveAssignmentOf`。
  - `baseline.baselineFor` 对非根优先用继承 entry 的 `effective.baseline`，否则先 `validProfileIdOf` 校验自身 applied、跳过后再看 `effectiveAssignmentOf`，最后沿 `rootSessionIdOf` 取根档位（断链/成环返 null，`profileIdForSession` 对 applied 做有效性校验、坏值回退 `sessions` 记录），未指派且未继承子代理仍跟随根。
  - `agent/disposed` 先按 `current.agent !== agent` 跳过被同 sessionId 新 agent 接管的旧清理，`profiles.release` 非 quiet 只撤同一 agent 持有者，`environment.releaseEnvironment` 同样按 agent 持有者比对。
  - `handleSession` POST 遇到 live 非根 Agent 回 400 `{ ok:false, error:'子代理会话的档位由显式指派决定，不能直接切换' }`，命中子代理历史快照（无 live）回 409，均不写 `sessions`/`recordLastUsed`、不 `applyTo`；无 live 且无历史记录的冷会话保持旧行为；GET 空 id 400、返回 live 状态或历史快照/`unavailable`。
  - `autoContinueOnMaxTokens`、根面板 `snapshot.live`/`promptCatalog` 的根集合仍只根；`tools/change` 增量刷新遍历 `applied` 已自然包含子代理与继承 entry，`exclusive` 干跑本就按 agent。
  - 回归：`tests/profiles-service.test.mjs`、`tests/profiles-apply.test.mjs`、`tests/baseline-runtime.test.mjs`、`tests/routes.test.mjs`、`tests/subagent-inherit.test.mjs`。

## 子代理自动继承（`inheritSubagents`）

- 纯函数 `childProfile(source)`（`src/host/subagent.ts`）：只保留协议工具（强制 `FORCE`，含 `wait_agent`，不强行暴露 `interrupt_agent`）、保护宿主与 `workspace-mods` 子代理上下文/段及 `/^tool:.*:depth$/`、清空预设人设并只继承四类通道（`workspaceInstructions` / `timeContext` / `skill-catalog` / `workspace-sidebar-instructions`）；其余工具/组/上下文/段按根档位派生。
- 行为开关：`autoContinueOnMaxTokens`、`askUserTimeout` 与 `autoBlockNewChannels` 不继承；`repairToolArgumentQuotes`、`dedupeReadInstructions`、`injectedFirst`、`injectDuplicateSkills`、`dedupeSkillToolResults` 与 `windowsPathNote` 随根档位继承。
- 触发点：`agent/created`、`agent/disposed` 后的重装补挂、子代理 `turn/start`（无显式指派时才重评，`sameRoot` 按根 applied entry 引用判变，保存无关配置不打断前缀缓存）、显式指派 `release`/LRU 淘汰后的 `onReleased`。
- 继承路径 `applyTo` 无 await（先于 `ToolStep.capture` 完成），绝不写 `assignments` / `sessions` / 工作区默认；显式指派始终优先。根档位切换后新 `rootEntry` 让下一轮 `turn/start` 重建子代理工具面/上下文；关闭继承立即 `release` + 撤通道过滤器。
- 最后一轮展示快照存 `$DSH_HOME/session-context-config-history.json`（`src/host/session-history.ts`：LRU 上限 150、400ms 防抖原子写、teardown `flush()`；只在 `turn/end` 采集，`agent/disposed` 时作用域已销毁）。

## 默认预设与状态版本兼容

- `DEFAULT_PROFILES` 有 6 个**插件通用**模板，数组顺序即插件版本里的显示顺序：
  - `full`：文件/搜索/skill 入口/平台直接加载；Web 搜索/抓取、终端、交互、协作、编排、目标、调度、MCP、插件开发、CUA 与第三方工具延迟；附加规则、自定义寄语与行为增强全开。
  - `standard`：在 full 基础上关调度与插件开发。
  - `balanced`：在 standard 基础上关协作与编排，关子代理深度/身份上下文。
  - `lite`：文件/搜索/skill 入口直接加载；`web_search`/`web_fetch` 与终端/交互/目标/MCP/第三方延迟；关平台、CUA、插件开发、调度、协作与编排，禁用 `create_goal`/`todo_write`；`skill` 组 `defer` + 工具级 `force` 提回 `skill`；人设用 `LITE_PROMPT` 后缘关闭，附加规则全关，环境事实开启。
  - `zen`：仅文件/搜索直接加载；终端/交互/目标延迟；其余工具组关闭；`LITE_PROMPT`，附加规则全关；关环境事实与 workspace-mods 扩展上下文——可经命令行获取且非所有任务必需的信息不默认注入；保留 `ui:deliverable-file-references` 段提供链接格式说明；`autoBlockNewChannels` 开启。
  - `chat`：全关，双人设槽关闭，`autoBlockNewChannels` 开启。
- 六档统一关 `harness:source` 与 `app:web-surface`；Full / Standard / Balanced 保留 `sandbox:policy` / `approval:policy` 并保留 `web_search`/`web_fetch` 为显式 `defer`（MCP 未关闭的档位都有等效 MCP 工具），Lite / Zen 关子代理深度与身份上下文，Zen / Chat 额外关环境事实与 workspace-mods 扩展上下文，Chat 还关 `sandbox:policy` / `approval:policy` / 工作目录与交付物引用段。`sandbox:policy` / `approval:policy` 按会话动态生成、命令行取不到，是模型判断权限边界与要不要重试的唯一来源；`apply_patch` 不再做个人 `off`，随 `files` 组终态。
- **它们不是用户当前配置的副本**：首次安装由 `defaultState` 克隆；新建下拉通过 `/api/state` 的 `defaults` 读当前插件版本，复制成 `custom-*`。
- **`normalizeState` 的旧版本→当前版本（v6）只做结构迁移**（prompt 双槽位、contexts 旧字段、缺失的新字段、version、v5 补空 `assignments`、v6 从 `other` 拆出 `cua` 组状态），**不替换任何档位的名称/组/提示词/开关，也不新增内置模板**。
- 组划分按工具名前缀写在 `constants.ts`；`mcp` 除 `mcp_connector_`/`mcp__` 前缀外还收三个**共享**资源工具（名字不带 mcp 前缀，由 mcp-resources 包在 scope 里有首个 provider 时注册；留在 `other` 会让 MCP 组开关漏掉资源能力，而宿主 `mcp-resource-servers` 段会点名它们）。
- **Computer Use 独立成组**：`cua`（仅 ptc 预设的原始工具）与 `cua_run_code`（其余预设的程序入口）都归 `cua` 组，组级开关跨预设统一管理（完整/精简/Lite 延迟，极简/Zen/Chat 关闭）；`run_code` 是 PTC 的宿主保留名、归 `other` 组，档位改不动它，讲它用法的 `tools:ptc-only` / `tools:sdk` 引导段也恒保留。**不要为执行方式建组**：组是功能分类，一个「关 PTC」开关会连带关掉同组的功能工具。
- **Chat 是「全关」档**：除了工具与上下文，还要显式关 `skill-catalog` 通道（`plan:policy` / `plan:status` 是配套段，编排组关闭后随 `exit_plan_mode` 终态自动撤回）——漏一项就不是全关，`tests/sections.test.mjs` 用一份「已知段 + 配套段」清单断言装配结果为空（唯一例外是宿主保留名的 PTC 引导段）。

## 关键技术边界与坑

> ⚠️ **宿主没有 `ctx.agents.roots()`，根会话判定必须看会话头**
> 症状：宿主日志刷 `[session-context-config] roots: ctx.agents.roots is not a function`（单次宿主运行里 792 条），而「档位只作用于根会话」实际失效——子代理也被套上了档位与通道过滤。
> 根因：AgentRegistry（按 checkout 复核）只有 `get` / `list` / `turnBoundaryOf` / initiator 面，没有 `roots`（rc.2 起移除）；旧实现每次调用都抛 TypeError，被 catch 吞掉后恒返回 `true`，错误只留在日志里。
> 正解：`isRootAgent` 按会话头判——子代理 `header.origin === 'subagent'`；fork 会话即使带 `parentSession` 也没有 origin（桌面 UI 的 fork 连这个字段都不写：`session-controller` 的 fork 只写 `{ cwd, isSeeded, agentPreset }`），仍是根会话；拿不到会话信息时保守按根处理。回归：`tests/sessions.test.mjs`（假 ctx 的 `agents.roots` 直接抛，断言一次都不碰）。
> 教训：宿主服务面按名字猜会静默降级——`catch` 后回退一个「看起来安全」的默认值比抛错更难发现；新增服务调用先对 checkout 的类定义核方法名。

> ⚠️ **来源 id 只有 side 会话写：普通 fork 仍只能靠日志前缀认亲**
> 症状：想让 fork 出来的会话继承来源会话的档位，但新会话里拿不到任何「来自哪个会话」的标识。
> 根因：`session-controller` 的 fork 只有 **side 分支**会写 `origin: 'side'` + `parentSession: <源会话 id>`（`commands.ts` 的 fork 里 `...(request.origin === 'side' ? { origin, parentSession: request.sessionId } : {})`）；桌面 UI 的普通 fork 只写 `{ cwd, isSeeded, agentPreset }`。seed 只有源会话 `0..boundary` 的事件拷贝 + `session/end-seed {inherited:true}` + 合成 fork closers。
> 正解：**先读会话头 `parentSession`**（字符串、非空、不等于本会话 id）——有就直接拿它查档位记录：查到就用；查不到返回 null（调用方记「不处理」），**不回落指纹**：会话头是权威身份，此时再猜可能命中无关会话而继承错档位。这条快路径不碰任何日志接口，`eventAt` / `snapshotEvents` 被移除时照样能认亲。没有 `parentSession` 时才走**继承前缀**——比较前 `inheritedEventCount` 个事件的 `seq|type|time`（每事件独立打点，整段逐条相等只可能是拷贝；实测一个 143 事件前缀在本地全部会话日志里唯一命中源会话）。先扫 `ctx.agents.list()` 的活会话（`session.eventAt` 逐条比，零 I/O），不命中再按 `sessionQuery.listSessions()`（带超时信号）的最新优先顺序用 `readSession`（回退 `observeSession` 租约）读有限条已结束会话的日志（数量与时长都有上限）。同一前缀有多个命中时取 `createdAt` 最新的那个。**前缀短于 3 个事件、或 `header.isSeeded !== true` 都不走指纹**：三元组指纹在极短前缀上可能被同毫秒创建的两个无关会话撞上。`eventAt` / `snapshotEvents` 都缺失时留一条 `fork:log-reader` 诊断，不让继承静默失效；继承来的档位 id 若已被删除，按「不处理」而不是记一个幽灵档位。
> 验证：`tests/session-decision.test.mjs`。

> ⚠️ **「没套档位」必须写成 `none` 记录，不能留空**
> 症状：会话 chip 显示「完整」、弹层显示「开启 49 · 延迟 0 · 关闭 0」、每个工具都「开启」，但该会话的请求里一个 `【延迟】` 占位都没有；用户据此以为「完整档位注入了/屏蔽了什么」，还会把宿主自己的「工具已更新 · 移除 N 个」卡片算到本插件头上。
> 根因：`sessions` 没有记录时客户端回落 `lastUsedId`（那只是「新会话会用的默认档位」），`/api/session` 也把 `sessions[id] ?? lastUsedId` 当本会话的档位；而弹层的三态数字只统计**已应用**的 plan——没应用的会话恒「全开启」，读起来就像某个档位真的生效了。
> 正解：认不出来/没有决策时一律 `recordSession(..., 'none')`（显式「不处理」）；`/api/session` 与 `/api/state` 的 `live[]` 返回 `applied`（有 applied 条目且不是 `none`），且**不再回落 lastUsedId**；客户端按 `applied` 显示「不处理 / 未套用」、工具态标「原样」，旧 Host 缺该字段时按「已套用」保持旧行为。
> 验证：`tests/session-decision.test.mjs`、`tests/routes.test.mjs`。

> ⚠️ **更新插件不能改用户配置，迁移只能做结构转换**
> 症状：改了 `DEFAULT_PROFILES` 或更新插件后，配置页里的 `full/standard/balanced` 没变；或反过来担心用户档位被新预设替换。
> 根因：`session-context-config.json` 的 `profiles` 是**用户配置**，`DEFAULT_PROFILES` 只在没有状态文件（`defaultState`）时使用；旧版本迁移只转换字段结构（含 v5 补空 `assignments`），不替换任何档位的值。
> 正解：默认预设只作为新建下拉的模板，更新插件不改用户配置；不要为了同步预设去改迁移、升 state VERSION 或写用户 state。旧状态迁移的验收口径是「用户值原样保留」，不是「换成新内置值」。
> 验证：`tests/sections.test.mjs` 的 v3→v6 用例、`tests/profiles-service.test.mjs` 的 v5→v6 用例；`GET /api/state` 的 `defaults` 是 6 档，`profiles` 是用户档位。

- **webServer 路由不自带鉴权**：宿主 webServer 对直接 `register` 的路由不替插件做业务判定，每个 handler 必须先过 `ctx.connection` 的 `admit`（rc.1 起就有；master 删除 `requestRejection` 后只剩它，插件保留其兜底分支）；宿主无 connection 服务才回退回环 Host 校验。POST 另要求 `application/json`，掐掉 text/plain 简单请求的跨站提交。
- **未 inject 的服务不能用属性访问**：`Reflect.get(ctx, 'connection')` 与 `ctx.connection` 一样会触发 Cordis 的注入检查，`connection` 是可选的、不在 `inject` 名单里，配置页会打不开（`cannot get property "connection" without inject`）。正解：可选服务一律走 `ctx.get(name)`（缺失返回 `undefined`），方法先判存在。验证：`Invoke-WebRequest http://127.0.0.1:<port>/session-context-config/api/state` 应得到 **401**（栅栏拒绝），而不是 400 的注入错误。
