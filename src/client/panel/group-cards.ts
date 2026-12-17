/** 工具行(组卡片的行级构件)。 */
import { createElement as h, type ReactElement } from 'react'
import { SegmentedControl, Tag, type TagTone } from '@deepseek-ai/dsh-client-ui-primitives'
import { DEFER, deferTokensOf, effective, formatTokens, ON } from '../state/resolve.ts'
import type { CatalogTool, Profile } from '../contract/types.ts'
import { TOOL_STATES } from './options.ts'
import { ToolDescription } from './ToolDescription.ts'
import styles from './panel.module.css'

/** 生效状态标签与分段选择同一套词：注入显示「开启」、隐藏显示「关闭」。 */
const ROW_LABEL: Record<string, string> = { on: '开启', defer: '延迟', off: '关闭', force: '开启' }

/** 本行选择的措辞直接取分段选择表:on 是「默认」(跟随组),不能写成「开启」。 */
const choiceLabel = (value: string): string => TOOL_STATES.find((option) => option.value === value)?.label ?? value

/** 状态色调跟宿主 Tag 的语义走:启用=success、延迟=warning、隐藏=中性灰。 */
const TAG_TONE: Record<string, TagTone> = { on: 'success', defer: 'warning', off: 'neutral', force: 'success' }

/** 每个工具都贴最终生效状态;被组/server 改写时补一条 tooltip 说明本行选择。 */
export function stateTag(effectiveState: string, rowState: string): ReactElement {
  const label = ROW_LABEL[effectiveState] ?? effectiveState
  const overridden = effectiveState !== rowState
  return h(
    'span',
    {
      className: styles.stateTag,
      title: overridden
        ? `由组 / server 决定：生效 ${label}（本行选择：${choiceLabel(rowState)}）`
        : undefined,
    },
    h(Tag, { tone: TAG_TONE[effectiveState] ?? 'outline', className: styles.stateTagInner }, label),
  )
}

/** 体量标签:默认是开启时的总占用;延迟生效时同一枚标签里再带一个初始占用(箭头右侧)。
 *  合并成一枚是因为名字列宽有限:名字 + 状态 + 两枚标签会把长工具名压成省略号,分两行又显拥挤。
 *  估算值必须带「约 N token」:精确的字符数在别处写作「N 字」,两种口径靠前缀与单位区分。
 *  `notWorthwhile` = Host 判定占位不省 token(标记比省下的还多)的工具:实际按完整定义注入,不画箭头。 */
function tokenTag(tokens: number, initial?: number, notWorthwhile?: boolean): ReactElement {
  const total = formatTokens(tokens)
  const shrinks = initial !== undefined && notWorthwhile !== true
  const title = initial === undefined
    ? '总占用：开启时的工具定义（名字 + 描述 + 参数）的估算'
    : shrinks
      ? `总占用：开启时约 ${total} token；延迟时实际注入的占位（【延迟】摘要 + 参数骨架 + 取回提示）约 ${formatTokens(initial)} token`
      : `总占用约 ${total} token；占位（【延迟】标记 + 摘要 + 取回提示）约 ${formatTokens(initial)} token，不比完整定义省，实际按完整定义注入`
  const text = shrinks ? `约 ${total} → ${formatTokens(initial)} token` : `约 ${total} token`
  return h('span', { className: styles.tokenTag, title }, h(Tag, null, text))
}

/** 工具来源:插件标题优先,拿不到就用包短名;完整依据(包名/入口/判定)在 tooltip 里。 */
function sourceLine(tool: CatalogTool): ReactElement {
  const source = tool.source
  return h(
    'span',
    {
      className: `${styles.source}${source?.evidence === 'scan' ? ` ${styles.sourceInferred}` : ''}`,
      title: source?.detail ?? '宿主不提供工具归属信息，且本插件装载前注册的工具无法回溯。',
    },
    `来源 · ${source?.label ?? '未识别'}`,
  )
}

export function toolRow(tool: CatalogTool, profile: Profile, setToolState: (toolName: string, state: string) => void): ReactElement {
  // 宿主保留名(PTC 程序入口)与降级路径下拦不住的工具:这一行只读——分段选择禁用并写明原因,
  // 不让它看起来能关却关不掉。原因由 Host 下发(缺省是旧 Host 的保留名文案)。
  // 生效状态与「本行选择」都按开启:存量档位里记过的 off/defer 既不会生效,写成「本行选择：关闭」
  // 会把宿主的保留说成组 / server 的覆盖,是假信息。
  const readonly = tool.readonly === true
  const state = readonly ? ON : effective(profile, tool)
  const raw = readonly ? ON : profile.tools?.[tool.name] ?? ON
  const deferred = state === DEFER
  const control = h(SegmentedControl, {
    id: `scc-tool-${tool.name}`,
    value: raw,
    options: TOOL_STATES,
    onChange: readonly ? () => {} : (next) => setToolState(tool.name, next),
    label: readonly ? `${tool.name} 状态（只读）` : `${tool.name} 状态`,
    disabled: readonly,
  })
  return h(
    'div',
    { className: styles.tool, key: tool.name },
    h(
      'span',
      { className: styles.nameCell },
      h(
        'span',
        { className: styles.nameLine },
        h('span', { className: styles.nm, title: tool.name }, tool.name),
        stateTag(state, raw),
        tokenTag(tool.tokens, deferred ? deferTokensOf(tool) : undefined, deferred && tool.deferWorthwhile === false),
      ),
      sourceLine(tool),
    ),
    h(ToolDescription, { name: tool.name, text: tool.description ?? '' }),
    readonly
      ? h(
          'span',
          { className: `${styles.control} ${styles.controlReadonly}` },
          control,
          h('span', { className: styles.readonlyNote }, tool.readonlyReason ?? 'PTC 程序入口，由预设决定，不可在此关闭'),
        )
      : h('span', { className: styles.control }, control),
  )
}
