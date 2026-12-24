/**
 * 档位模型的常量:状态字面量、组表、通道表与内置档位。
 *
 * Host 与 Client 各自持有一份同规则的档位解析(见 AGENTS.md「默认行为与跨模块契约」),
 * 这里只放 Host 侧;Client 那份在 src/client/state/resolve.ts,改一侧必须同步另一侧。
 */
import { BASELINE_DEFAULTS, type BaselineFlags } from '../baseline.ts'

/**
 * 状态文件版本:v5 新增显式指派表 `assignments`;v6 从 `other` 组拆出 `cua` 组
 * (旧档位的 `other` 状态迁到 `cua`,见 host/state.ts)。
 */
export const VERSION = 6

export const ON = 'on'
export const DEFER = 'defer'
export const OFF = 'off'
export const FORCE = 'force'

/** 延迟加载的基础设施工具名:由 planFor 自动注入/隐藏,不进档位表。 */
export const SEARCH_TOOL_NAME = 'tool_search'

/**
 * 宿主 `ask_user_question` 工具名。档位可改写它的等待行为(见 ContextProfile.askUserTimeout),
 * 落点是 agent 作用域同名注册遮蔽——宿主 tools 注册表的既定语义,不改 preset、不写 patch。
 */
export const ASK_TOOL_NAME = 'ask_user_question'

/**
 * `ask_user_question` 超时后的落地方式(只在 `askUserTimeout > 0` 时有意义;`-1` 永不超时用不到)。
 *
 * 两种模式的核心区别是**模型被告知的结论必须与界面上的真实状态一致**:
 * - `pending`:超时只结束「这一回合的等待」,问题仍留在用户界面的可回答队列里(宿主
 *   `userQuestions` 投影的 `continued`),用户之后回答会以一条 user 消息补进会话——模型也被
 *   这样告知。宿主唯一的迟到答复入口 `answer()` 只认投影里的 `continued` 条目,状态与说法同源。
 * - `auto`:超时后不留在队列,而是按题目自己的推荐项立刻结算(返回一个答案批次),投影随即把这次
 *   调用移出可回答队列——卡片消失、之后也答不了,模型收到的结果用 `[auto]` 标记写明「这是推荐/
 *   自动采用,不是用户的回答,问题已离开界面」。模型本来就知道自己给过哪些候选与推荐,这里只是把
 *   它已经表达的推荐落实成结果,不另造内容。
 */
export type AskTimeoutMode = 'pending' | 'auto'

/**
 * 部署人设的一个固定槽位(prefix 在 order 0,紧随 harness:identity;suffix 在 10200,
 * 整个提示词的末尾)。
 * - enabled=false:该槽位不发送(agent 作用域注册同名空影子)。
 * - enabled=true + override=false:沿用部署文本(personaPrefix/personaSuffix)。
 * - enabled=true + override=true:text 为空 = 不发送,非空 = 替换该槽位。
 */
export interface PersonaSlot {
  enabled: boolean
  override: boolean
  text: string
}

