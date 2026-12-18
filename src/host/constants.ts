/**
 * 档位模型的常量:状态字面量、组表、通道表与内置档位。
 *
 * Host 与 Client 各自持有一份同规则的档位解析(见 AGENTS.md「跨端同规则双份」),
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
 * 极简档位的部署人设文案。它是插件通用预设的一部分,不是用户当前配置;
 * 旧 v2/v3 状态迁移不会把它注入用户档位。
 */
export const MINIMAL_PROMPT =
  '你是一个精简的编码代理。只做用户明确要求的事：先读后改，改动最小，不要扩展范围。\n' +
  '回复用中文，先说结论，不重复用户已知的信息。遇到不确定的取舍就问一句。'

/**
 * 精简档位(极简 / Lite / Zen)关掉的上下文:可选上下文里保留 `sandbox:policy` 与
 * `approval:policy`。
 *
 * 这两段在完全权限下也不是空文本——沙箱段说明「文件系统不限制修改」,审批段说明
 * 「需要审批的动作会被自动拒绝、别请求升级」;两段合计约 100 token,却是模型判断
 * 边界与要不要重试的唯一来源。子代理深度、环境事实、源码/Web 段与本档位无关,
 * 连同身份段一并关掉。
 */
const OFF_SLIM_CONTEXTS: Record<string, boolean> = {
  'tool:subagent:depth': false,
  'tool:subagent_fork:depth': false,
  [ENVIRONMENT_CONTEXT]: false,
  'harness:source': false,
  'app:web-surface': false,
  [SUBAGENT_IDENTITY_CONTEXT]: false,
}

/**
 * 全部档位的默认附加规则:关闭,自定义文本为空。
 *
 * 附加规则是收尾提示,属于用户偏好而不是档位语义:内置模板不替用户开,
 * 想用的档位由用户自己在面板里勾选(保存后落在该档位的 state 里)。
 */
function defaultBaseline(): BaselineFlags {
  return { ...BASELINE_DEFAULTS, customText: '' }
}

/**
 * Lite / Zen 共用的前置提示词:身份行 + 行为规则。
 *
 * 只写「什么时候用哪个工具」与回答风格,不写工具用法:pattern 语法、条数上限、
 * `old_string` 精确匹配这些都在各自工具的 description / 参数说明里,提示词再抄
 * 一份就是双份维护。也不写 <tools> 清单——工具说明由 tools 数组与 tool:* 引导段
 * 自动注入。
 *
 * 工具路由这几条必须留:宿主给 glob/grep 的 guidance 只点名 Unix 侧等价物
 * ("not shell find" / "not shell grep or rg"),没有一条管 PowerShell 的
 * Get-ChildItem / Select-String,所以 pwsh 那一路的分工只能在这里补。
 *
 * 规则按「动作对象」二分而不是按动词:找文件归 glob、找目录归 shell、搜内容归 grep,
 * 每条各自带禁令——把三者写进一句会出现「列这个目录下的文件算 listing 还是 file
 * discovery」的滑坡(实测踩过)。`{{shell}}` 由本插件按会话的 shell 工具渲染成
 * pwsh / bash,不在宿主变量表里。
 */
