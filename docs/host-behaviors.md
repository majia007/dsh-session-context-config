# Host 八项「DSH 默认行为」改写

本文档承接 [`src/host/AGENTS.md`](../src/host/AGENTS.md) 拆出的八个默认行为开关的 Host 实现机制、取舍与边界；跨模块构建与热重载见 [`AGENTS.md`](../AGENTS.md)，`inheritSubagents` 的派生与历史快照见 [`host-profiles-and-subagents.md`](host-profiles-and-subagents.md)。

## 通用语义与作用域

- 八个开关语义统一为「**开启 = 本插件介入、关闭 = 宿主原样**」（面板用 `role="switch"`）。
- 开关挂在档位下；根会话按自己的档位生效，显式指派的子代理按指派档位生效，自动继承子代理按派生 `childProfile` 生效（`autoContinueOnMaxTokens`、`askUserTimeout` 与 `autoBlockNewChannels` 不继承；`repairToolArgumentQuotes`、`dedupeReadInstructions`、`injectedFirst`、`injectDuplicateSkills`、`dedupeSkillToolResults` 与 `windowsPathNote` 随根档位继承）。切档位时重新计算。

## 逐项机制与边界

### 1. `injectedFirst`（注入消息前置，默认关）

- pre-step 过滤器只把 `LEADING_CONTEXT_KINDS` 白名单（工作区指令 → 技能目录 → 运行时快照，**数组顺序即发送顺序**，同类内保持宿主顺序）前移到其他消息之前，跨会话时这些块（实测一次 ~2.5 万字符）能落进共享前缀。
- **白名单不是「所有非 user 消息」**：`time-context` 每轮重新采样、前移没有缓存收益还会把时间戳放到它所描述的消息之前；`skill-invocation` 技能正文（宿主刻意贴着模型回答）、运行期通知与未知/新插件 kind 都保持宿主顺序。没有用户消息的批次（工具续跑）不前移。
- 改的是落盘顺序（`agent.ts` 的 `step()` 按 `decision.messages` 数组顺序 append），只影响新提交批次、不重排历史；`runtime-context` 占位按位置被替换成新快照，重排不影响其 supersession。

### 2. `injectDuplicateSkills`（用户 `/技能名` 注入去重，默认关=注入）

- 用户消息里任意空白边界的 `/name` 会让宿主 tool-skill 无条件注入整份技能正文；若模型此前已用 `skill` 工具加载过同一技能，同一串文本会出现两次。
- 开关为 `false` 时在同一个 `agent/pre-step` 过滤器里按**逐字相等**剔除重复的那一份：判据取 `session.deriveMessages()`（压缩/替换掉的正文查不到 → 保留注入，不丢指令），拿不到会话或派生失败时不去重。
- **不要改成「本会话加载过就跳过」的记账式判定**：压缩后会把指令永久删掉。旧状态字段 `dedupeSkillInjection: true` 读入时按相反语义迁移成 `injectDuplicateSkills: false`（回归 `tests/host.test.mjs`）。

### 3. `dedupeSkillToolResults`（`skill` 工具结果去重，默认关）

- 工具结果是宿主的 `tool/result` 事件，pre-step 过滤器看不到，落点是 `tools/post-execute`（按 `exec.agent` 作用域派发；root ctx 注册必须带 `{ global: true }`）。
- 命中可见历史就把这次结果的 `content` 换成一行提示（`{ kind: 'accept', content }`），判据用 `visibleTexts`（`deriveMessages`，压缩后重新给全量）；拿不到历史、结果是错误、或别的插件已阻断/改写正文时不介入。
- **不要在 agent 作用域重注册同名 `skill`**：宿主按定义身份判断技能工具是否可见，遮蔽会连技能目录一起弄没（见 [`host-tools-and-catalog.md`](host-tools-and-catalog.md)）。

### 4. `dedupeReadInstructions`（已读工作区指令去重，默认关）

