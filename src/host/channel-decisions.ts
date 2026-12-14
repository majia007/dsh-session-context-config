/**
 * 「新发现的类型默认拦截」:第一次见到某个注入消息的 `source.kind` 时按档位策略当场决策。
 *
 * 为什么在请求路径上决策,而不是等用户在面板里关:要挡的正是「用户还不知道它存在」的那一次
 * 请求——等打开面板再关,消息早已进过模型上下文。所以在同一个 pre-step 过滤器里决策并写盘:
 * 拦截记 `off`(并且本次请求就滤掉),放行记 `on`。
 *
 * **记录即配置**:决策一旦写进 `profile.channels` 就是用户可改的配置,策略开关只对**此后的**
 * 新类型生效,改它不回改已有记录。没记录 = 还没决策过(缺省放行)。
 *
 * 判据与面板的「其他注入消息(自动发现)」同一份(`injected.ts` 的 `inspectInjected`):
 * 人类输入、审批/问答回执、重试与本插件的续轮消息既不能记录也不能拦;已知两条通道
 * (工作区指令/时间采样)有专用卡与界面 id,不在这里重复决策——它们的缺省放行本身就是用户
 * 在专用卡上看到的配置。
 */
import { CHANNELS, OFF, ON } from './constants.ts'
import { inspectInjected } from './injected.ts'

/**
 * 每个档位最多记录多少个 kind。
 *
 * 上限是给「把每条消息的唯一 id 写进 `source.kind`」的注入方兜底:无上限记录会撑爆状态文件,
 * 而开着默认拦截时还会把整场对话滤空(每个 kind 都算新类型)。到达上限后**不再决策、按放行
 * 处理**(fail-open)——宁可漏挡几个,也不能把用户的消息整批挡掉。
 */
export const CHANNEL_RECORD_LIMIT = 200

/** 一次决策:该 kind 记成什么状态;`off` 表示本次请求就要滤掉它。 */
export interface ChannelDecision {
  kind: string
  state: string
}

/** 决策需要的最小档位面(Host 的 ContextProfile 结构上满足它,测试可直接传字面量)。 */
export interface ChannelPolicy {
  /** kind -> 决策;缺省 = 还没决策过。 */
  channels?: Record<string, string>
  /** 是否拦截新类型;缺省 false = 放行。 */
  autoBlockNewChannels?: boolean
}

/** 已知通道的界面 id 与 `source.kind`:都归专用卡管,不进自动决策。 */
const KNOWN_SOURCES = new Set(CHANNELS.map((channel) => channel.source))
const KNOWN_IDS = new Set(CHANNELS.map((channel) => channel.id))

/**
 * 给本次请求里还没记录过的注入类型补一条决策,并把决策写进档位(就地修改 `profile.channels`)。
 *
 * 调用方负责在本次请求里按返回结果过滤(`off` 的 kind 直接剔除),并在有决策时立即落盘:
 * 消息已按新决策发出,重启后不能又把它当成「新类型」重新决策一遍。
 */
export function decideNewChannels(messages: unknown, profile: ChannelPolicy | null): ChannelDecision[] {
  const decisions: ChannelDecision[] = []
  if (!profile || !Array.isArray(messages)) return decisions
  const state = profile.autoBlockNewChannels === true ? OFF : ON
  if (!profile.channels) profile.channels = {}
  const channels = profile.channels
  let recorded = Object.keys(channels).length
  for (const message of messages) {
    if (recorded >= CHANNEL_RECORD_LIMIT) break
    const entry = inspectInjected(message)
    if (!entry) continue
    const kind = entry.kind
    // __proto__ 落在普通对象的原型访问器上不会成为自有属性,必须跳过(与 state.ts / cards.ts 一致)。
    if (kind === '__proto__' || KNOWN_SOURCES.has(kind) || KNOWN_IDS.has(kind)) continue
    if (Object.prototype.hasOwnProperty.call(channels, kind)) continue
    channels[kind] = state
    recorded += 1
    decisions.push({ kind, state })
  }
  return decisions
}
