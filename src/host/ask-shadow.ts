/**
 * `ask_user_question` 的档位级改写:在 agent 作用域注册一份同名工具,遮蔽宿主/preset 里的原注册。
 *
 * 为什么这么改:宿主的 ask 工具由 agent preset 装配(config.plugins 里的一行),preset 的
 * plugins 是数组、loader 的 patch 方言只能整体替换数组,按插件 id 打补丁会把整份 preset
 * 冻进 profile patch(挡住上游更新,新模式也不跟随)。tools 注册表本身支持「作用域注册遮蔽
 * 全局同名」,所以档位在自己的 agent 作用域注册一份即可:per-session 生效、不落盘、
 * 新模式/新 preset 天然覆盖。
 *
 * 安全阀(用户要求):**先取官方定义再验证参数结构**。参数结构(参数名/类型/required)
 * 与基线一致才遮蔽;不一致时整个配置项停用,由面板给出提示——上游改了 schema 说明调用
 * 契约变了,继续按旧参数解释 args 会静默出错。
 *
 * 只替换 `execute` / `output` / `description`,name 与参数结构始终来自官方定义——唯一的补充是
 * `timeout` 参数声明(见 `TIMED_WAIT_PARAMETER`):宿主要靠它把该会话的 ask 判成 timed,
 * 不声明的话超时返回的 pending 在用户侧没有可回答的卡片。
 */
import { ASK_TOOL_NAME } from './constants.ts'
import { DEFERRED_DESCRIPTION_PREFIX, placehold, skeleton } from './tools.ts'
import type { AgentLike, HostContext, ToolDefinition } from '../types.ts'
import type { SessionKit } from './sessions.ts'

/** timed 分支返回 pending 时给模型的话:明确「不是跳过」,并说明问题还在界面上、之后仍会收到回答。 */
const PENDING_NOTICE = 'No answer batch arrived before the timeout. This is pending, not a skipped answer. '
  + 'The questions stay in the user\'s interface and remain answerable. Continue useful independent work or stop as appropriate; '
  + 'their reply will arrive later as a user message identifying this callId and the original questions. Do not treat this as permission.'

/**
 * 超时后自动采用推荐项时写在 `custom` 里的话(见 `autoAnswerResult`)。
 *
 * 为什么占用 `custom`:答案条目的 schema 是 `additionalProperties: false`(宿主投影又按 strict 解析
 * 条目),没有第二个字段能承载「这不是用户回答」的说明;`custom` 是唯一能写正文的地方。代价是工具
 * 描述里必须声明这个约定,模型才知道 `[auto]` 的含义——所以 `TIMED_DESCRIPTION_AUTO` 与它成对维护。
 */
export const AUTO_ANSWER_MARKER = '[auto]'

/** 有候选选项、按推荐项自动采用。 */
const AUTO_ANSWER_NOTE = `${AUTO_ANSWER_MARKER} The wait expired, so the recommended option above was adopted instead of the user's answer. `
  + 'This is not a user decision and not permission. The question has left the user\'s interface and will not be answered later — '
  + 'continue on this basis, and state the assumption if that choice matters.'

/** 没有候选选项、无法推荐:如实说明这题没有被作答。 */
const AUTO_ANSWER_UNASKED = `${AUTO_ANSWER_MARKER} The wait expired and this question offers no options to recommend, so it is unanswered. `
  + 'This is not a user answer and not a decision by the user. The question has left the user\'s interface and will not be answered later — '
  + 'pick the most reasonable default, state that assumption, and continue.'

/**
 * 声明 `timeout` 之后,`pending` 模式给模型补的一句:超时只结束等待,问题仍在界面上可回答。
 * 与 `AUTO_WAIT_DESCRIPTION` 互斥——两种模式要让模型收到的结论不一样,说法就必须跟着模式走。
 */