/** 档位形状:groups/servers/tools 只记与默认(on)不同的项;contexts/sections 只记关掉的项。 */
export interface ContextProfile {
  id: string
  name: string
  description: string
  /** 部署人设的两个固定槽位,各自独立开关与覆盖。 */
  prompt: { prefix: PersonaSlot; suffix: PersonaSlot }
  /** 运行时上下文名 -> false 表示不注入;缺省(或 true)表示注入。 */
  contexts: Record<string, boolean>
  /** 系统提示段名 -> false 表示不进入 system 消息;缺省(或 true)表示包含。 */
  sections: Record<string, boolean>
  /**
   * 是否在交付物段(`ui:deliverable-file-references`)末尾追加 Windows 路径说明:
   * 默认 true;只在 win32 生效(宿主示例是 POSIX 形态,照抄会拼出 `/D:/...`)。
   * false = 该段原样(present 开用宿主原文、关用链接格式版),不追加任何说明。
   * 面板里是该段开关下面的子开关,与段开关同属档位;段被关掉时它一并失效。
   */
  windowsPathNote: boolean
  /** 本档位的附加规则(六段);未指派子代理跟随所属根会话的档位,显式指派时用自己档位的。 */
  baseline: BaselineFlags
  channels: Record<string, string>
  /** 是否注入用户 `/技能名` 手势触发的重复技能正文:默认 true(与宿主行为一致);false 时同一份正文已在可见历史里就不再追加。 */
  injectDuplicateSkills: boolean
  /**
   * 是否把三类起始上下文(工作区指令/运行时快照/技能目录)排到用户消息之前发送。
   * 默认 false = 保持宿主顺序;时间采样等每轮变化的块、技能正文与运行期通知都不参与(见
   * `LEADING_CONTEXT_KINDS` 里的排除理由)。
   */
  injectedFirst: boolean
  /** 是否对 `skill` 工具结果去重:默认 false = 宿主原样;true 时同一份正文已在可见历史里就只回一行提示。 */
  dedupeSkillToolResults: boolean
  /**
   * 是否跳过「已完整 read 过的同一份工作区指令」的再次注入:默认 false = 宿主原样;
   * true 时 pre-step 过滤器剔除与已读内容摘要相同的 `Additional instructions from:`
   * (文件改动后的 Updated 与删除通知保留)。
   */
  dedupeReadInstructions: boolean
  /**
   * 输出 token 上限截断后是否由本插件自动续一轮(默认 false = 宿主原样,停在提示行等人发「继续」)。
   * 落点是 turn/end + agent.followup();连续超长 3 次即停、非超长结束清零(见 host/max-tokens-continue.ts)。
   */
  autoContinueOnMaxTokens: boolean
  /**
   * 工具调用参数「闭合双引号错位」自动修复(默认 false = 宿主原样):
   * 模型把闭合引号提前落在末尾内容字符之前(如 `"abc"d` 本应 `"abcd"`)时,
   * 在 llm/stream 上把工具调用参数修成合法 JSON 再交给工具执行;
   * 修不成合法对象就原样报错(见 host/tool-args-repair.ts)。
   */
  repairToolArgumentQuotes: boolean
  /**
   * 子代理是否自动继承根会话档位（默认 false = 未指派子代理维持原状）。
   * 开启后仅对未显式指派的子代理生效；附加规则始终单独跟随根档位。
   */
  inheritSubagents: boolean
  /**
   * 新发现的注入消息类型默认拦截(默认 false = 放行)。
   *
   * pre-step 第一次见到某个 `source.kind` 时按它当场决策并写进 `channels`:拦截记 `off`
   * (本次请求就滤掉),放行记 `on`。决策之后就是配置,改这个开关不回改已记录的 kind
   * (判据见 `host/channel-decisions.ts`)。
   */
  autoBlockNewChannels: boolean
  /**
   * `ask_user_question` 的档位改写(缺省 = 不介入,保持宿主 legacy 行为):
   * - `-1`:关闭超时,无限期等待;卡片仍带调用 id(断线后保留、草稿不丢、提交失败可见)。
   * - `N > 0`:前台等待 N 秒,到点按 `askUserTimeoutMode` 落地。
   * 实现是 agent 作用域同名工具遮蔽,见 `host/ask-shadow.ts`;官方参数结构变化时整项自动停用。
   */
  askUserTimeout?: number
  /**
   * 超时后的落地方式:缺省 `pending`(问题留在界面、仍可回答);`auto` 按推荐项自动结算并让问题出队。
   * 只对 `askUserTimeout > 0` 有意义,`-1` 永不超时。
   */
  askUserTimeoutMode?: AskTimeoutMode
  groups: Record<string, string>
  servers: Record<string, string>
  tools: Record<string, string>
  summaries: Record<string, string>
}

/** 部署人设前缀段名;agent 作用域注册同名段即可替换它。 */
export const PERSONA_SECTION = 'deployment:persona-prefix'
/** 前缀段的 order 名;宿主 getSectionOrder 认这个键。 */
export const PERSONA_ORDER_NAME = 'DEPLOYMENT_PERSONA_PREFIX'
/** 部署人设后缀段名;人设开关/覆盖时与前缀一起处理。 */
export const PERSONA_SUFFIX_SECTION = 'deployment:persona-suffix'
/** 后缀段的 order 名。 */
export const PERSONA_SUFFIX_ORDER_NAME = 'DEPLOYMENT_PERSONA_SUFFIX'

