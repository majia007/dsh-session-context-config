/**
 * 域间共享的形状契约(只有类型):快照、档位、工具条目、live 会话与工具状态。
 * Host 侧的权威定义在 src/host/constants.ts 与 src/host/state.ts,这里镜像 client
 * 实际消费的字段;改 Host 形状时同步这里。
 */
import type { BaselineFlags } from '../../baseline.ts'

/** 工具来源的判定等级:scan 是推断,其余是事实来源。 */
export type ToolSourceEvidence = 'registry' | 'catalog' | 'scan' | 'mcp' | 'fallback'

/** 工具来源(面板在工具名下显示短名,tooltip 里给完整依据)。 */
export interface ToolSource {
  kind: 'mcp' | 'plugin' | 'unknown'
  label: string
  detail: string
  evidence: ToolSourceEvidence
}

/** 目录里的工具条目(快照 tools 数组元素)。 */
export interface CatalogTool {
  name: string
  description: string
  group: string
  server: string | null
  chars: number
  tokens: number
  /** 延迟时的初始占用（占位定义估算）；旧 Host 快照没有这个字段。 */
  deferTokens?: number
  /** 延迟是否真能省（省下的超过【延迟】标记成本）；false 时 Host 按完整定义注入。旧快照没有该字段。 */
  deferWorthwhile?: boolean
  /** 宿主保留名（PTC 程序入口）：档位不能隐藏/延迟/遮蔽它，面板渲染成只读行。旧快照没有该字段。 */
  readonly?: boolean
  /** 只读行的原因；旧 Host 或缺省时保留名走内置文案。 */
  readonlyReason?: string
  modes?: string[]
  source?: ToolSource
}

/** 部署人设的一个固定槽位(prefix/suffix 各一份,独立开关与覆盖)。 */
export interface PersonaSlot {
  enabled: boolean
  override: boolean
  text: string
}

/** 档位(面板草稿与快照 profiles 数组元素)。 */
export interface Profile {
  id: string
  name: string
  description: string
  /** 两个独立的人设槽位:关掉=不发送;覆盖=用 text 替换部署文本。 */
  prompt: { prefix: PersonaSlot; suffix: PersonaSlot }
  /** 运行时上下文名 -> false 表示不注入;缺省=注入。 */
  contexts: Record<string, boolean>
  /** 系统提示段名 -> false 表示不进入 system 消息;缺省=包含。 */
  sections: Record<string, boolean>
  /** 是否在交付物段末尾追加 Windows 路径说明;缺省(旧快照)= 追加,仅 win32 生效。 */
  windowsPathNote?: boolean
  /** 本档位的附加规则;旧宿主快照可能没有。 */
  baseline?: BaselineState
  channels: Record<string, string>
  /** 本档位是否注入重复触发的 skill;缺省(旧宿主快照)按注入处理,false=不重复注入。 */
  injectDuplicateSkills?: boolean
  /** 是否把注入消息排到用户消息之前发送;缺省 false=保持宿主顺序。 */
  injectedFirst?: boolean
  /** 是否对 skill 工具结果去重;缺省 false=宿主原样。 */
  dedupeSkillToolResults?: boolean
  /** 是否跳过已用 read 整份读过的同内容工作区指令(含 read 截断前段);缺省 false=宿主原样。 */
  dedupeReadInstructions?: boolean
  /** 输出截断后是否自动续轮;缺省 false=宿主原样(停在提示行等人发「继续」)。 */
  autoContinueOnMaxTokens?: boolean
  /** 是否自动修复工具调用参数里的闭合双引号错位;缺省 false=宿主原样。 */
  repairToolArgumentQuotes?: boolean
  /** 未指派子代理是否自动继承根会话档位;缺省 false=维持原状。 */
  inheritSubagents?: boolean
  /**
   * 新发现的注入消息类型默认拦截:缺省 false = 放行。
   * true 时首次见到某个 `source.kind` 就拦下并记一条 `off`,false 则放行并记一条 `on`;
   * 已记录的 kind 按各自的开关走,改这个开关不回改它们。
   */
  autoBlockNewChannels?: boolean
  /** ask_user_question 等待改写:-1 关闭超时,N>0 秒数;缺省(或非法值)= 不介入,保持宿主行为。 */
  askUserTimeout?: number
  /**
   * 超时后的落地方式:缺省 `pending`(返回 pending,问题留在界面上仍可回答);
   * `auto` 按题目推荐项自动结算,问题随即出队、之后不再可回答。只对 `askUserTimeout > 0` 有意义。
   */
  askUserTimeoutMode?: 'pending' | 'auto'
  groups: Record<string, string>
  servers: Record<string, string>
  tools: Record<string, string>
  summaries: Record<string, string>
}

/** live 根会话投影。 */
export interface LiveSession {
  sessionId: string
  preset: string | null
  blank: boolean
  profileId: string | null
  /** 档位是否真的作用在本会话上;旧 Host 不返回该字段时按 true 处理。 */
  applied: boolean
  deferred: number
  hidden: number
  loaded: number
  /**
   * 本会话的系统提示词被预设独占(`complete`)时的段名与状态;旧 Host 或非独占会话为 null / 缺省。
   * `takeover` 为 true 表示当前档位已按同名普通段接管(独占语义消失,段开关重新生效)。
   */
  exclusive?: { section: string; takeover: boolean } | null
}