const PENDING_WAIT_DESCRIPTION = ' A pending result means the foreground wait expired; the questions stay in the user\'s interface and remain answerable.'

/** `auto` 模式给模型补的一句:讲清推荐项的判定与 `[auto]` 标记,否则模型不认识那个前缀。 */
const AUTO_WAIT_DESCRIPTION = ' If the wait expires without an answer, the recommended option of each question'
  + ' (the one labelled "Recommended", otherwise the first) is adopted automatically and returned as an answer whose `custom` begins with "[auto]";'
  + ' those questions then leave the user\'s interface and will not be answered later.'

/**
 * 宿主 timed 版 `ask_user_question` 独有的参数名(与宿主
 * `packages/interaction/user-questions/src/projection.ts` 同名同值;不从宿主 import,本包不依赖宿主包)。
 *
 * 为什么必须声明它:宿主的 `userQuestions` 投影按「请求头里 `ask_user_question` 的
 * `parameters.properties` 是否含 `timeout`」判定该会话的 ask 工具是不是 timed,不是 timed 的调用
 * 不进「可回答」投影——N 秒分支到点返回 pending 之后,用户侧就没有可回答的卡片(问题事实上丢了)。
 * 声明它是为了让超时后的结果保留为可回答,不是给模型改等待时长的入口。
 */
export const TIMED_WAIT_PARAMETER = 'timeout'

/**
 * `timeout` 参数的模型可见说明(英文:这份 schema 是发给模型的,宿主 timed 工具的同类文本也是英文)。
 * 实际等待时长由档位配置(`compose` 的 `timeoutSec` 入参)决定,`execute` 不读 `args.timeout`——
 * 用户配的等待不该被模型改写。
 */
const TIMED_WAIT_DESCRIPTION = 'Declaring this parameter is what makes this session\'s ask timed in the UI; the wait length is fixed by the session profile. '
  + 'A submitted value is ignored, so omit it.'

/**
 * 官方 legacy `ask_user_question` 的参数结构基线(经 `skeleton()` 规范化后比较:只比参数名、
 * 类型与 required,不比说明文本——上游改文案不该让配置项停用,改契约必须停用)。
 *
 * **形状是编译后的 JSON Schema,不是 `defineTool` 的书写形态**:作者写的是
 * `{ questions: { type: 'array', required: true } }`,`defineTool` 会编译成
 * `{ type: 'object', properties, required: ['questions'] }`——必填是父节点的数组,
 * 不是子节点的布尔。基线照书写形态写会在第一次真实校验时判成「结构已变化」
 * (实测:面板整项被停用);核对依据是会话记录 `request/header` 里实际发给模型的 schema。
 */
const PARAMETER_BASELINE = {
  type: 'object',
  properties: {
    questions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: true,
        properties: {
          id: { type: 'string' },
          question: { type: 'string' },
          header: { type: 'string' },
          options: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: true,
              properties: {
                label: { type: 'string' },
                description: { type: 'string' },
              },
              required: ['label'],
            },
          },
          multi_select: { type: 'boolean' },
        },
        required: ['id', 'question'],
      },
    },
  },
  required: ['questions'],
}

/**
 * timed 基线:官方定义本身就是宿主 timed 版(参数里已声明 `timeout`)时的判定依据。
 *
 * 就是 legacy 基线 + 一条**可选**的 `timeout: integer`,`required` 不变——宿主 timed 工具把
 * `timeout` 声明为可选(不填就按它自己的默认等待),所以多出来的只是一个属性。
 */
const TIMED_PARAMETER_BASELINE = {
  ...PARAMETER_BASELINE,
  properties: {
    ...PARAMETER_BASELINE.properties,
    [TIMED_WAIT_PARAMETER]: { type: 'integer' },
  },
}

