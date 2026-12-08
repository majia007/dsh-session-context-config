/**
 * 输出 token 上限后的自动续轮:按会话记「连续因超长结束的轮次」。
 *
 * 死循环防护:连续 MAX_TOKENS_STREAK_LIMIT 次都因超长退出时,最后一次不再续——
 * 停下来让人接手。任何一次非超长结束(正常完成、失败、被中断)都把该会话的
 * 连续计数清零,下次超长重新从 1 计。用户原话口径:「只有连续 3 次都因为超长
 * 这个原因退出才不自动继续」。
 *
 * 计数只在进程内、按会话:重启或恢复会话后重新计(与 readInstructions 同一口径)。
 * 这里只做纯记账与判定,不碰宿主事件/agent——那部分在 index.ts 接线。
 */
export const MAX_TOKENS_STREAK_LIMIT = 3

/** turn/end 的 reason.kind:只有这个字面量表示「因输出 token 上限而结束」。 */
export const MAX_TOKENS_REASON = 'max-tokens'

/** 自动续轮的消息来源:不冒充人类输入(user 消息允许任意 producer 的 kind,消费方按未知 kind 放行)。 */
export const AUTO_CONTINUE_SOURCE = 'session-context-config:auto-continue'
/** 续轮正文与 Client 截断提示一致:发送「继续」让模型接着输出。 */
export const AUTO_CONTINUE_TEXT = '继续'

export interface ContinueDecision {
  /** 本轮是否要由本插件自动续一轮。 */
  continue: boolean
  /** 该会话当前连续超长次数(诊断用)。 */
  streak: number
}

export interface MaxTokensContinuation {
  observe(sessionId: string | null, reasonKind: unknown): ContinueDecision
  release(sessionId: string | null): void
  dispose(): void
}

export function createMaxTokensContinuation(): MaxTokensContinuation {
  const streaks = new Map<string, number>()

  return {
    /** 一轮结束后记账;拿不到 sessionId 时不记也不续。 */
    observe(sessionId, reasonKind) {
      if (!sessionId) return { continue: false, streak: 0 }
      // 非超长结束(任何其它 reason.kind,含 undefined)清零——「正常结束就中止」。
      if (reasonKind !== MAX_TOKENS_REASON) {
        streaks.delete(sessionId)
        return { continue: false, streak: 0 }
      }
      const streak = (streaks.get(sessionId) ?? 0) + 1
      streaks.set(sessionId, streak)
      return { continue: streak < MAX_TOKENS_STREAK_LIMIT, streak }
    },
    release(sessionId) {
      if (sessionId) streaks.delete(sessionId)
    },
    dispose() {
      streaks.clear()
    },
  }
}