/** 组是 UI 的分组,同时也是第一级开关。 */
export const GROUPS: ReadonlyArray<{ id: string; title: string; test: (name: string) => boolean }> = [
  { id: 'files', title: '文件', test: (n) => /^(read|write|edit|apply_patch|read_image)$/.test(n) },
  // session-query 的五个工具:除 `session_event_` 前缀外的 `session_trace` 是精确名,漏了会落到 other。
  { id: 'search', title: '搜索', test: (n) => /^(glob|grep|session_search|session_event_|session_trace)/.test(n) },
  { id: 'terminal', title: '终端与任务', test: (n) => /^(pwsh|bash|job_|terminal_)/.test(n) },
  { id: 'interaction', title: '交互', test: (n) => /^(ask_user_question|todo_write|present)$/.test(n) },
  { id: 'skill', title: '技能与网络', test: (n) => /^(skill|web_fetch|web_search)$/.test(n) },
  { id: 'delegation', title: '协作', test: (n) => /^(subagent|send_message|list_agents|interrupt_agent|list_subagent_models|wait_agent|spawn_teammate|team_task)/.test(n) },
  { id: 'workflow', title: '编排与计划', test: (n) => /^(workflow|exit_plan_mode|plan_mode|propose_action|ralph)$/.test(n) },
  { id: 'goal', title: '目标', test: (n) => /^(create_goal|get_goal|update_goal)$/.test(n) },
  { id: 'schedule', title: '调度', test: (n) => /^schedule_/.test(n) },
  // 资源访问工具(list_mcp_resources / list_mcp_resource_templates / read_mcp_resource)由
  // mcp-resources 包共享注册,名字不带 mcp 前缀;归在这里才能与 MCP 组同进同退——
  // 留在 other 会让「MCP 组关闭」漏掉资源能力,而宿主 mcp-resource-servers 段会点名它们。
  {
    id: 'mcp',
    title: 'MCP',
    test: (n) => n.startsWith('mcp_connector_') || n.startsWith('mcp__') || /^(list_mcp_resources|list_mcp_resource_templates|read_mcp_resource)$/.test(n),
  },
  // 运行时基础:工作目录、随包依赖路径、语言服务——任何档位都保留。
  { id: 'platform', title: '平台', test: (n) => /^(load_workspace_dependencies|working_directory|lsp)/.test(n) },
  // 插件开发/宿主诊断:非常用,完整档延迟,精简与极简隐藏。
  { id: 'devtools', title: '插件开发', test: (n) => /^(plugin_manager|cordis_)/.test(n) },
  // Computer Use 单独成组:cua 只注册给 ptc 预设(原始工具),其余预设注册程序入口
  // cua_run_code;两套名字同组同终态,组开关跨预设统一管理,不再随 other 的疏密切换。
  { id: 'cua', title: 'Computer Use', test: (n) => n === 'cua' || n === 'cua_run_code' },
  // PTC 的 run_code 是批量执行方式而不是功能:没有独立功能、随 other。
  // 为执行方式建组会让「关 PTC」连带关掉同组的功能工具。
  { id: 'other', title: '其他', test: () => true },
]

/**
 * sessions 映射的有界保留条数。宿主 dispose 一个 agent 后,同一 sessionId 仍可被
 * resume 复用(切回旧会话 = 同 id 重新 agent/created,见 api/session-controller 的
 * resolve),因此不能按 dispose 事件删条目;只保留最近写入的条数,被淘汰的会话
 * 重开时回落 lastUsedId。
 */
export const SESSIONS_LIMIT = 500

/**
 * 显式指派表(`assignments`)的 LRU 上限:与 sessions 同一套「最近写入在尾、超限淘汰最旧」口径。
 * 被淘汰等价于 release——该会话不再有持久指派,服务会同时撤销其 live 子代理的运行时套用。
 */
export const ASSIGNMENTS_LIMIT = SESSIONS_LIMIT

/** 通道拦截:把这两类“档位模型之外”的注入消息从发给模型的请求里滤掉。 */
export const CHANNELS = [
  { id: 'workspaceInstructions', source: 'agent-instructions' },
  { id: 'timeContext', source: 'time-context' },
]

/**
 * 「注入消息前置」只前移这三类起始上下文:工作区指令、技能目录、运行时快照。它们跨会话
 * 内容稳定、重复度高,前移后能落进共享前缀。**数组顺序就是前移后的发送顺序**——宿主自己
 * 的顺序取决于各插件注册先后,不可靠;同类消息之间保持宿主给的相对顺序。
 *
 * 刻意排除,别按「非 user 消息」自行扩大:
 * - `time-context`:每轮都重新采样,前移没有缓存收益,还会把时间戳放到它所描述的那条
 *   用户消息之前;
 * - `skill-invocation`:宿主刻意把 `/技能名` 的正文放在所有注入之后、贴着模型回答;
 * - 运行期通知(子代理完成、压缩检查点、agent-message 等)与未知/新插件的 kind:
 *   白名单不猜,一律保持宿主顺序。要纳入某个 kind 只能在这里加名字。
 */