/** 键排序后的稳定序列化:结构相同即字符串相同。 */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    return `{${entries.map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

/** `required` 是集合语义,数组顺序不参与判定(排序只在本地副本上做,不动骨架产物)。 */
function sortRequired(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(sortRequired)
  if (typeof node !== 'object' || node === null) return node
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    out[key] = key === 'required' && Array.isArray(value)
      ? [...value].map(String).sort()
      : sortRequired(value)
  }
  return out
}

/** 参数结构指纹:剥掉说明文本、排序必填集合后按键排序序列化(与 `host/tools.ts` 的 skeleton 同口径)。 */
export function parameterStructure(parameters: unknown): string {
  return canonical(sortRequired(skeleton(parameters ?? { type: 'object', properties: {} })))
}

/** legacy 基线指纹(面板与测试共用;契约不变,面板现状按它展示)。 */
export const ASK_PARAMETER_EXPECTED = parameterStructure(PARAMETER_BASELINE)

/** timed 基线指纹:两种基线命中任一即可改写,只在 `validate` 里用。 */
const ASK_PARAMETER_EXPECTED_TIMED = parameterStructure(TIMED_PARAMETER_BASELINE)

/** 是不是普通对象(schema 的 `properties` 这类;数组与 `null` 都不算)。 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 声明层 = 官方参数 + `timeout` 参数。
 *
 * 官方定义本身就是 timed 形态时原样返回:不重复加、也不覆盖上游自己的说明。
 * **必须在 `placehold` 之前叠加**:延迟占位的参数来自 `skeleton`,先叠加它才会把
 * `timeout: integer` 带进骨架——延迟档位同样要这条声明,否则超时返回 pending 后照样没有可回答的卡片。
 */
function declareTimedWait(parameters: Record<string, unknown>): Record<string, unknown> {
  const properties = isPlainObject(parameters['properties']) ? parameters['properties'] : {}
  if (Object.hasOwn(properties, TIMED_WAIT_PARAMETER)) return parameters
  return {
    ...parameters,
    properties: {
      ...properties,
      [TIMED_WAIT_PARAMETER]: { type: 'integer', description: TIMED_WAIT_DESCRIPTION },
    },
  }
}

/** 改写项的状态;`compatible=false` 时面板禁用控件并显示 `reason`/`message`。 */
export interface AskToolStatus {
  readonly compatible: boolean
  /** 机器可读原因:`ok` / `missing` / `deferred` / `schema` / `unavailable`。 */
  readonly reason: 'ok' | 'missing' | 'deferred' | 'schema' | 'unavailable'
  /** 面向用户的一句话说明。 */
  readonly message: string
  readonly expected: string
  readonly actual: string | null
}

/** 宿主 ask 工具的定义最小面(只用到这些字段)。 */
interface AskDefinition {
  name: string
  description: string
  parameters: Record<string, unknown>
  output: { schema: Record<string, unknown>; render(args: unknown, value: unknown): Array<{ type: 'text'; text: string }> }
  isConcurrencySafe?: () => boolean
  execute(args: Record<string, unknown> | undefined, exec: ToolExecContextLike): Promise<unknown>
}

/** 宿主的 userQuestions 服务面(可选服务;缺失时整项不可改写)。 */
interface UserQuestionsService {
  ask(request: unknown): Promise<unknown>
  askTimed?(request: unknown, callId: unknown, timeoutMs: number): Promise<unknown>
}

/** 工具执行上下文的最小面(宿主 ToolRunContext 的子集)。 */
interface ToolExecContextLike {
  agent?: AgentLike | null
  signal?: AbortSignal | undefined
  callId?: unknown
}

/** 组装选项:延迟档位要保留占位形态(摘要 + 骨架参数),只换执行分支。 */
export interface AskComposeOptions {
  /** 有值时按延迟占位注册:描述写成「【延迟】摘要」、参数只留骨架;执行与输出仍是改写版。 */
  summary?: string
  /**
   * 超时后的落地方式:`true` = 按推荐项自动结算并让问题出队(见 `constants.ts` 的 `AskTimeoutMode`)。
   * 只在 `timeoutSec > 0` 时有意义。
   */
  autoAnswer?: boolean
}

/** 改写运行时:状态查询、定义组装与按 agent 注册/撤销。 */
export interface AskShadowRuntime {
  /** 当前能否改写(取一份官方定义校验参数结构);面板据此禁用控件。 */
  status(): AskToolStatus
  /**
   * 组装一份可直接注册的定义(不做注册)。
   *
   * 延迟档位下同一作用域只能注册一次同名工具,而延迟省的是说明文本与参数说明(执行器不占
   * token),所以两份合成一份:占位形态 + 改写执行。工具被注入的档位用官方完整形态(参数只多
   * 一条 `timeout` 声明,见 `declareTimedWait`)。
   *
   * @param definition - 官方完整定义(注册表里的那份;延迟档位取工具表里的真定义)。
   * @param timeoutSec - `-1` 关闭超时;`N>0` N 秒后按 `options.autoAnswer` 落地。
   * @param options - 传 `{ summary }` 走占位形态;`autoAnswer` 决定超时后返回 pending 还是自动结算。
   * @throws 参数结构与基线不符、或宿主没有 userQuestions 服务时抛错(调用方记诊断并降级)。
   */
  compose(definition: unknown, timeoutSec: number, options?: AskComposeOptions): ToolDefinition<unknown>
  /**
   * 为该 agent 注册遮蔽工具(工具已被注入的档位用)。
   *
   * 工具在这个会话里不可见(本档位把它隐藏了、预设根本没挂载它、或已注册成延迟占位)时
   * 返回 `null`:没有可改写的对象,不是错误——此时注册遮蔽反而会把被隐藏的工具复活成
   * 可见工具(agent 作用域自己的注册不受 restrict 约束)。
   *
   * @param agent - 目标根会话。
   * @param timeoutSec - `-1` 关闭超时;`N>0` N 秒后按 `autoAnswer` 落地。
   * @param autoAnswer - 超时后是否按推荐项自动结算(见 `AskTimeoutMode`);缺省 `false` = 返回 pending。
   * @returns 撤销这次注册的 disposer;不需要改写时为 `null`。
   * @throws 拿到的定义缺 execute/render、参数结构与基线不符、或没有可用的 agent 作用域时抛错(调用方记诊断)。
   */
  register(agent: AgentLike, timeoutSec: number, autoAnswer?: boolean): (() => void) | null
}

type AskRequest = {
  questions: Array<Record<string, unknown>>
  agent?: AgentLike
  signal?: AbortSignal | undefined
  wait?: { callId: unknown }
}

/** 一条参数化请求:`ask_user_question` 的模型参数 → userQuestions 的服务请求。 */
function questionRequest(args: Record<string, unknown> | undefined, exec: ToolExecContextLike): AskRequest {
  const raw = Array.isArray(args?.['questions']) ? args['questions'] as Array<Record<string, unknown>> : []
  const questions = raw.map((question) => ({
    id: String(question?.['id'] ?? ''),
    question: String(question?.['question'] ?? ''),
    ...question?.['header'] !== undefined ? { header: String(question['header']) } : {},
    ...Array.isArray(question?.['options']) ? { options: question['options'] } : {},
    ...question?.['multi_select'] !== undefined ? { multiSelect: question['multi_select'] } : {},
  }))
  const request: AskRequest = { questions }
  if (exec.agent) request.agent = exec.agent
  if (exec.signal !== undefined) request.signal = exec.signal
  return request
}

/** 答案批次 → 模型可见输出(与官方 legacy 输出同形)。 */
function answerResult(result: unknown): { answers: Array<Record<string, unknown>> } {
  const answers = Array.isArray((result as { answers?: unknown })?.answers)
    ? (result as { answers: Array<Record<string, unknown>> }).answers
    : []
  return {
    answers: answers.map((answer) => ({
      id: String(answer?.['id'] ?? ''),
      selected: Array.isArray(answer?.['selected']) ? answer['selected'] : [],
      ...answer?.['custom'] !== undefined ? { custom: answer['custom'] } : {},
    })),
  }
}

/** `auto` 模式判定推荐项的标记:宿主约定的英文标注与中文习惯都认(大小写不敏感)。 */
const RECOMMENDED_LABEL = /recommended|推荐/i

/**
 * 超时后自动采用推荐项:按题目自己给出的推荐构造答案批次。
 *
 * 「推荐」沿用宿主 timed 工具的约定(`tool-ask-user/src/timed.ts` 的描述):模型把推荐项放在第一位、
 * 并在 label 上标注 "(Recommended)"。所以先找带 Recommended / 推荐 的 label,都没有才取第一项——
 * **模型本来就知道自己给过哪些候选与推荐**,这里只是把它已经表达的推荐落实成结果,不另造内容。
 * 多选题目只采用推荐的那一项(自动场景下的最小选择),并在 `custom` 里写明。
 *
 * 返回 answers 批次而不是 pending,是让这次提问真正出队的关键:宿主投影只在 pending 时把调用记成
 * `continued`(可回答),答案批次会立刻 settle 掉它,`answer()` 之后也答不了——模型收到的结论与
 * 界面状态因此一致。
 *
 * @param args - 模型给的参数(取出 questions 与 options)。
 * @returns 一条题目一个答案项、`custom` 带 `[auto]` 标记的批次。
 */
function autoAnswerResult(args: Record<string, unknown> | undefined): { answers: Array<{ id: string; selected: string[]; custom: string }> } {
  const raw = Array.isArray(args?.['questions']) ? args['questions'] as Array<Record<string, unknown>> : []
  return {
    answers: raw.map((question) => {
      const id = String(question?.['id'] ?? '')
      const options = Array.isArray(question?.['options']) ? question['options'] as Array<Record<string, unknown>> : []
      const labels = options
        .map((option) => String(option?.['label'] ?? ''))
        .filter((label) => label.length > 0)
      if (labels.length === 0) return { id, selected: [], custom: AUTO_ANSWER_UNASKED }
      const recommended = labels.find((label) => RECOMMENDED_LABEL.test(label)) ?? labels[0]
      return { id, selected: [recommended], custom: AUTO_ANSWER_NOTE }
    }),
  }
}

/**
 * 输出 schema:两种形态(答案批次 / pending),字段与官方 timed 定义一致。
 *
 * ⚠️ 必须是**注册表方言**(`defineTool` 编译后的形态),不是作者书写形态:属性节点上的
 * `required: true` 布尔会被 `tools.register` 直接拒掉——实测报错
 * `unsupported JSON schema: schema.oneOf[0].properties.answers.required is not supported on type "array"`,
 * 后果是整个定义注册失败、连延迟占位一起消失(这个坑吃掉过整个 askUserTimeout 功能)。
 * 必填一律写成父对象的 `required: [...]` 数组。
 */
const OUTPUT_SCHEMA = {
  oneOf: [
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        answers: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              id: { type: 'string' },
              selected: { type: 'array', items: { type: 'string' } },
              custom: { type: 'string' },
            },
            required: ['id', 'selected'],
          },
        },
      },
      required: ['answers'],
    },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        pending: { type: 'boolean', enum: [true] },
        callId: { type: 'string' },
        message: { type: 'string' },
      },
      required: ['pending', 'callId', 'message'],
    },
  ],
}

export function createAskShadowRuntime(ctx: HostContext, kit: SessionKit, note: (source: string, error: unknown) => void): AskShadowRuntime {
  /** 最近的探测结果:没有 live 会话时沿用上一次(面板不至于因为切走会话就抖动)。 */
  let cached: AskToolStatus | undefined

  function defineStatus(reason: AskToolStatus['reason'], message: string, actual: string | null): AskToolStatus {
    return {
      compatible: reason === 'ok',
      reason,
      message,
      expected: ASK_PARAMETER_EXPECTED,
      actual,
    }
  }

  /** 从某个作用域(没有就看全局)取官方定义;跳过本插件自己注册的延迟占位。 */
  function lookup(agent?: AgentLike): unknown {
    const tools = ctx.tools as {
      get?: (name: string, scope?: unknown) => unknown
      definitions?: (agent?: unknown) => unknown[]
    }
    let candidate: unknown
    if (typeof tools.get === 'function') {
      try {
        candidate = agent === undefined ? tools.get(ASK_TOOL_NAME) : tools.get(ASK_TOOL_NAME, agent)
      } catch {
        candidate = undefined
      }
    }
    if (candidate === undefined && typeof tools.definitions === 'function') {
      try {
        candidate = tools.definitions(agent).find((definition) => {
          const name = (definition as { name?: unknown } | null)?.name
          return name === ASK_TOOL_NAME
        })
      } catch {
        candidate = undefined
      }
    }
    return candidate
  }

  /** 官方定义是否可信:type 前缀的延迟占位不是真定义,不能拿来当基线。 */
  function isPlaceholder(definition: unknown): boolean {
    const description = (definition as { description?: unknown } | null)?.description
    return typeof description === 'string' && description.startsWith(DEFERRED_DESCRIPTION_PREFIX)
  }

  /**
   * 官方定义校验:execute/render 齐备 + 参数结构与基线一致(状态查询与组装共用同一份判据)。
   *
   * 两种基线都要认:官方定义配成 timed(参数里多一条可选 `timeout`)是合法形态,只认 legacy
   * 基线会把它判成「结构已变化」、面板整项停用,而宿主的 timed 配置本来就是这样。
   */
  function validate(found: unknown): { definition?: AskDefinition; status: AskToolStatus } {
    if (found === undefined || found === null) {
      return { status: defineStatus('missing', '拿不到官方 ask_user_question 定义,本项已停用', null) }
    }
    const definition = found as AskDefinition
    if (typeof definition.execute !== 'function' || typeof definition.output?.render !== 'function') {
      return { status: defineStatus('missing', '拿到的 ask_user_question 定义缺少 execute/render,无法安全改写', null) }
    }
    const actual = parameterStructure(definition.parameters)
    if (actual !== ASK_PARAMETER_EXPECTED && actual !== ASK_PARAMETER_EXPECTED_TIMED) {
      return { status: defineStatus('schema', '宿主 ask_user_question 的参数结构与 legacy / timed 两种基线都不匹配,本项已自动停用(继续按旧参数改写会静默出错)', actual) }
    }
    return { definition, status: defineStatus('ok', '参数结构与基线一致', actual) }
  }

  function probe(agent?: AgentLike): { definition?: AskDefinition; status: AskToolStatus } {
    const found = lookup(agent)
    if (found === undefined || found === null) {
      return { status: defineStatus('unavailable', '当前没有可读取的官方 ask_user_question 定义(需要至少一个 live 会话)', null) }
    }
    if (isPlaceholder(found)) {
      // 占位形态下看不到官方参数,无法校验;延迟档位现在把改写并进占位注册,所以只是提示。
      return { status: defineStatus('deferred', '该工具在当前档位被延迟加载(占位定义):本项改写会与占位合并注册,经 tool_search 加载后按设定的等待时间执行', null) }
    }
    return validate(found)
  }

  function status(): AskToolStatus {
    // 优先用 live 根会话的作用域(能看见 preset 层),其次任意会话,最后沿用缓存。
    const agents = (() => {
      try {
        return ctx.agents.list()
      } catch {
        return []
      }
    })()
    const agent = agents.find((candidate) => kit.isRootAgent(candidate)) ?? agents[0]
    if (agent === undefined) return cached ?? defineStatus('unavailable', '当前没有 live 会话,无法校验官方 ask_user_question 定义', null)
    const result = probe(agent).status
    if (result.reason !== 'unavailable') cached = result
    return result
  }

  function userQuestionsOf(): UserQuestionsService | undefined {
    try {
      return ctx.get('userQuestions') as UserQuestionsService | undefined
    } catch {
      return undefined
    }
  }

  function compose(definition: unknown, timeoutSec: number, options: AskComposeOptions = {}): ToolDefinition<unknown> {
    const { definition: official, status: result } = validate(definition)
    if (official === undefined) throw new Error(`ask_user_question 改写已停用:${result.message}`)
    const userQuestions = userQuestionsOf()
    if (userQuestions === undefined) throw new Error('宿主没有 userQuestions 服务,无法注册 ask_user_question 改写')
    // 超时后的两种落地方式:说法与执行分支必须成对,否则模型会以为自己答不了/还能答,与界面不符。
    const autoAnswer = options.autoAnswer === true
    // 声明层 = 官方参数 + `timeout`:先叠加再做 placehold,延迟占位的骨架里才会带着它。
    const parameters = declareTimedWait(official.parameters)
    // 延迟档位:描述与参数保持占位形态(延迟省的正是这两块的说明文本),执行与输出换成改写版。
    const occupy = options.summary === undefined
      ? undefined
      : placehold({ name: official.name, description: official.description, parameters }, options.summary)
    const shadow: AskDefinition = {
      ...official,
      description: occupy !== undefined
        ? occupy.description
        : timeoutSec > 0
          ? `${official.description}${autoAnswer ? AUTO_WAIT_DESCRIPTION : PENDING_WAIT_DESCRIPTION}`
          : official.description,
      parameters: (occupy !== undefined ? occupy.parameters : parameters) as Record<string, unknown>,
      output: {
        schema: OUTPUT_SCHEMA,
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      isConcurrencySafe: official.isConcurrencySafe ?? (() => false),
      async execute(args, exec) {
        const request = questionRequest(args, exec)
        if (timeoutSec === -1) {
          const resultValue = await userQuestions.ask({ ...request, wait: { callId: exec.callId } })
          return answerResult(resultValue)
        }
        if (typeof userQuestions.askTimed !== 'function') {
          throw new Error('宿主 userQuestions 缺少 askTimed,无法按秒数等待')
        }
        const timed = await userQuestions.askTimed({ ...request }, exec.callId, timeoutSec * 1000)
        if ((timed as { pending?: unknown } | null)?.pending !== true) return answerResult(timed)
        // auto:到点不返回 pending(那会把调用留在可回答队列里),而是按推荐项立刻结算。
        if (autoAnswer) return autoAnswerResult(args)
        return { pending: true, callId: String(exec.callId ?? ''), message: PENDING_NOTICE }
      },
    }
    return shadow as unknown as ToolDefinition<unknown>
  }

  function register(agent: AgentLike, timeoutSec: number, autoAnswer = false): (() => void) | null {
    const { definition, status: result } = probe(agent)
    // 看不见这个工具 = 没有可改写的对象:档位把它隐藏了、预设没挂载、或本档位已把它注册成
    // 延迟占位(那两份会合并注册)。静默跳过——只有「定义在、但不可用」才是异常。
    if (definition === undefined) {
      if (result.reason === 'unavailable' || result.reason === 'deferred') return null
      throw new Error(`ask_user_question 改写已停用:${result.message}`)
    }
    const agentCtx = agent.ctx
    if (!agentCtx?.tools?.register) throw new Error('agent 没有可用的 tools 作用域')
    try {
      return agentCtx.tools.register(compose(definition, timeoutSec, { autoAnswer })) as () => void
    } catch (error) {
      note('ask shadow register', error)
      throw error
    }
  }

  return { status, compose, register }
}