- 宿主 `agent-instructions` 在文件触碰（read/write/edit）后会把目录链上的 AGENTS.md 以 `Additional instructions from:` 再注入一次；模型此前已用 read 整份读过同一份全文时，这次就是纯重复。
- 落点分两半：`tools/result` 记录整份读取（`host/instructions.ts` 的 `wholeFileRead`：结构化输出 `offset === 1`、行号连续；完整覆盖全部行，或因单行/字节/行数上限只返回前段——后者要求参数没显式 `limit` 到部分行；`canTrack` 在 `index.ts` 传入「根会话或 `profileOf` 非空（已指派或继承档位）」；未套用档位的子代理与 PTC 嵌套 read 不记），pre-step 过滤器（`pruneInstructionMessages`）按「路径 + read 可见内容指纹」剔除 `Additional` section。
- **判据必须带内容指纹，不能只看路径**；剪枝前还要核对读取证据仍在该会话可见面里（`surface.nodes` + `eventAt`）；压缩/替换移走后允许宿主重新注入。
- **截断不能直接判成没读完**：记录里存 read 可见行、`coveredLines`/`totalLines` 与单行上限 `lineCap`——行内截断时按同一上限重渲染注入正文再比指纹；字节上限截断时只比已读前段并要求注入正文总行数等于读取时的 `totalLines`。整条注入被剪掉后宿主仍按 `source.changes` 视为已发，未读尾部不会补发（已知取舍）。局限：只改被截断行尾或未读尾部内容（行数不变）时指纹看不出。
- 注入正文先还原宿主 `escapeInstructionFrameBody` 的 `<\/system-reminder>` 转义再比对；`Updated` 与 `Instructions removed` 永远保留。记录是进程内、按会话的（`agent/disposed` 清理），不落盘。回归 `tests/instructions.test.mjs`。
- 契约依据（DSH 升级后复核）：`packages/context/agent-instructions/src`（`index.ts`、`render.ts`）、`packages/fs/tool-fs/src`（`read.ts`、`read-render.ts`）。

### 5. `askUserTimeout` / `askUserTimeoutMode`（`ask_user_question` 等待改写，默认不介入）

- `-1` 关闭超时（无限期等待，卡片仍带调用 id：断线后保留、草稿不丢、提交失败可见）；`N>0` 走 `askTimed`，到点按 `askUserTimeoutMode` 落地：
  - `pending`（缺省）：返回 pending——超时只结束这一回合的等待，问题留在投影 `continued` 里仍可回答，模型被告知「用户之后可能回答、答案会作为消息补进会话」。
  - `auto`：**不返回 pending**，按题目自己的推荐项（label 含 `Recommended`/`推荐`，没有则第一项）立刻组装答案批次，投影随之 settle——卡片消失、迟到答复入口 `answer()` 之后也答不了。标记只能放 `custom`（`[auto]` 开头，因为答案条目 schema 是 `additionalProperties: false` 且投影 strict 解析），所以工具描述里必须声明 `[auto]` 含义（两种模式尾句互斥）。无候选选项的题回 `[auto] … unanswered`。
- **落点是 agent 作用域同名工具遮蔽**（不是改 preset：desktop 组合里该工具由 preset `config.plugins` 数组装配，补丁会把整份 preset 冻进 profile patch）。
- **安全阀**：`host/ask-shadow.ts` 按 `parameterStructure`（skeleton 后键排序）与**两份基线（legacy 与 timed）**比对，都不匹配才判 `reason: 'schema'`。基线形状是 `defineTool` 编译后的 JSON Schema（父节点 `required: [...]` 数组），不是书写形态。
- 遮蔽替换 `execute`/`output`/`description`，**声明层 `parameters` = 官方参数 + 可选 `timeout`（`TIMED_WAIT_PARAMETER`）**：宿主 `userQuestions` 投影据此判定会话是不是 timed；`execute` **不读** `args.timeout`（始终以档位配置为准）。工具在本会话不可见时 `register` 返回 `null` 静默跳过（防止复活被隐藏工具）。
- 档位把 `ask_user_question` 设为「延迟」时，改写与占位**合并成一份定义**（`ask.compose(definition, timeoutSec, { summary })`）：宿主视图路径由 `createHostView` 的 `derive` 直接产出；旧路径合并成一份 agent 作用域注册（失败退回纯占位）。
- 面板只在 `askUser.reason === 'schema'` 时禁用控件，校验通过时不显示状态行。回归 `tests/ask-shadow.test.mjs`。