export const LEADING_CONTEXT_KINDS: readonly string[] = [
  'agent-instructions',
  'skill-catalog',
  'runtime-context',
]

/** 当前工作目录的运行时上下文名;宿主标了 required,关掉它必须做同名 shadow + assemble 过滤。 */
export const WORKING_DIRECTORY_CONTEXT = 'working-directory:current'

/** 本插件的环境事实上下文;注册在 host/environment.ts,由档位的 contexts 逐项控制。 */
export const ENVIRONMENT_CONTEXT = 'session-context-config:environment'
export const ENVIRONMENT_CONTEXT_ORDER = 130

/**
 * 注册者就是本插件的运行时上下文。
 *
 * 关掉它们时**不要**在 agent 作用域注册同名空影子:影子是用来遮宿主注册的,而这个名字
 * 的注册者就是本插件,同作用域再注册一次会被宿主直接拒绝
 * (`prompt context "…" is already registered in this scope`);它的文本本来就由最外层
 * system-prompt/assemble 过滤器按名字删掉,效果不依赖影子。
 */
export const SELF_REGISTERED_CONTEXTS: ReadonlySet<string> = new Set([ENVIRONMENT_CONTEXT])

/**
 * 根代理身份上下文(tool-subagent-control 全局注册,required):root 名称与
 * send_message / list_agents 的使用提示。面板按普通上下文逐项开关;关掉时同
 * 其它上下文一样注册空影子,让 refreshContext 不会把它补回来。
 */
export const SUBAGENT_IDENTITY_CONTEXT = 'subagent:identity'

/** 旧档位 runtimeContext:false 的含义是「所有可选运行时上下文都关」;cwd 不在其中。 */
export const OPTIONAL_CONTEXT_NAMES = [
  'sandbox:policy',
  'approval:policy',
  'tool:subagent:depth',
  'tool:subagent_fork:depth',
  ENVIRONMENT_CONTEXT,
  'harness:source',
  'app:web-surface',
] as const

/** 关掉一个上下文时注册同名 shadow 用的 order 名;宿主 getContextOrder 认这些键。 */
export const CONTEXT_ORDER_NAMES: Record<string, string> = {
  [WORKING_DIRECTORY_CONTEXT]: 'WORKING_DIRECTORY',
  'sandbox:policy': 'SANDBOX_POLICY',
  'approval:policy': 'APPROVAL_POLICY',
  [SUBAGENT_IDENTITY_CONTEXT]: 'SUBAGENT_DELEGATION',
  'tool:subagent:depth': 'SUBAGENT_DELEGATION',
  'tool:subagent_fork:depth': 'SUBAGENT_DELEGATION',
  'harness:source': 'HARNESS_SOURCE',
  'app:web-surface': 'WEB_SURFACE',
}

/** getContextOrder 不可用时的兜底;环境事实是本插件自己的 order,其余未知段用 0。 */
export const CONTEXT_ORDER_FALLBACK: Record<string, number> = {
  [ENVIRONMENT_CONTEXT]: ENVIRONMENT_CONTEXT_ORDER,
  [SUBAGENT_IDENTITY_CONTEXT]: 120,
}

/** 人设槽位工厂:每个档位持独立对象,避免默认预设之间共享可变引用。 */
function emptySlot(): PersonaSlot {
  return { enabled: true, override: false, text: '' }
}

function closedSlot(): PersonaSlot {
  return { enabled: false, override: false, text: '' }
}

/**
 * 通用预设共用的关闭项:harness 源码路径与 Web 表面说明在所有档位都关闭。
 * 预设不是用户当前配置的副本,也不参与旧状态迁移:首次安装由 defaultState 克隆,
 * 新建下拉经 /api/state 的 defaults 取用并复制成 custom-*。
 */
const BASE_CONTEXT_OFF: Record<string, boolean> = {
  'harness:source': false,
  'app:web-surface': false,
}

/** Balanced / Lite 比完整风格三档多关掉的上下文:子代理身份与委派深度(协作与编排已关)。 */
const SLIM_CONTEXT_OFF: Record<string, boolean> = {
  ...BASE_CONTEXT_OFF,
  'tool:subagent:depth': false,
  'tool:subagent_fork:depth': false,
  [SUBAGENT_IDENTITY_CONTEXT]: false,
}

