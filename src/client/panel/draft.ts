/** 面板草稿的派生:把快照里的 profiles 深拷贝成可编辑草稿。
 *
 * 旧 Host 的档位没有 `baseline`,只有顶层 `baseline`。这里必须用顶层值兜底,
 * 不能用模板默认值（内置预设全关）：否则升级后首次打开会把用户已开启的开关显示成关闭。
 */
import { BASELINE_DEFAULTS } from '../../baseline.ts'
import type { BaselineState, Profile, Snapshot } from '../contract/types.ts'

export interface PanelDraft {
  profiles: Profile[]
  lastUsedId: string
}

export const DEFAULT_BASELINE: BaselineState = { ...BASELINE_DEFAULTS, customText: '' }

export function draftOf(value: Snapshot): PanelDraft {
  // 逐键补齐:旧 Host 快照的 baseline 可能缺新增字段(Host 侧把缺字段归一化成 false),
  // 整份丢掉会把已有的开关重置;仍以顶层 baseline 为底,不用模板默认值覆盖用户值。
  const fallback: BaselineState = { ...DEFAULT_BASELINE, ...value.baseline }
  return JSON.parse(JSON.stringify({
    profiles: value.profiles.map((profile) => ({
      ...profile,
      baseline: { ...fallback, ...profile.baseline },
    })),
    lastUsedId: value.lastUsedId,
  }))
}