/** 附加规则开关(档位层):六段固定提示词 + 自定义文本(勾选才注入,未勾选也可编辑)。
 *  直接复用 Host 侧的类型,避免两边字段漂移时无人报错。 */
export type BaselineState = BaselineFlags

/** system 段目录项:正文用于面板 title(与请求里的文本同源),chars 用于体量标签。
 *  `companion` = 配套段(tool:* / mcp:<server> / team:policy):不可单独配置,是否注入由
 *  绑定工具的终态决定,面板只读展示。 */
export interface PromptSectionState {
  name: string
  chars: number
  text?: string
  companion?: boolean
}

/** 运行时上下文目录项:被关掉的影子与条件上下文会是空 text,面板据此显示状态。 */
export interface PromptContextState {
  name: string
  chars: number
  text?: string
}

/** 已知注入通道的最新一条消息(卡片 title)。 */
export interface ChannelPreview {
  text: string
  chars: number
  truncated?: boolean
}

/** 自动发现的注入消息(source.kind + 出现次数 + 最新正文)。 */
export interface ObservedChannel {
  kind: string
  count: number
  chars: number
  text: string
  truncated?: boolean
}

/** 快照(GET /api/state 的返回)。 */
export interface Snapshot {
  ok: boolean
  version: number
  profiles: Profile[]
  /** 当前插件版本内置的默认预设(新建档位模板);旧宿主可能不返回。 */
  defaults?: Profile[]
  lastUsedId: string
  /** 工作区键 -> 该工作区最近选择的档位;旧 Host 不返回该字段。 */
  lastUsedByWorkspace?: Record<string, string>
  sessions: Record<string, string>
  baseline: BaselineState
  presets: Array<{ id: string; name: string; tools: CatalogTool[] }>
  defaultPreset: string
  tools: CatalogTool[]
  groups: Array<{ id: string; title: string }>
  /** 当前 live 会话的完整 system 段目录(名称 + 字符数 + 正文,按实际装配顺序);无 live 会话时为空数组。 */
  sections: PromptSectionState[]
  /** 当前 live 会话注册的全部运行时上下文(含空文本/被关掉的影子),按宿主 order 排序。 */
  contexts?: PromptContextState[]
  /** 按档位分组的两条已知通道最新正文:只含使用该档位的 live 根会话。 */
  channelsByProfile?: Record<string, Record<string, ChannelPreview>>
  /** 按档位分组的 user 消息注入来源(含第三方插件);面板只取当前档位。 */
  observedChannelsByProfile?: Record<string, ObservedChannel[]>
  /** 宿主已配置/已注册的 MCP server 名;面板据此把裸 server 名段认成只读配套段。旧宿主可能不返回。 */
  mcpServers?: string[]
  /** 未登记的配套段:注册包也提供工具、但段名不在成员表/豁免表里。旧宿主可能不返回。 */
  unboundSections?: Array<{ section: string; pkg: string }>
  /** 段来源拦截的自报告;`patched` 为 false 时未登记清单不可信(一个都发现不了)。旧宿主可能不返回。 */
  sectionSources?: { patched: boolean; captured: number }
  /** ask_user_question 改写的可用性:官方参数结构与基线一致才可配置;旧宿主可能不返回。 */
  askUser?: AskToolStatus
  /** 工具状态拦截的落地方式与降级信息;旧 Host 不返回。 */
  toolState?: {
    mode: 'host-view' | 'legacy' | 'degraded'
    degraded: boolean
    reason: string | null
    blockedReason: string | null
    blocked: string[]
  }
  live: LiveSession[]
  diagnostics: unknown[]
}

/** 宿主 ask_user_question 参数结构的校验结果(Host 在每次快照里现算)。 */
export interface AskToolStatus {
  compatible: boolean
  reason: 'ok' | 'missing' | 'deferred' | 'schema' | 'unavailable'
  message: string
  expected?: string
  actual?: string | null
}

/** 会话内工具状态(GET /api/session 的返回)。 */
export interface SessionStatus {
  /** 会话已结束且没有可展示的历史记录。 */
  unavailable?: boolean
  /** 历史快照使用采集时的名称和毫秒时间戳。 */
  archived?: boolean
  profileName?: string | null
  capturedAt?: number
  subagent?: boolean
  inherited?: boolean
  ok: boolean
  sessionId: string
  /** 本插件对这个会话的记录(可能是 'none');旧 Host 会回落 lastUsedId。 */
  profileId: string | null
  /** 档位是否真的作用在本会话上;旧 Host 不返回该字段时按 true 处理。 */
  applied: boolean
  blank: boolean
  tools: Array<{ name: string; group: string; server: string | null; state: string; readonly?: boolean; readonlyReason?: string; loaded: boolean }>
}