/**
 * Zen 关掉的上下文:再关环境事实(platform / shell / git 可经命令行获取,不是所有任务必需)
 * 与 workspace-mods 注入的扩展上下文;沙箱与审批策略说明保留。
 */
const ZEN_CONTEXT_OFF: Record<string, boolean> = {
  ...SLIM_CONTEXT_OFF,
  [ENVIRONMENT_CONTEXT]: false,
  'workspace-sidebar:profiles': false,
  'workspace-mods:subagent-identity': false,
  'workspace-mods:subagent-profile': false,
}

/** 完整风格三档的附加规则:六段全开并附自定义寄语(按用户当前配置同步)。 */
function fullBaseline(): BaselineFlags {
  return {
    contract: true,
    requestDiscipline: true,
    toolOutputDiscipline: true,
    contextBudget: true,
    cardReceipt: true,
    untrustedFiles: true,
    custom: true,
    customText: '用户爱你, 你也爱用户. 要好好工作哦',
  }
}

/**
 * Lite / Zen / Chat 与新建档位的默认附加规则:六段全关,自定义文本为空。
 *
 * Full / Standard / Balanced 用 fullBaseline() 六段全开并附自定义寄语;
 * 附加规则仍按档位存 profile.baseline,用户可在面板逐项修改。
 */
function defaultBaseline(): BaselineFlags {
  return { ...BASELINE_DEFAULTS, customText: '' }
}

/**
 * Lite / Zen 共用的前置提示词:身份行 + 精简行为规则。
 *
 * 首行沿用宿主默认部署人设句(standard 等预设的 persona prefix),档位覆盖
 * persona-prefix 时把它一起带上,替换后仍保留身份句。
 *
 * 规则只留宿主提示词未覆盖的内容:宿主 tool:* 引导段、工具描述与保留的
 * ui:deliverable-file-references 段已经覆盖一般工具路由(glob/grep)、编辑与覆写
 * 选择(edit/write)及文件链接格式,这里不再抄第二份。剩下三类是宿主没有管到的:
 * - shell 分工:宿主现成 guidance 只点名 Unix 侧等价物("not shell find" /
 *   "not shell grep or rg"),这里显式禁止用 shell 枚举文件或搜文件内容——
 *   Windows 的 Get-ChildItem / Select-String 等命令也一并兜住;目录清单不展开成
 *   文件。
 * - 长任务放后台:没有别处说明——Lite / Zen 把 pwsh 设为延迟,`run_in_background`
 *   的参数说明被占位剥掉,`tool:jobs` 只讲追踪与收尾。
 * - 「Be concise」在宿主提示词里没有对应句。
 *
 * 不写工具用法(pattern 语法、条数上限、`old_string` 精确匹配这些都在各自
 * description / 参数说明里)与 <tools> 清单——工具说明由 tools 数组与 tool:*
 * 引导段自动注入。`{{shell}}` 由本插件按会话的 shell 工具渲染成 pwsh / bash,
 * 不在宿主变量表里。
 */
export const LITE_PROMPT = [
  'You are a coding agent powered by the {{model}} model.',
  '',
  '<rules>',
  '- Use the {{shell}} tool to list directories and run commands; never enumerate files or search file contents with it (a directory listing never expands into enumerating its files).',
  '- Be concise in your responses',
  '- Run long-running commands, services, and daemons as background jobs',
  '</rules>',
].join('\n')

/**
 * 插件自带的通用预设。它们不是用户当前配置的副本,也不参与旧状态迁移:
 * - 首次安装(没有状态文件)时 defaultState 克隆它们;
 * - 新建档位下拉通过 /api/state 的 defaults 读取它们,选中后复制成 custom-*;
 * - 已安装 state 的 profiles 是用户配置,v2/v3→v4 迁移只做结构转换,不拿这些值替换。
 */