export const LITE_PROMPT = [
  'You are a coding assistant powered by the {{model}} model, running inside DeepSeek Harness. Help users inspect files, run commands, and modify code.',
  '',
  '<rules>',
  '- Use the glob tool to find files by name, extension, or path pattern; never enumerate files with the {{shell}} tool.',
  '- Use the grep tool to search file contents; never search file contents with the {{shell}} tool.',
  '- Use the {{shell}} tool to list directories and run commands; a directory listing never expands into enumerating its files.',
  '- Use edit for small changes; use write only for new files or complete rewrites',
  '- Be concise in your responses',
  '- Give the path when you mention a file',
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
    name: '完整',
    description: '全部能力开启；编排、目标、调度、插件开发、MCP 与第三方工具延迟加载。',
    prompt: { prefix: emptySlot(), suffix: emptySlot() },
    contexts: {},
    sections: {},
    baseline: defaultBaseline(),
    channels: {},
    injectDuplicateSkills: true,
    injectedFirst: false,
    dedupeSkillToolResults: false,
    dedupeReadInstructions: false,
    autoContinueOnMaxTokens: false,
    autoBlockNewChannels: false,
    windowsPathNote: true,
    groups: { workflow: DEFER, goal: DEFER, schedule: DEFER, mcp: DEFER, devtools: DEFER, cua: DEFER, other: DEFER },
    servers: {},
    tools: {},
    summaries: {},
  },
  {
    id: 'lean',
    name: '精简',
    description: '在完整基础上隐藏编排与计划、调度、目标、插件开发；MCP 与第三方工具保持延迟。',
    prompt: { prefix: emptySlot(), suffix: emptySlot() },
    contexts: {},
    sections: {},
    baseline: defaultBaseline(),
    channels: {},
    injectDuplicateSkills: true,
    injectedFirst: false,
    dedupeSkillToolResults: false,
    dedupeReadInstructions: false,
    autoContinueOnMaxTokens: false,
    autoBlockNewChannels: false,
    windowsPathNote: true,
    groups: { workflow: OFF, goal: OFF, schedule: OFF, mcp: DEFER, devtools: OFF, cua: DEFER, other: DEFER },
    servers: {},
    tools: {},
    summaries: {},
  },
  {
    id: 'minimal',
    name: '极简',
    description: '只留读写、搜索、终端与运行目录/依赖路径；交互、技能与网络、协作、编排、目标、调度、MCP、插件开发与第三方工具全部隐藏。',
    prompt: { prefix: { enabled: true, override: true, text: MINIMAL_PROMPT }, suffix: emptySlot() },
    contexts: { ...OFF_SLIM_CONTEXTS },
    // MCP 资源服务器段随三个资源工具的终态自动移除(配套段),不写进 sections。
    sections: {},
    baseline: defaultBaseline(),
    channels: {},
    injectDuplicateSkills: true,
    injectedFirst: false,
    dedupeSkillToolResults: false,
    dedupeReadInstructions: false,
    autoContinueOnMaxTokens: false,
    autoBlockNewChannels: false,
    windowsPathNote: true,
    groups: {
      interaction: OFF,
      skill: OFF,
      delegation: OFF,
      workflow: OFF,
      goal: OFF,
      schedule: OFF,
      mcp: OFF,
      devtools: OFF,
      cua: OFF,
      other: OFF,
    },
    servers: {},
    tools: {},
    summaries: {},
  },
  {
    id: 'lite',
    name: 'Lite',
    description: '读取/编辑/搜索/命令工具直接可见，加载工作区指令，保留 skill 与交付物工具；MCP 与第三方工具延迟加载。',
    prompt: { prefix: { enabled: true, override: true, text: LITE_PROMPT }, suffix: closedSlot() },
    contexts: { ...OFF_SLIM_CONTEXTS },
    sections: {
      'harness:identity': false,
      'context:file-reference': false,
      'harness:source': false,
      'app:web-surface': false,
    },
    baseline: defaultBaseline(),
    // 全局指令与项目 AGENTS.md 照常注入，技能目录保留（skill 工具可见）。
    channels: {},
    // 用户 `/技能名` 的正文不重复注入：同一份正文在工具结果里已经有了。
    injectDuplicateSkills: false,
    injectedFirst: true,
    dedupeSkillToolResults: true,
    dedupeReadInstructions: true,
    autoContinueOnMaxTokens: true,
    autoBlockNewChannels: false,
    windowsPathNote: true,
    groups: {
      files: FORCE,
      search: OFF,
      terminal: FORCE,
      interaction: OFF,
      skill: OFF,
      delegation: OFF,
      workflow: OFF,
      goal: OFF,
      schedule: OFF,
      mcp: DEFER,
      platform: OFF,
      devtools: OFF,
      cua: DEFER,
      other: DEFER,
    },
    // 搜索组关闭、只把 grep/glob 用工具级 force 提回：组级 force 会连组内其它搜索
    // 工具一起放开（装载 session-query 后，五个会话检索工具会跟着注入）。present 属
    // interaction 组，同样靠工具级 force 保留；ask_user_question / todo_write 有意
    // 不给——本档位不需要模型反问用户。
    tools: {
      skill: FORCE,
      present: FORCE,
      grep: FORCE,
      glob: FORCE,
    },
    servers: {},
    summaries: {},
  },
  {
    id: 'zen',
    name: 'Zen',
    description: '只留读取/编辑/搜索/命令工具，不注入工作区指令与技能目录，MCP 与第三方工具全部关闭。',
    prompt: { prefix: { enabled: true, override: true, text: LITE_PROMPT }, suffix: closedSlot() },
    contexts: { ...OFF_SLIM_CONTEXTS },
    sections: {
      'harness:identity': false,
      'context:file-reference': false,
      'harness:source': false,
      'app:web-surface': false,
      'ui:deliverable-file-references': false,
      // mcp-resource-servers 随三个资源工具的终态自动移除(配套段),不写进 sections。
    },
    baseline: defaultBaseline(),
    // 裸跑定位：工作区指令（含全局 AGENTS.md）与技能目录都不注入。
    channels: { workspaceInstructions: OFF, 'skill-catalog': OFF },
    // 技能工具随组关闭、工作区指令不注入，三个去重开关都没有对象；取值与现况一致。
    injectDuplicateSkills: true,
    injectedFirst: true,
    dedupeSkillToolResults: false,
    dedupeReadInstructions: true,
    autoContinueOnMaxTokens: true,
    autoBlockNewChannels: false,
    windowsPathNote: true,
    groups: {
      files: FORCE,
      search: OFF,
      terminal: FORCE,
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
    // MCP 与第三方全关 → 没有延迟工具，planFor 连 tool_search 一起隐藏。
    tools: {
      grep: FORCE,
      glob: FORCE,
    },
    servers: {},
    summaries: {},
  },
  {
    id: 'chat',
    name: 'Chat',
    description: '仅聊天',
    prompt: { prefix: closedSlot(), suffix: closedSlot() },
    contexts: {
      'sandbox:policy': false,
      'approval:policy': false,
      'tool:subagent:depth': false,
      'tool:subagent_fork:depth': false,
      'session-context-config:environment': false,
      'harness:source': false,
      'app:web-surface': false,
      'working-directory:current': false,
      'subagent:identity': false,
    },
    // 裸跑定位：工作区指令（含全局 AGENTS.md）、技能目录与时间采样都不注入。
    channels: { workspaceInstructions: OFF, timeContext: OFF, 'skill-catalog': OFF },
    injectDuplicateSkills: true,
    injectedFirst: false,
    dedupeSkillToolResults: false,
    dedupeReadInstructions: false,
    autoContinueOnMaxTokens: false,
    autoBlockNewChannels: false,
    windowsPathNote: true,
    sections: {
      'harness:source': false,
      'app:web-surface': false,
      'harness:identity': false,
      'context:file-reference': false,
      'ui:deliverable-file-references': false,
      // plan:policy / plan:status 是配套段(绑 exit_plan_mode 终态),不进 sections:
      // 本档位 workflow 组关闭 → exit_plan_mode 关闭 → 两段随之撤回(见 tool-guides.ts)。
      // mcp-resource-servers 随三个资源工具的终态自动移除(配套段),不写进 sections。
    },
    baseline: defaultBaseline(),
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
      cua: OFF,
      other: OFF,
      devtools: OFF,
    },
    servers: {},
    tools: {},
    summaries: {},
  },
]
