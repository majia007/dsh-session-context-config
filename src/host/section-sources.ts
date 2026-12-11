/**
 * 段来源：给每个 `systemPrompt.section()` 注册记下「谁注册的」，用来发现**未登记的配套段**。
 *
 * 为什么需要：宿主 `PromptSection` 没有「依赖哪些工具」的声明，本插件只能靠
 * `COMPANION_SECTION_MEMBERS` 人工登记「这段是工具说明书」。新插件/宿主升级带来的新段
 * 不会自己进表，漏配的表现是「工具关了、正文还在」——而且完全静默（实测 `team:policy`
 * 就是这么漏的）。
 *
 * 判据不猜内容，只看两条事实：
 * 1. 这个段的**注册包**也在 `tools.register` 里出现过（即它是工具提供方）；
 * 2. 段名既不在成员表、也不在豁免表里。
 * 同时满足就报一条「未登记的配套段」——**只报不改**：是不是该绑工具必须人确认（模式驱动
 * 的段、混合内容的段绑上反而有害，见豁免表）。
 *
 * 与工具来源同一边界：只能看到本插件装载**之后**的注册；栈不可用时静默退化（不报）。
 * 但「检测没在工作」不能静默：`report().patched` 自报告拦截是否装上，面板据此提示
 * 「配套段检测未生效」——否则「没有告警」会被读成「没有漏项」。
 */
import { isCompanionSectionName } from '../tool-guides.ts'
import { SELF_PACKAGE, type SourceIndex } from './sources.ts'
import type { HostContext } from '../types.ts'

/** 一段未登记的配套段。 */
export interface UnboundSection {
  /** 段名。 */
  section: string
  /** 注册它的包（同时也是工具提供方）。 */
  pkg: string
}

/** 段来源索引的自报告（随 `/api/state` 下发）。 */
export interface SectionSourceReport {
  /** 注册拦截是否装上了；为 false 时「未登记配套段」清单不可信（一个都发现不了）。 */
  patched: boolean
  /** 已记下注册来源的段名数（按段名去重）。 */
  captured: number
}

/** 段来源索引。 */
export interface SectionSourceIndex {
  /** 未登记的配套段（按段名排序）；每次 `/api/state` 现算。 */
  unbound(): UnboundSection[]
  /** 自报告：拦截是否生效、记了多少段。 */
  report(): SectionSourceReport
  /** 撤销注册拦截。 */
  dispose(): void
}

/** 明确「不是工具说明书」的段：模式驱动或混合内容，成员表刻意不收，因此豁免告警。 */
const EXEMPT_SECTIONS = new Set([
  // 计划模式的行为约束：工具隐藏后约束照样成立（见 tool-guides.ts 表注释）。
  'plan:policy',
  'plan:status',
  // 一半是文件链接格式规则，present 关闭时走「换正文」而不是移除。
  'ui:deliverable-file-references',
])

const ORIGINAL = Symbol.for('cordis.original')
const PATCH_FLAG = Symbol.for('jia-tools.session-context-config.section-patch')

/**
 * 建立段来源索引，并在装载时立刻装上 `systemPrompt.section` 拦截。
 * @param ctx - 本插件 apply 的 Host ctx。
 * @param sources - 工具来源索引（复用其调用栈解析与「工具提供方」集合）。
 * @param note - 诊断回调（软失败不抛：拦截装不上只是少一条告警，但 `report()` 会如实反映）。
 * @returns 索引与卸载函数；宿主没有 systemPrompt 服务时返回未拦截的空实现。
 */
export function createSectionSources(
  ctx: HostContext,
  sources: SourceIndex,
  note: (source: string, error: unknown) => void,
): SectionSourceIndex {
  /** 段名 → 注册包（栈解析失败时为 undefined）。 */
  const captured = new Map<string, string | undefined>()
  let patched = false
  const uninstall = installRecorder()

  return { unbound, report, dispose }

  function report(): SectionSourceReport {
    return { patched, captured: captured.size }
  }

  /** 装上注册拦截；返回撤销函数。 */
  function installRecorder(): () => void {
    try {
      const service = ctx.get('systemPrompt') as Record<PropertyKey, unknown> | undefined
      // ctx.get 返回 traceable 代理；original 符号能拿到服务实例本身（与工具来源同一手法）。
      const raw = (service?.[ORIGINAL] ?? service) as Record<PropertyKey, unknown> | undefined
      if (!raw || typeof raw.section !== 'function') return () => {}
      // 上一份拦截还在（旧实例没来得及卸载）：不叠第二层，本实例如实报「未拦截」。
      if (raw[PATCH_FLAG] === true) return () => {}
      const original = raw.section as (this: unknown, section: unknown) => unknown
      // 宿主里 section 在原型上，删掉自有属性即可还原；若是自有属性（测试桩/未来实现）必须写回原值。
      const hadOwn = Object.hasOwn(raw, 'section')
      const patchedSection = function patchedSection(this: unknown, section: unknown): unknown {
        try {
          const name = (section as { name?: unknown } | null | undefined)?.name
          // 同名段后注册的覆盖前一个（宿主语义），来源也取最后一次。
          if (typeof name === 'string' && name) captured.set(name, sources.callerPackage())
        } catch (error) {
          note('section capture', error)
        }
        return original.call(this, section)
      }
      raw.section = patchedSection
      raw[PATCH_FLAG] = true
      patched = true
      return () => {
        try {
          if (raw.section === patchedSection) {
            if (hadOwn) raw.section = original
            else delete raw.section
            delete raw[PATCH_FLAG]
          }
        } catch (error) {
          note('section patch dispose', error)
        }
        patched = false
      }
    } catch (error) {
      note('section patch', error)
      return () => {}
    }
  }

  function unbound(): UnboundSection[] {
    const withTools = sources.toolPackages()
    const out: UnboundSection[] = []
    for (const [section, pkg] of captured) {
      // 拿不到包名（栈不可用）时不报：宁缺一条告警，也不要凭猜测指认来源。
      if (!pkg || pkg === SELF_PACKAGE || !withTools.has(pkg)) continue
      if (isCompanionSectionName(section) || EXEMPT_SECTIONS.has(section)) continue
      out.push({ section, pkg })
    }
    return out.sort((left, right) => left.section.localeCompare(right.section))
  }

  function dispose(): void {
    uninstall()
    captured.clear()
  }
}