### 6. `autoContinueOnMaxTokens`（输出截断后自动续轮，默认关）

- **落点是 `session/event` 的 `turn/end` 事件**（裸 `ctx.on('session/event')`，无 `global:true` 选项；宿主没有 `ctx.on('turn/end')`）。
- 事件不带 agent / sessionId / cwd：按 `session.id` 走 `ctx.agents.get(id)` 找 agent 并校验 `agent.session === session` 对象身份，再按 `profileOf(agent)` 判档位开关与根会话（子代理不续轮）。
- 判据：`event.type === 'turn/end' && event.data.reason.kind === 'max-tokens'`（未知 kind 一律按非超长、清零不续）。纯记账在 `host/max-tokens-continue.ts`：`streak < 3` 才续、达 3 停，任何非超长 kind 清零；进程内不落盘，`agent/disposed` / 关开关 / teardown 释放。
- 续轮消息手工构造 `UserMessage` 形状（`source.kind: 'session-context-config:auto-continue'`，不冒充人类 `'user'`），不进面板「其他注入消息」清单（`injected.ts` 的 `SKIPPED_KINDS`）。
- **排队输入优先**：`agent.inbox.nextTurn` 已有排队输入时不追加「继续」；本次超长照常计入连续次数。
- 已知局限：宿主的 `max-tokens` 在一轮内是 sticky 的（`agent-loop` 的 `turn()`），若超长步之后还有下一步正常结束，轮次结束原因仍是 `max-tokens`，仍会续一轮。回归 `tests/max-tokens-continue.test.mjs`、`tests/injected.test.mjs`。

### 7. `repairToolArgumentQuotes`（工具参数闭合双引号错位修复，默认关）

- **落点是 `llm/stream` waterfall（必须 `{ global: true }`）**，不是 pre-step——参数校验发生在适配器内部（DeepSeek Messages 在 `block-end` 带原始参数、`message_stop` 校验抛 `INVALID_TOOL_ARGUMENTS`；pi-ai 跳过 `block-end` 只在 `tool-call-delta` 累积并在末尾抛同码，由 `LlmRuntime.stream()` 归一成 error `finish` chunk）。
- 纯逻辑在 `host/tool-args-repair.ts`：只在参数不是合法 JSON 对象时尝试，只识别「闭合双引号提前落在内容字符之前」（引号后是空白或 `,:{}[]`、转义与引号本身保守放行），改完必须 `JSON.parse` 成普通对象才采用。
- DeepSeek Messages 直接改写 `block-end` 的 `block.arguments`；pi-ai 在出错 `finish` 前补 `block-end`（要求 id/name 非空），仅当**所有**出错调用都修复成功（`unrepairedCount === 0` 且至少修了一个）才把错误 finish 换成 `{ kind:'tool-calls' }`，否则原 finish 放行；正常 finish 原对象不动。
- 门控按 `options.sessionId` → `kit.agentFor` → `profileOf(agent)`（根会话、显式指派或继承档位的子代理按各自档位）。
- 已知边界：修复成功的那条回答没有提供商原生 replay metadata；DeepSeek Messages 路由校验在 usage 上报之前，这次请求没有 usage（本轮统计少计）。回归 `tests/tool-args-repair.test.mjs`。

### 8. `inheritSubagents`（子代理继承当前档位）

见 [`host-profiles-and-subagents.md`](host-profiles-and-subagents.md)「子代理自动继承」。
