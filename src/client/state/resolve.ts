/**
 * 档位解析(与 Host 同一套规则)——跨端同规则双份的 client 侧。
 * 改这里必须同步 src/host/tools.ts 的 effectiveState,规则原文见 docs/host-tools-and-catalog.md「四级状态解析（位置即优先级）」。
 */
import { isReservedTool } from '../../tool-names.ts'
import type { CatalogTool, Profile, Snapshot } from '../contract/types.ts'

export const ON = 'on'
export const DEFER = 'defer'
export const OFF = 'off'
export const FORCE = 'force'

export const NONE = 'none'

export const STATE_LABEL: Record<string, string> = { on: '开启', defer: '延迟', off: '关闭', force: '开启' }

export function effective(profile: Partial<Profile>, tool: { name: string; group: string; server?: string | null; readonly?: boolean }): string {
  // 宿主保留名不进档位作用面:名单来自 `../tool-names.ts`(Host 与 Client 共用一份,改一侧必改另一侧)。
  // Host 的 planFor 直接跳过(既隐藏不了也延迟不了),这里必须同样返回开启——否则面板会把它
  // 显示成「关闭」而它实际一直可见,又成了「看起来能关、其实没关」。
  // 降级拦截时 Host 同样把拦不住的工具从计划剔除并标 readonly:这里与 Host 计划同口径恒为开启。
  if (tool.readonly === true || isReservedTool(tool.name)) return ON
  const groupState = profile.groups?.[tool.group] ?? ON
  const serverState = tool.server ? profile.servers?.[tool.server] ?? ON : ON
  const toolState = profile.tools?.[tool.name] ?? ON
  if (groupState === FORCE) return ON
  if (toolState === FORCE) return ON
  if (groupState === OFF) return OFF
  if (serverState === FORCE) return ON
  if (serverState === OFF) return OFF
  if (toolState === OFF) return OFF
  if (toolState === DEFER) return DEFER
  if (groupState === DEFER || serverState === DEFER) return DEFER
  return ON
}

/** 延迟时的初始占用:新 Host 在目录里算好;旧快照缺字段时按总占用的 35% 估(历史口径)。
 *  Host 判定「占位不比完整定义省」的工具按完整定义注入,初始占用就是总占用——否则
 *  组卡片会把省不下来的量算成省了的(`deferWorthwhile: false`)。 */
export function deferTokensOf(tool: { tokens: number; deferTokens?: number; deferWorthwhile?: boolean }): number {
  if (tool.deferWorthwhile === false) return tool.tokens
  return tool.deferTokens ?? Math.max(8, Math.round(tool.tokens * 0.35))
}

export function statsFor(profile: Partial<Profile>, tools: CatalogTool[], presetToolNames: Set<string> | null) {
  let on = 0
  let defer = 0
  let off = 0
  let onTokens = 0
  let deferTokens = 0
  for (const tool of tools) {
    if (presetToolNames && !presetToolNames.has(tool.name)) continue
    const state = effective(profile, tool)
    if (state === ON) {
      on += 1
      onTokens += tool.tokens
    } else if (state === DEFER) {
      defer += 1
      deferTokens += deferTokensOf(tool)
    } else {
      off += 1
    }
  }
  return { on, defer, off, onTokens, deferTokens }
}

export function formatTokens(value: number): string {
  if (!Number.isFinite(value)) return '—'
  if (value >= 1000) return `${(value / 1000).toFixed(value >= 10000 ? 0 : 1)}k`
  return String(Math.round(value))
}

export function presetNames(snapshot: Snapshot | null, presetId: string | null | undefined): Set<string> | null {
  const preset = snapshot?.presets?.find((item) => item.id === presetId)
  return preset ? new Set(preset.tools.map((tool) => tool.name)) : null
}
