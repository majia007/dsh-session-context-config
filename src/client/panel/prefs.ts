/**
 * 配置面板的显示偏好(卡片折叠态、「系统提示词」卡里的自动注入条目光开关)。
 *
 * 只是前端显示偏好:不写档位、不改注入,所以存 localStorage 而不是状态文件——
 * 同一份档位在不同机器上打开时,折叠了哪张卡对装配毫无影响。按页面记住,
 * 首次打开(或存储不可用)一律回到「全部展开、自动条目显示」的默认态。
 */
const STORAGE_KEY = 'dsh-session-context-config:panel-prefs'

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

function readAll(): Record<string, unknown> {
  try {
    const raw = storage()?.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

/** 读一条布尔偏好;值缺失或类型不对(被外部改坏)时用缺省值,不抛错。 */
export function readPref(key: string, fallback: boolean): boolean {
  const value = readAll()[key]
  return typeof value === 'boolean' ? value : fallback
}

/** 写一条布尔偏好;存储不可用(隐私模式、配额满)时只影响记忆,不影响本次显示。 */
export function writePref(key: string, value: boolean): void {
  try {
    const all = readAll()
    all[key] = value
    storage()?.setItem(STORAGE_KEY, JSON.stringify(all))
  } catch {
    /* 忽略:偏好记不住,面板照常工作 */
  }
}