export const DEFAULT_PROFILES: ContextProfile[] = [
  {
    id: 'full',
    name: 'Full',
    description: '常用读写、搜索、技能入口与平台工具直接加载，其余能力按需延迟；行为增强、附加规则与自定义寄语全开。',
    prompt: { prefix: emptySlot(), suffix: emptySlot() },
    contexts: { ...BASE_CONTEXT_OFF },
    sections: { ...BASE_CONTEXT_OFF },
    baseline: fullBaseline(),
    channels: {
      'runtime-context': ON,
      'skill-catalog': ON,
      'skill-invocation': ON,
      'model-selection': ON,
      'tool-jobs': ON,
      'subagent-settled': ON,
      'smcm-command': ON,
      'smcm-command-args': ON,
      'agent-message': ON,
      'ptc-mode': ON,
    },
    injectDuplicateSkills: false,
    injectedFirst: true,
    dedupeSkillToolResults: true,
    dedupeReadInstructions: true,
    autoContinueOnMaxTokens: true,
    repairToolArgumentQuotes: true,
    inheritSubagents: false,
    autoBlockNewChannels: false,
    windowsPathNote: true,
    askUserTimeout: -1,
    groups: {
      workflow: DEFER,
      goal: DEFER,
      schedule: DEFER,
      mcp: DEFER,
      devtools: DEFER,
      delegation: DEFER,
      interaction: DEFER,
      terminal: DEFER,
      cua: DEFER,
      other: DEFER,
    },
    servers: {},
    tools: { web_search: DEFER, web_fetch: DEFER },
    summaries: {},
  },
  {
    id: 'standard',
    name: 'Standard',
    description: '在 Full 基础上隐藏调度与插件开发，其余同 Full。',
    prompt: { prefix: emptySlot(), suffix: emptySlot() },
    contexts: { ...BASE_CONTEXT_OFF },
    sections: { ...BASE_CONTEXT_OFF },
    baseline: fullBaseline(),
    channels: {},
    injectDuplicateSkills: false,
    injectedFirst: true,
    dedupeSkillToolResults: true,
    dedupeReadInstructions: true,
    autoContinueOnMaxTokens: true,
    repairToolArgumentQuotes: true,
    inheritSubagents: false,
    autoBlockNewChannels: false,
    windowsPathNote: true,
    askUserTimeout: -1,
    groups: {
      workflow: DEFER,
      goal: DEFER,
      schedule: OFF,
      mcp: DEFER,
      devtools: OFF,
      delegation: DEFER,
      interaction: DEFER,
      terminal: DEFER,
      cua: DEFER,
      other: DEFER,
    },
    servers: {},
    tools: { web_search: DEFER, web_fetch: DEFER },
    summaries: {},
  },
  {
    id: 'balanced',
    name: 'Balanced',
    description: '在 Standard 基础上隐藏协作与编排、精简子代理上下文，其余同 Standard。',
    prompt: { prefix: emptySlot(), suffix: emptySlot() },
    contexts: { ...SLIM_CONTEXT_OFF },
    sections: { ...BASE_CONTEXT_OFF },
    baseline: fullBaseline(),
    channels: {},
    injectDuplicateSkills: false,
    injectedFirst: true,
    dedupeSkillToolResults: true,
    dedupeReadInstructions: true,
    autoContinueOnMaxTokens: true,
    repairToolArgumentQuotes: true,
    inheritSubagents: false,
    autoBlockNewChannels: false,
    windowsPathNote: true,
    askUserTimeout: -1,
    groups: {
      delegation: OFF,
      workflow: OFF,
      goal: DEFER,
      schedule: OFF,
      mcp: DEFER,
      devtools: OFF,
      interaction: DEFER,
      terminal: DEFER,
      cua: DEFER,
      other: DEFER,
    },
    servers: {},
    tools: { web_search: DEFER, web_fetch: DEFER },
    summaries: {},
  },
  {
    id: 'lite',
    name: 'Lite',
    description: '文件、搜索与 skill 入口直接加载，其余能力按需延迟（含 Web、终端、MCP）；关闭平台、插件开发、调度与协作编排类能力；Lite 人设，附加规则全关。',
    prompt: { prefix: { enabled: true, override: true, text: LITE_PROMPT }, suffix: closedSlot() },
    contexts: { ...SLIM_CONTEXT_OFF },
    sections: { 'harness:identity': false, 'context:file-reference': false, ...BASE_CONTEXT_OFF },
    baseline: defaultBaseline(),
    channels: {
      'runtime-context': ON,
      'skill-catalog': ON,
      'workspace-sidebar-instructions': ON,
      'tool-jobs': ON,
      'model-selection': ON,
      'smcm-command-anchors': ON,
      'smcm-command': ON,
      'smcm-command-args': ON,
      'working-directory': ON,
      'skill-invocation': ON,
      goal: ON,
      'tool-goal': ON,
    },
    injectDuplicateSkills: false,
    injectedFirst: true,
    dedupeSkillToolResults: true,
    dedupeReadInstructions: true,
    autoContinueOnMaxTokens: true,
    repairToolArgumentQuotes: true,
    inheritSubagents: false,
    autoBlockNewChannels: false,
    windowsPathNote: true,
    askUserTimeout: -1,
    groups: {
      delegation: OFF,
      workflow: OFF,
      goal: DEFER,
      schedule: OFF,
      mcp: DEFER,
      platform: OFF,
      devtools: OFF,
      other: DEFER,
      skill: DEFER,
      interaction: DEFER,
      terminal: DEFER,
      cua: OFF,
    },
    servers: {},
    tools: { web_search: DEFER, web_fetch: DEFER, skill: FORCE, create_goal: OFF, todo_write: OFF },
    summaries: {},
  },
  {
    id: 'zen',
    name: 'Zen',
    description: '仅文件与搜索直接加载，终端、交互与目标按需延迟；其余工具关闭，不注入可经命令行获取的环境信息；保留文件链接格式说明并默认拦截新注入类型；Lite 人设，附加规则全关。',
    prompt: { prefix: { enabled: true, override: true, text: LITE_PROMPT }, suffix: closedSlot() },
    contexts: { ...ZEN_CONTEXT_OFF },
    sections: { 'harness:identity': false, 'context:file-reference': false, ...BASE_CONTEXT_OFF },
    baseline: defaultBaseline(),
    channels: {
      workspaceInstructions: OFF,
      'runtime-context': ON,
      'skill-catalog': OFF,
      'smcm-command': ON,
      'smcm-command-args': ON,
      'tool-jobs': ON,
      'model-selection': ON,
      'skill-invocation': ON,
      goal: ON,
      'working-directory': ON,
      'tool-goal': ON,
      'smcm-command-anchors': ON,
      'workspace-sidebar-instructions': OFF,
    },
    injectDuplicateSkills: false,
    injectedFirst: true,
    dedupeSkillToolResults: true,
    dedupeReadInstructions: true,
    autoContinueOnMaxTokens: true,
    repairToolArgumentQuotes: true,
    inheritSubagents: false,
    autoBlockNewChannels: true,
    windowsPathNote: true,
    askUserTimeout: -1,
    groups: {
      interaction: DEFER,
      skill: OFF,
      delegation: OFF,
      workflow: OFF,
      goal: DEFER,
      schedule: OFF,
      mcp: OFF,
      platform: OFF,
      devtools: OFF,
      other: OFF,
      terminal: DEFER,
      cua: OFF,
    },
    servers: {},
    tools: { create_goal: OFF, todo_write: OFF },
    summaries: {},
  },
  {
    id: 'chat',
    name: 'Chat',
    description: '关闭全部工具与注入（宿主保留的 run_code 入口除外），关闭人设与附加规则，默认拦截新注入类型。',
    prompt: { prefix: closedSlot(), suffix: closedSlot() },
    contexts: {
      'sandbox:policy': false,
      'approval:policy': false,
      ...ZEN_CONTEXT_OFF,
      [WORKING_DIRECTORY_CONTEXT]: false,
    },
    sections: {
      'harness:identity': false,
      'context:file-reference': false,
      ...BASE_CONTEXT_OFF,
      'ui:deliverable-file-references': false,
    },
    baseline: defaultBaseline(),
    channels: {
      workspaceInstructions: OFF,
      timeContext: OFF,
      'runtime-context': OFF,
      'skill-catalog': OFF,
      'model-selection': OFF,
    },
    injectDuplicateSkills: true,
    injectedFirst: false,
    dedupeSkillToolResults: false,
    dedupeReadInstructions: false,
    autoContinueOnMaxTokens: false,
    repairToolArgumentQuotes: false,
    inheritSubagents: false,
    autoBlockNewChannels: true,
    windowsPathNote: true,
    groups: {
      files: OFF,
      search: OFF,
      terminal: OFF,
      interaction: OFF,
      skill: OFF,
      delegation: OFF,
      workflow: OFF,
      goal: OFF,
      schedule: OFF,
      mcp: OFF,
      platform: OFF,
      devtools: OFF,
      cua: OFF,
      other: OFF,
    },
    servers: {},
    tools: {},
    summaries: {},
  },
]
