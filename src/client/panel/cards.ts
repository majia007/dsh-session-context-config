/** 配置页卡片:ConfigCard 统一卡头(可折叠),按最终请求里的消息分卡;system 卡内每段单独开关。 */
import { createElement as h, Fragment, useId, useState, type ReactElement, type ReactNode } from 'react'
import { SegmentedControl } from '@deepseek-ai/dsh-client-ui-primitives'
import { BASELINE_SECTIONS, BASELINE_SECTION_NAME, BASELINE_TEXT } from '../../baseline.ts'
import { estimateTokens } from '../../tokens.ts'
import { COMPANION_SECTION_MEMBERS, expandCompanionMembers, isCompanionSectionName } from '../../tool-guides.ts'
import { formatTokens, OFF, ON, effective } from '../state/resolve.ts'
import type { AskToolStatus, CatalogTool, ChannelPreview, ObservedChannel, Profile, PromptContextState, Snapshot } from '../contract/types.ts'
import { stateTag } from './group-cards.ts'
import { DEFAULT_BASELINE } from './draft.ts'
import { readPref, writePref } from './prefs.ts'
import {
  ASK_TIMEOUT_MODES,
  CONTEXT_SWITCHES,
  KNOWN_CHANNEL_IDS,
  KNOWN_CHANNEL_SOURCES,
  SECTION_OPTIONS,
  inferContextOption,
  inferSectionOption,
  type ChannelCardOption,
  type ContextOption,
  type SectionOption,
} from './options.ts'
import styles from './panel.module.css'

type Patch = (mutate: (target: Profile) => void) => void

/** 一段注入正文的估算 token;面板只拿到截断后的前缀时,按全文长度比例放大。 */
function tokensOf(text: string | undefined, fullChars?: number, truncated?: boolean): number {
  const value = text ?? ''
  const estimate = estimateTokens(value)
  if (!truncated || fullChars === undefined || value.length === 0 || fullChars <= value.length) return estimate
  return Math.max(estimate, Math.round((estimate * fullChars) / value.length))
}

type SectionEntry = Snapshot['sections'][number]

/** 附加规则由当前档位的 `profile.baseline` 控制,在列表末尾单独渲染,不进 `profile.sections`。 */
// 名字直接从段常量派生:新增一段漏加这里,它会在段列表里多出一行(与附加规则区重复)。
const BASELINE_NAMES = new Set(Object.values(BASELINE_SECTION_NAME))

/** 折叠态按卡片标题记住:切页签、重开面板都保持用户的展开选择(只存浏览器本地)。 */
const CARD_PREF = 'card:'

/** 「显示自动注入的条目」也是显示偏好,按页面记住,默认显示(与加开关之前一致)。 */
const AUTO_PREF = 'sections:auto'

/**
 * 折叠箭头按钮(卡头热区里的键盘 / 读屏入口)。
 *
 * 鼠标点整块卡头也能收展,这个按钮是给键盘和读屏用的显式入口;自身的 click 要
 * stopPropagation,否则与外层热区的 handler 各跑一次、一开一合等于没动。
 */
export function CardToggle({ title, open, controls, onToggle }: {
  /** 折叠对象的可读名(用于 aria-label「收起「xxx」」)。 */
  title: string
  open: boolean
  controls: string
  onToggle(): void
}): ReactElement {
  return h(
    'button',
    {
      type: 'button',
      className: styles.msgToggle,
      'aria-expanded': open,
      'aria-controls': controls,
      'aria-label': open ? `收起「${title}」` : `展开「${title}」`,
      title: open ? '收起' : '展开',
      onClick: (event: { stopPropagation(): void }) => {
        event.stopPropagation()
        onToggle()
      },
    },
    h('span', { className: styles.msgChevron, 'data-open': open ? 'true' : 'false', 'aria-hidden': 'true' }, '▸'),
  )
}

/**
 * 配置页卡片（本目录公共组件）:可折叠卡头(折叠箭头 + 标题 + 可选 role 徽标 + 说明) + 分割线 + 正文。
 *
 * 消息卡传 role(它是请求里的一条消息);「DSH 默认行为」这类配置卡省略 role,
 * 但共用同一套卡头。新卡片复用它,不要自己拼 `card + cardTitle + hint`。
 *
 * **卡头不放开关**:整块卡头是折叠热区,开关放这里既要点得准、又没地方写「开启后会
 * 发生什么」;卡级开关一律放正文首行(PolicyRow),卡头只留标题、说明、统计与徽标。
 * 正文折叠时用 `hidden` 而非卸载:格子里有输入框(手动添加 kind、人设文本),卸载会丢半截输入。
 */
export function ConfigCard({ role, title, note, children }: {
  role?: 'developer' | 'user'
  title: string
  note: string
  children?: ReactNode
}): ReactElement {
  const pref = `${CARD_PREF}${title}`
  const [open, setOpen] = useState(() => readPref(pref, true))
  const bodyId = useId()
  const toggle = (): void => {
    setOpen(!open)
    writePref(pref, !open)
  }
  return h(
    'section',
    { className: `${styles.card} ${styles.msgCard}`, 'data-open': open ? '1' : '0' },
    h(
      'div',
      { className: styles.msgHead, onClick: toggle },
      h(
        'div',
        { className: styles.msgTitleRow },
        h(CardToggle, { title, open, controls: bodyId, onToggle: toggle }),
        h('h2', { className: styles.msgCardTitle }, title),
        // 徽标只表达消息角色:不是消息的卡不传 role,标题行就只有标题。
        role === undefined
          ? null
          : h('span', { className: `${styles.msgBadge} ${role === 'developer' ? styles.msgBadgeSystem : ''}` }, `role: ${role}`),
      ),
      h('p', { className: styles.msgNote }, note),
    ),
    h('div', { className: styles.msgBody, id: bodyId, hidden: !open }, children),
  )
}

/**
 * 卡级开关区:正文首行的一行轨道开关,与下方内容之间画 `0.5px` 分割线,线上下留白相等。
 *
 * 「系统提示词」的「显示自动注入的条目」与「其他注入消息」的「新发现的类型默认拦截」
 * 共用这一份版式(一个是显示偏好、一个是拦截策略):同一种卡级开关只有一种位置与观感,
 * 别再给新卡发明第二种(版式口径见 docs/dsh-web-ui.md §8)。
 */
function PolicyRow({ children }: { children: ReactNode }): ReactElement {
  return h('div', { className: styles.cardPolicy }, children)
}

/**
 * 「显示自动注入的条目」:只控制配套段行在列表里显不显示,不写档位——
 * 那些段是否注入由绑定工具的终态决定(Host 的 `hiddenCompanionSection`)。
 * 语义是「显示/隐藏」而不是「开启/关闭注入」,所以用轨道开关 + PolicyRow,与行内的复选行分开。
 */
function AutoSectionsSwitch({ count, shown, onChange }: {
  count: number
  shown: boolean
  onChange(shown: boolean): void
}): ReactElement {
  return h(SwitchRow, {
    checked: shown,
    onChange,
    title: '显示自动注入的条目',
    meta: shown ? `共 ${count} 项 · 跟随工具状态` : `已隐藏 ${count} 项`,
    desc: 'tool:* 工具引导、mcp:<server> 服务器指令这类配套段随绑定工具的终态自动注入，不能单独开关；这里只控制它们在下面的列表里显不显示，不影响实际注入。',
    tooltip: '自动注入的条目（tool:*、mcp:<server> 等配套段）是否注入由绑定工具的终态决定，本开关只控制显示。',
  })
}

/** 分区小标题 + 说明 + 分割线:用于区分额外注入与工具目录。 */
export function SectionHeading({ title, desc }: { title: string; desc: string }): ReactElement {
  return h(
    'div',
    { className: styles.sectionHead },
    h('div', { className: styles.sectionTitle }, title),
    h('p', { className: styles.sectionDesc }, desc),
  )
}

function Tags({ names, tags }: { names?: string[]; tags?: string[] }): ReactElement {
  return h(
    'span',
    { className: styles.tags },
    ...(names ?? []).map((name) => h('span', { className: styles.codeChip, key: name }, name)),
    ...(tags ?? []).map((tag) => h('span', { className: styles.tag, key: tag }, tag)),
  )
}

function SegmentRow({ checked, onChange, title, desc, meta, disabled, tooltip, className }: {
  checked: boolean
  onChange(checked: boolean): void
  title: ReactNode
  desc: ReactNode
  meta?: ReactNode
  disabled?: boolean
  /** 悬停整行显示的文本;HTML title 里的 \n 会被浏览器渲染成换行。 */
  tooltip?: string
  /** 附加类名(子开关缩进用,见 panel.module.css 的 .segmentChild)。 */
  className?: string
}): ReactElement {
  return h(
    'label',
    { className: `${styles.segment}${disabled ? ` ${styles.segmentOff}` : ''}${className ? ` ${className}` : ''}`, title: tooltip },
    h('input', {
      type: 'checkbox',
      checked,
      disabled: disabled === true,
      onChange: (event: { target: { checked: boolean } }) => onChange(event.target.checked),
    }),
    h(
      'span',
      { className: styles.segmentBody },
      h(
        'span',
        { className: styles.segmentTitle },
        title,
        meta === undefined ? null : h('span', { className: styles.segmentMeta }, meta),
      ),
      h('span', { className: styles.segmentDesc }, desc),
    ),
  )
}

function baselineRows(profile: Profile, patchBaseline: (key: string, value: boolean | string) => void): ReactElement[] {
  // 行标题、段名与说明都取自注册表:注入正文的 H2 由同一个 label 派生,两边不会再漂。
  const rows = BASELINE_SECTIONS.map((section) => ({
    key: section.key,
    label: section.label,
    name: section.name,
    desc: section.desc,
    text: BASELINE_TEXT[section.key],
  }))
  const baseline = profile.baseline ?? DEFAULT_BASELINE
  const customOn = baseline.custom === true
  const customText = baseline.customText ?? ''
  // 体量一律按估算 token 写(与段行同一口径);自定义文本为空时没有可估的正文。
  const customMeta = customText.trim() ? `约 ${formatTokens(estimateTokens(customText))} token` : '空文本不发送'
  return [
    ...rows.map((row) => h(SegmentRow, {
      key: row.key,
      checked: baseline[row.key] !== false,
      onChange: (checked) => patchBaseline(row.key, checked),
      tooltip: row.text,
      title: h('span', { className: styles.segmentLabel }, row.label, h(Tags, { names: [row.name] })),
      desc: row.desc,
      meta: `约 ${formatTokens(estimateTokens(row.text))} token`,
    })),
    h(SegmentRow, {
      key: 'custom',
      checked: customOn,
      onChange: (checked) => patchBaseline('custom', checked),
      tooltip: customText.trim() ? customText : undefined,
      title: h('span', { className: styles.segmentLabel }, '自定义文本', h(Tags, { names: ['session-context-config:custom-text'] })),
      desc: '自由输入的提示词；勾选后对当前档位生效，留空不发送。',
      meta: customMeta,
    }),
    h('textarea', {
      key: 'customText',
      className: styles.textarea,
      'aria-label': '自定义附加文本',
      value: customText,
      maxLength: 20000,
      // 未勾选也允许编辑:先写好文本,再勾选开关生效。
      placeholder: '输入要附加的文本（支持多行）；勾选上方开关后注入。',
      onChange: (event: { target: { value: string } }) => {
        patchBaseline('customText', event.target.value)
      },
    }),
  ]
}

/**
 * 段列表按**实际装配顺序**排列:目录里出现的段直接用它在 assembly.sections 的
 * 下标(宿主已按 order 排好);当前没出现的已知段按静态 order 插到对应位置。
 * 人设两个固定槽位始终出现(prefix order 0 / suffix 10200),即使当前文本为空。
 */
function orderedSections(sections: SectionEntry[], disabled: Set<string>, serverNames: Set<string>): SectionOption[] {
  const index = new Map(sections.map((section, position) => [section.name, position]))
  const options = new Map<string, SectionOption>()
  // 配套段:tool:* / mcp:<server> / 成员表里的段按名字,裸 server 名段(linear / notion /
  // tencent-docs)按宿主 server 名单认出来——与 Host 同一套判据。
  const isCompanionSection = (name: string): boolean => isCompanionSectionName(name) || serverNames.has(name)
  // 已知段一律列出(与上下文卡同口径),不按「当前是否出现」隐藏:条件段在条件未触发、
  // 或提供它的插件没装载时也占一行,meta 标「当前未出现」。隐藏的代价是用户不知道这个
  // 开关存在——实测团队协作段在团队模式关闭时整行消失,被当成「根本没有这个配置」。
  // 配套段同样列,但渲染成只读行 + 绑定明细:它们是否注入由绑定工具的终态决定,
  // 列出来用户才知道该去工具表里关哪一项。
  for (const option of SECTION_OPTIONS) {
    if (BASELINE_NAMES.has(option.name)) continue
    options.set(option.name, option)
  }
  for (const section of sections) {
    if (BASELINE_NAMES.has(section.name) || options.has(section.name)) continue
    const inferred = inferSectionOption(section.name)
    if (serverNames.has(section.name)) {
      options.set(section.name, { ...inferred, label: `${section.name} 服务器指令`, desc: 'MCP 服务器指令；随该 server 的终态自动注入或移除，不单独配置。', companion: true })
      continue
    }
    // Host 的 companion 标记是权威:新出现的配套段即使没有静态目录项也要按只读行渲染。
    options.set(section.name, section.companion === true ? { ...inferred, companion: true } : inferred)
  }
  for (const name of disabled) {
    if (BASELINE_NAMES.has(name) || options.has(name) || isCompanionSection(name)) continue
    options.set(name, inferSectionOption(name))
  }
  const present = [...options.values()]
    .filter((option) => index.has(option.name))
    .sort((left, right) => index.get(left.name)! - index.get(right.name)!)
  const absent = [...options.values()]
    .filter((option) => !index.has(option.name))
    .sort((left, right) => (left.order ?? Number.POSITIVE_INFINITY) - (right.order ?? Number.POSITIVE_INFINITY) || left.name.localeCompare(right.name))
  // 已知 order 的缺席段插到第一个 order 大于它的在场段之前;动态段(无 order)不参与插入点判定。
  const ordered: SectionOption[] = []
  for (const option of present) {
    if (option.order !== undefined) {
      while (absent.length > 0 && (absent[0].order ?? Number.POSITIVE_INFINITY) < option.order) ordered.push(absent.shift()!)
    }
    ordered.push(option)
  }
  ordered.push(...absent)
  return ordered
}

/**
 * 人设槽位:一个开关(是否发送) + 一个覆盖开关 + 文本域,两个槽位各自独立。
 * current 是当前 live 装配出的该槽位正文(没覆盖时就是部署文本),用作 tooltip;
 * 覆盖生效时用草稿文本,保证未保存的编辑也能在悬停里预览。
 */
function PersonaBlock({ option, profile, patch, tokens, current }: {
  option: SectionOption
  profile: Profile
  patch: Patch
  tokens?: number
  current?: string
}): ReactElement {
  const key = option.persona!
  const config = profile.prompt[key]
  const on = config.enabled !== false
  // 关闭状态由复选框表达,体量照常显示;关闭后装配正文为空(拿不到就一直为空),
  // 只有覆盖文本能算,此时退回「沿用部署」不带数字。
  const meta = config.override
    ? config.text.length > 0 ? `覆盖 · 约 ${formatTokens(estimateTokens(config.text))} token` : '覆盖为空 · 不发送'
    : tokens !== undefined && tokens > 0 ? `沿用部署 · 约 ${formatTokens(tokens)} token` : '沿用部署'
  const effective = !on
    ? '该槽位已关闭，不发送。'
    : config.override
      ? config.text.length > 0 ? config.text : '覆盖为空，不发送该槽位。'
      : current && current.length > 0 ? current : '部署文本为空，不发送该槽位。'
  const replaced = !on
    ? '该槽位已关闭，不发送。'
    : current && current.length > 0 ? `当前生效文本（勾选覆盖后将替换这段）：\n\n${current}` : '当前生效文本为空。'
  return h(
    Fragment,
    null,
    h(SegmentRow, {
      checked: on,
      onChange: (checked) => patch((target) => {
        target.prompt[key].enabled = checked
      }),
      title: h('span', { className: styles.segmentLabel }, option.label, h(Tags, { names: [option.name] })),
      desc: option.desc,
      meta,
      tooltip: effective,
    }),
    h(SegmentRow, {
      checked: config.override,
      disabled: !on,
      onChange: (checked) => patch((target) => {
        target.prompt[key].override = checked
      }),
      title: h('span', { className: styles.segmentLabel }, '覆盖部署文本'),
      desc: '为空则不发送该槽位；不为空则替换部署文本。文本里的 {{model}} / {{provider}} 按当前模型展开，{{shell}} 按当前会话的 shell 工具（pwsh / bash）展开。',
      tooltip: replaced,
    }),
    h('textarea', {
      className: styles.textarea,
      value: config.text,
      maxLength: 20000,
      disabled: !on || !config.override,
      placeholder: !on
        ? '该槽位已关闭，不发送。'
        : config.override
          ? '输入替换文本；留空即不发送该槽位。'
          : '勾选「覆盖部署文本」后可输入替换文本。',
      onChange: (event: { target: { value: string } }) => {
        const value = event.target.value
        patch((target) => {
          target.prompt[key].text = value
        })
      },
    }),
  )
}

/**
 * 配套段绑定的工具名:成员表 > `tool:<name>` > `mcp:<server>` > 裸 server 名段。
 *
 * 与 Host `hiddenCompanionSection` 同一套绑定关系(成员表共用 `tool-guides.ts`),
 * 面板据此现算「本段会不会注入」与逐工具的终态;`mcp:` 与裸 server 名的成员
 * 只能从工具目录反查。
 */
function companionMembers(name: string, tools: CatalogTool[]): string[] {
  const members = COMPANION_SECTION_MEMBERS[name]
  // 前缀成员(stagehand_*)按工具目录展开:否则明细里列的是模式本身、终态永远是「不在目录」。
  if (members !== undefined) return expandCompanionMembers(members, tools.map((tool) => tool.name))
  if (name.startsWith('tool:')) return [name.slice(5)]
  if (name.startsWith('mcp:')) {
    const server = name.slice(4).replace(/:tools$/, '')
    return tools.filter((tool) => tool.server === server).map((tool) => tool.name)
  }
  // 裸 server 名段(内置连接器 linear / notion / tencent-docs 这么注册)。
  return tools.filter((tool) => tool.server === name).map((tool) => tool.name)
}

export function SystemMessageCard({ profile, patch, patchBaseline, sections, tools, mcpServers, exclusive }: {
  profile: Profile
  patch: Patch
  patchBaseline(key: string, value: boolean | string): void
  sections: SectionEntry[]
  tools?: CatalogTool[]
  /** 宿主已配置/已注册的 MCP server 名;旧快照缺省时退回按工具目录的 server 字段推断。 */
  mcpServers?: string[]
  /**
   * 本档位下「系统提示词被预设独占」的会话(快照 `live[].exclusive`)。
   * `takeover` 为 true = 本档位已按同名普通段接管,独占语义消失;为 false = 独占仍生效,
   * 段开关在那些会话里没有对象——面板必须说出来,不能让开关看起来能用其实没用。
   */
  exclusive?: Array<{ section: string; takeover: boolean }>
}): ReactElement {
  const disabled = new Set(
    Object.entries(profile.sections ?? {})
      .filter(([name, enabled]) => enabled === false && !BASELINE_NAMES.has(name))
      .map(([name]) => name),
  )
  const chars = new Map(sections.map((section) => [section.name, section.chars]))
  const texts = new Map(sections.map((section) => [section.name, section.text ?? '']))
  const toolByName = new Map((tools ?? []).map((tool) => [tool.name, tool]))
  // 裸 server 名段(内置连接器)靠宿主 server 名单认出来,与 Host 同一判据;旧快照没有
  // 该字段时退回按工具目录的 server 字段推断(按需加载时可能不全,只作兜底)。
  const serverNames = new Set([
    ...(mcpServers ?? []),
    ...(tools ?? []).map((tool) => tool.server).filter((name): name is string => name !== null && name !== undefined),
  ])
  // 计划模式的退出工具被隐藏时提示:否则用户进了计划模式会发现模型卡在里面出不来
  // (退出工具不可见,只剩用户手动 /plan off)。
  const exitPlanHidden = effective(profile, { name: 'exit_plan_mode', group: 'workflow', server: null }) === OFF

  const options = orderedSections(sections, disabled, serverNames)
  // 自动注入的条目(配套段)的显隐是显示偏好,不写档位:关掉只是把行收起来,
  // 它们注不注入仍由绑定工具的终态决定。默认显示,与加开关之前的行为一致。
  const autoCount = options.filter((option) => option.companion === true).length
  const [showAuto, setShowAuto] = useState(() => readPref(AUTO_PREF, true))
  const rows = showAuto ? options : options.filter((option) => option.companion !== true)

  // 预设独占系统提示词的会话提示。独占段在装配的 waterfall 之后被宿主恢复成唯一一段,
  // 段开关在那些会话里没有对象;能改变它的只有人设覆盖(接管后原本被压制的段会全部回来)。
  // 两种状态分别提示:未接管 = 开关无效的原因;已接管 = 代价(哪些段回来了)。
  const exclusiveRows = exclusive ?? []
  const exclusiveBlocked = [...new Set(exclusiveRows.filter((entry) => !entry.takeover).map((entry) => entry.section))]
  const exclusiveTaken = [...new Set(exclusiveRows.filter((entry) => entry.takeover).map((entry) => entry.section))]
  const exclusiveNotes: ReactElement[] = []
  if (exclusiveBlocked.length > 0) {
    exclusiveNotes.push(h(
      'p',
      { className: styles.hint, 'data-kind': 'exclusive-blocked' },
      h('span', { className: styles.segmentWarn }, '预设独占系统提示词：'),
      `本档位下的会话只发送 ${exclusiveBlocked.join('、')} 这一段，下面的段开关在它里面没有对象。勾选人设「覆盖部署文本」会接管它——接管后独占语义消失，原本被压制的段全部恢复。`,
    ))
  }
  if (exclusiveTaken.length > 0) {
    exclusiveNotes.push(h(
      'p',
      { className: styles.hint, 'data-kind': 'exclusive-takeover' },
      h('span', { className: styles.segmentWarn }, '已接管预设独占的系统提示词：'),
      `${exclusiveTaken.join('、')} 已按普通段发送（不带 complete）。被独占压制的段因此全部恢复；把人设两个槽位都恢复为「沿用部署」即可回到独占。`,
    ))
  }

  const sectionRows = rows.map((option) => {
    if (option.persona !== undefined) {
      return h(PersonaBlock, {
        key: option.name,
        option,
        profile,
        patch,
        tokens: tokensOf(texts.get(option.name), chars.get(option.name)),
        current: texts.get(option.name),
      })
    }
    const on = !disabled.has(option.name)
    const count = chars.get(option.name)
    const text = texts.get(option.name)
    // 配套段:只读行 + 可折叠的「因 tool 注入」明细。是否注入由绑定工具的终态决定
    // (Host 的 hiddenCompanionSection 同一份规则),这里按草稿现算,改工具设置即时反映。
    if (option.companion === true) {
      const members = companionMembers(option.name, tools ?? [])
      const states = members.map((name) => ({ name, state: toolByName.get(name) === undefined ? null : effective(profile, toolByName.get(name)!) }))
      const injected = states.some((entry) => entry.state !== null && entry.state !== OFF)
      return h(
        Fragment,
        { key: option.name },
        h(SegmentRow, {
          checked: injected,
          // 只读:勾选态表达「本段当前会不会被注入」,改它没有意义,要改就改绑定的工具。
          onChange: () => {},
          disabled: true,
          title: h('span', { className: styles.segmentLabel }, option.label, h(Tags, { names: [option.name], tags: ['自动'] })),
          // 计划模式两段同为配套段后仍保留退出方式提示:exit_plan_mode 被隐藏时
          // 模型进计划模式只能靠用户 /plan off 退出。
          desc: exitPlanHidden && option.name.startsWith('plan:')
            ? h(Fragment, null, option.desc, h('span', { className: styles.segmentWarn }, ' 本档位隐藏了 exit_plan_mode，进入计划模式后只能用 /plan off 退出。'))
            : option.desc,
          meta: count !== undefined && count > 0 ? `约 ${formatTokens(tokensOf(text, count))} token` : '当前未出现',
          // 配套段不看 profile.sections(Host 同样忽略):只报正文,不说「已关闭」。
          tooltip: text && text.length > 0 ? text : '当前未出现（条件段或空文本）。',
        }),
        h(
          'details',
          { className: styles.sectionDetail },
          h('summary', { className: styles.sectionDetailSummary }, `因 tool 注入 · ${injected ? '会注入' : '不注入'}`),
          states.length === 0
            ? h('div', { className: styles.sectionDetailRow }, '未识别到绑定工具：该段由插件自身状态控制。')
            : states.map((entry) => h(
              'div',
              { className: styles.sectionDetailRow, key: entry.name },
              h('span', { className: styles.sectionDetailName }, entry.name),
              entry.state === null
                ? h('span', { className: styles.sectionDetailNote }, '不在当前工具目录')
                : stateTag(entry.state, entry.state),
            )),
          h('div', { className: styles.sectionDetailRow }, '全关闭即移除本段；延迟不算关闭。'),
        ),
      )
    }
    // 关掉的段不一定还在当前装配里(条件未触发、提供它的插件/预设没装载)。这时
    // 仍列出来是为了让用户能重新开启,但必须标清「当前未出现」,否则会被误读成
    // 「这个档位比别的档位多了一个配置」。
    const mainRow = h(SegmentRow, {
      key: option.name,
      checked: on,
      onChange: (checked) => patch((target) => {
        target.sections = target.sections ?? {}
        if (checked) delete target.sections[option.name]
        else target.sections[option.name] = false
      }),
      title: h('span', { className: styles.segmentLabel }, option.label, h(Tags, { names: [option.name] })),
      // 计划模式两段额外提示退出方式:exit_plan_mode 被隐藏后,模型进了计划模式出不来。
      desc: exitPlanHidden && option.name.startsWith('plan:')
        ? h(Fragment, null, option.desc, h('span', { className: styles.segmentWarn }, ' 本档位隐藏了 exit_plan_mode，进入计划模式后只能用 /plan off 退出。'))
        : option.desc,
      // 关掉的段也可能仍在目录里(另一个档位开着它);有正文就照常报体量,
      // 完全拿不到正文时才写「当前未出现」——关闭本身由复选框表达。
      meta: count === undefined || count === 0 ? '当前未出现' : `约 ${formatTokens(tokensOf(text, count))} token`,
      // 原样注入的段正文(变量已按当前装配渲染);关闭时也给出正文,便于确认关掉的是什么。
      tooltip: on
        ? text && text.length > 0 ? text : '当前未出现（条件段或空文本）。'
        : text && text.length > 0
          ? `该段已关闭，不进入系统消息。关闭前的文本：\n\n${text}`
          : '该段已关闭，且当前装配里没有出现（条件未触发，或提供它的插件/预设未装载）。',
    })
    // 交付物段的子开关:控制是否在该段末尾追加 Windows 路径说明(Host 在同一段上追加,
    // 不是另起一段附加规则)。只在 win32 生效;段本身关掉时子开关一并禁用——关段即撤回整段。
    if (option.name !== 'ui:deliverable-file-references') return mainRow
    return h(
      Fragment,
      { key: option.name },
      mainRow,
      h(SegmentRow, {
        className: styles.segmentChild,
        checked: profile.windowsPathNote !== false,
        disabled: !on,
        onChange: (checked) => patch((target) => {
          target.windowsPathNote = checked
        }),
        title: h('span', { className: styles.segmentLabel }, 'Windows 路径说明'),
        desc: '在该段末尾追加一句 Windows 路径写法：链接目标直接写盘符绝对路径，行号写在尖括号内（如 [file.tsx](<D:\\path\\to\\file.tsx:20>)），不要在盘符前加前导斜杠。仅 Windows 生效。',
        tooltip: '追加在该段末尾的原文：On Windows, drive-letter paths take no leading slash and line numbers stay inside the angle brackets (e.g. [file.tsx](<D:\\path\\to\\file.tsx:20>)).',
      }),
    )
  })

  return h(
    ConfigCard,
    {
      role: 'developer',
      title: '系统提示词',
      note: '以下各段按实际拼装顺序拼成同一条消息，每段可单独开关；悬停各行可查看当前注入的完整文本。段开关与附加规则按档位生效：根会话用自己档位，显式指派的子代理用指派档位，未指派子代理的附加规则跟随所属根会话的档位。',
    },
    // 没有配套段时开关没有意义,不占一行。
    autoCount === 0
      ? null
      : h(PolicyRow, null, h(AutoSectionsSwitch, {
          count: autoCount,
          shown: showAuto,
          onChange: (next: boolean) => {
            setShowAuto(next)
            writePref(AUTO_PREF, next)
          },
        })),
    ...exclusiveNotes,
    ...sectionRows,
    h(SectionHeading, {
      title: '额外注入',
      desc: '以下各项由 dsh-session-context-config 额外加入，不属于 DSH 自带提示词；根会话按当前档位生效，显式指派的子代理按指派档位生效，未指派子代理跟随所属根会话的档位。悬停各行可查看注入的完整文本。',
    }),
    ...baselineRows(profile, patchBaseline),
  )
}

/**
 * 上下文行 = 已知元数据表 + 装配结果里动态发现的名字。
 * **已知项与动态项都全量列出**:配置是黑名单(只记关掉的),多列一项没有副作用,少列一项
 * 就会漏配——空文本的条件上下文同样占一行,标「当前未出现」。排序按已知 order,
 * 动态项排在已知项之后。
 */
function orderedContexts(contexts: PromptContextState[], profile: Profile): ContextOption[] {
  const index = new Map(contexts.map((entry, position) => [entry.name, position]))
  const covered = new Set(CONTEXT_SWITCHES.flatMap((option) => option.contexts))
  const rows: ContextOption[] = CONTEXT_SWITCHES.map((option) => ({ ...option, contexts: [...option.contexts] }))
  for (const entry of contexts) {
    if (covered.has(entry.name)) continue
    rows.push(inferContextOption(entry.name))
    covered.add(entry.name)
  }
  for (const name of Object.keys(profile.contexts ?? {})) {
    if (profile.contexts[name] !== false || covered.has(name)) continue
    rows.push(inferContextOption(name))
    covered.add(name)
  }
  const position = (option: ContextOption): number => {
    const positions = option.contexts
      .map((name) => index.get(name))
      .filter((value): value is number => value !== undefined)
    return positions.length > 0 ? Math.min(...positions) : Number.POSITIVE_INFINITY
  }
  return rows.sort((left, right) => left.order - right.order || position(left) - position(right) || left.id.localeCompare(right.id))
}

export function SnapshotCard({ profile, patch, contexts }: {
  profile: Profile
  patch: Patch
  contexts?: PromptContextState[]
}): ReactElement {
  const entries = new Map((contexts ?? []).map((entry) => [entry.name, entry]))
  const rows = orderedContexts(contexts ?? [], profile)
  return h(
    ConfigCard,
    {
      role: 'user',
      title: '运行时上下文快照',
      note: `以下 ${rows.length} 项拼成当前快照；内容变化时整条重发并声明取代旧快照，旧消息留在历史里。消息以 Current runtime context. This snapshot supersedes earlier runtime-context snapshots. 开头；全部关闭时新建根会话不发这条消息。子代理仍保留身份与委派深度提示。悬停各行可查看当前注入文本。`,
    },
    ...rows.map((option) => {
      const on = option.contexts.every((name) => profile.contexts?.[name] !== false)
      const present = option.contexts
        .map((name) => entries.get(name))
        .filter((entry): entry is PromptContextState => entry !== undefined && entry.chars > 0)
      const tokens = present.reduce((sum, entry) => sum + tokensOf(entry.text, entry.chars), 0)
      const text = present.map((entry) => entry.text ?? '').filter((value) => value.length > 0).join('\n\n')
      return h(SegmentRow, {
        key: option.id,
        checked: on,
        onChange: (checked) => patch((target) => {
          target.contexts = target.contexts ?? {}
          for (const name of option.contexts) {
            if (checked) delete target.contexts[name]
            else target.contexts[name] = false
          }
        }),
        title: h('span', { className: styles.segmentLabel }, option.label, h(Tags, { names: option.contexts })),
        desc: option.desc,
        meta: tokens > 0 ? `约 ${formatTokens(tokens)} token` : '当前未出现',
        tooltip: !on
          ? '该上下文已关闭，不注入。'
          : text.length > 0 ? text : '当前未出现（条件上下文或空文本）。',
      })
    }),
  )
}

export function ChannelCard({ profile, patch, option, preview }: {
  profile: Profile
  patch: Patch
  option: ChannelCardOption
  preview?: ChannelPreview
}): ReactElement {
  const on = profile.channels?.[option.key] !== OFF
  const tooltip = !on
    ? '该通道已关闭：后续请求会滤掉这个来源的消息。已写入会话记录的历史不会删除。'
    : preview?.text
      ? `最近一次注入${preview.truncated ? '（正文已截断）' : ''}：\n\n${preview.text}`
      : '当前会话还没有注入过这条消息；正文由宿主按当前工作区/时间动态生成。'
  return h(
    ConfigCard,
    {
      role: 'user',
      title: option.title,
      note: option.note,
    },
    h(SegmentRow, {
      checked: on,
      onChange: (checked) => patch((target) => {
        target.channels = target.channels ?? {}
        if (checked) delete target.channels[option.key]
        else target.channels[option.key] = OFF
      }),
      title: h('span', { className: styles.segmentLabel }, option.label),
      desc: option.desc,
      tooltip,
    }),
  )
}

/**
 * 自动发现的注入消息清单:已知两条通道之外、由宿主/第三方插件塞进 user 批次的
 * `source.kind`。每行写 `profile.channels[kind]` 的显式状态(放行 `on` / 拦截 `off`);
 * Host 的 pre-step 过滤器按同一键剔除 `off`。运行期消息可能承载状态同步(子代理完成、
 * 压缩检查点、目标轮次),所以文案必须提示风险,不能静默关掉。
 *
 * 卡头下方的轨道开关是**策略**开关(开启 = 新类型默认拦截),不是某一行 kind 的开关:
 * Host 在 pre-step 里给没见过的 kind 补一条记录(拦截记 off、放行记 on),所以
 * `profile.channels` 里放行也有键。记录过的 kind 必须能看见、能改回来——当前没观察到的
 * 那部分单独列在下面,否则「自动拦下来的东西」在清单里没有对象。
 */
export function ObservedMessagesCard({ observed, liveCount, profile, patch }: {
  observed?: ObservedChannel[]
  liveCount?: number
  profile: Profile
  patch: Patch
}): ReactElement {
  const [kindInput, setKindInput] = useState('')
  const rows = (observed ?? []).filter((entry) => !KNOWN_CHANNEL_SOURCES.has(entry.kind))
  const observedKinds = new Set(rows.map((entry) => entry.kind))
  // 已记录但当前档位还没观察到的 kind:手动添加的、以及新类型自动决策的。它们只存在于
  // profile.channels 里,靠这份清单才能显示并改回去。
  const recordedKinds = Object.keys(profile.channels ?? {}).filter((kind) => !observedKinds.has(kind)
    && !KNOWN_CHANNEL_SOURCES.has(kind)
    && !KNOWN_CHANNEL_IDS.has(kind))
  const autoBlock = profile.autoBlockNewChannels === true
  /** 记录一个 kind 的决策:写显式状态而不是删键——删键等于「还没决策」,会被策略重新决策一遍。 */
  const setKind = (kind: string) => (checked: boolean): void => patch((target) => {
    target.channels = target.channels ?? {}
    target.channels[kind] = checked ? ON : OFF
  })
  const addKind = (): void => {
    const kind = kindInput.trim()
    // __proto__ 会改原型而不是写入配置;另外已知通道走专用卡,不在这里重复。
    if (!kind || kind === '__proto__' || KNOWN_CHANNEL_SOURCES.has(kind) || KNOWN_CHANNEL_IDS.has(kind)) return
    patch((target) => {
      target.channels = target.channels ?? {}
      target.channels[kind] = OFF
    })
    setKindInput('')
  }
  const empty = rows.length === 0 && recordedKinds.length === 0
  return h(
    ConfigCard,
    {
      role: 'user',
      title: '其他注入消息（自动发现）',
      note: '只统计使用当前档位的 live 根会话，按 source.kind 聚合；新版本/新插件开始注入后会自动出现在这里。每行可关闭，也可以在底部手动输入一个 kind 提前关闭——关闭会写入 profile.channels[kind]=\'off\'，保存后对新会话/切换该档位生效。顶部开关决定还没见过的类型默认怎么办（拦截或放行），只影响新类型。运行期消息可能承载插件状态同步，不确定就保持开启。悬停行可看最近一次正文。',
    },
    h(PolicyRow, null, h(SwitchRow, {
      checked: autoBlock,
      onChange: (checked) => patch((target) => {
        target.autoBlockNewChannels = checked
      }),
      title: '新发现的类型默认拦截',
      meta: autoBlock ? '新类型默认拦截' : '新类型默认放行',
      desc: '开启后，对话里第一次出现还没见过的 source.kind 时，先把它挡在这次请求之外，并在档位里记一条「关闭」；关闭则照常放行，并记一条「开启」。只处理新类型——已经记下来的按各行自己的开关执行，改这个开关不回改它们。',
      tooltip: '决策在请求发出前完成并写入档位文件，所以重开面板或重启后记录还在。已知两条通道（工作区指令 / 时间采样）走它们自己的卡，不受这里影响。',
    })),
    ...(empty
      ? [h('p', { className: styles.empty }, (liveCount ?? 0) === 0
        ? '当前档位没有 live 根会话，所以没有可聚合的消息。'
        : `当前档位有 ${liveCount} 个 live 根会话，但只观察到工作区指令/时间采样这类已知通道；其它 kind 一旦注入就会出现在这里，也可以在底部手动输入。`)]
      : rows.map((entry) => {
        const on = profile.channels?.[entry.kind] !== OFF
        return h(SegmentRow, {
          key: entry.kind,
          checked: on,
          onChange: setKind(entry.kind),
          title: h('span', { className: styles.segmentLabel }, entry.kind),
          desc: '宿主或第三方插件注入的 user 消息（source.kind）；关闭后这类消息不再进入请求。',
          meta: `${entry.count} 次${entry.chars > 0 ? ` · 约 ${formatTokens(tokensOf(entry.text, entry.chars, entry.truncated))} token` : ''}`,
          tooltip: entry.text ? `${entry.text}${entry.truncated ? '\n\n…（正文已截断）' : ''}` : undefined,
        })
      })),
    ...recordedKinds.map((kind) => {
      const on = profile.channels?.[kind] !== OFF
      return h(SegmentRow, {
        key: `recorded:${kind}`,
        checked: on,
        onChange: setKind(kind),
        title: h('span', { className: styles.segmentLabel }, kind, h(Tags, { tags: [on ? '已放行' : '已拦截'] })),
        desc: on
          ? '已记录的 source.kind（新类型默认放行时记下，或手动改回开启）；当前档位的会话里还没观察到它，保持放行。'
          : '已记录的 source.kind（手动添加或新类型默认拦截时记下）；关闭时这类消息不进入请求。',
        meta: '未观察到',
        tooltip: on ? '已记录为放行：该 kind 以后再出现照常进入请求。改成关闭即按同一键过滤。' : '已记录为拦截：该 kind 的消息不进入请求。',
      })
    }),
    h(
      'div',
      { className: styles.kindAdd },
      h('input', {
        className: styles.input,
        value: kindInput,
        maxLength: 200,
        placeholder: '输入 source.kind（如 compact-checkpoint）',
        'aria-label': '手动添加 source.kind',
        onChange: (event: { target: { value: string } }) => setKindInput(event.target.value),
        onKeyDown: (event: { key: string }) => {
          if (event.key === 'Enter') addKind()
        },
      }),
      h('button', {
        type: 'button',
        className: `${styles.btn} ${styles.kindAddBtn}`,
        disabled: kindInput.trim().length === 0,
        onClick: addKind,
      }, '添加'),
    ),
  )
}

/**
 * 「DSH 默认行为」卡:本插件改写发送行为的开关集合。
 *
 * 这里的开关语义统一为「开启 = 本插件介入,关闭 = 保持宿主原样」,与其它卡里
 * 「勾选 = 注入」的段/上下文开关相反,所以用 role=switch 的轨道开关区分,而不是
 * 复选行:一眼能看出这是行为改写,不是内容选择。
 *
 * 卡片本身走 ConfigCard 的卡头(不传 role):它不是请求里的消息,但和消息卡共用
 * 同一套版式,不做成另一种长得不一样的卡。
 */
function SwitchRow({ checked, onChange, title, desc, meta, tooltip }: {
  checked: boolean
  onChange(checked: boolean): void
  title: ReactNode
  desc: ReactNode
  meta?: ReactNode
  tooltip?: string
}): ReactElement {
  return h(
    'label',
    { className: styles.behaviorRow, title: tooltip },
    h('input', {
      type: 'checkbox',
      role: 'switch',
      className: styles.switchInput,
      checked,
      'aria-checked': checked,
      onChange: (event: { target: { checked: boolean } }) => onChange(event.target.checked),
    }),
    h(
      'span',
      { className: styles.segmentBody },
      h(
        'span',
        { className: styles.segmentTitle },
        h('span', { className: styles.segmentLabel }, title),
        meta === undefined ? null : h('span', { className: styles.segmentMeta }, meta),
      ),
      h('span', { className: styles.segmentDesc }, desc),
    ),
  )
}

export function DefaultBehaviorCard({ profile, patch, askUser }: { profile: Profile; patch: Patch; askUser?: AskToolStatus }): ReactElement {
  const injectedFirst = profile.injectedFirst === true
  const dedupeUserSkill = profile.injectDuplicateSkills === false
  const dedupeSkillTool = profile.dedupeSkillToolResults === true
  const dedupeRead = profile.dedupeReadInstructions === true
  const autoContinue = profile.autoContinueOnMaxTokens === true
  const repairQuotes = profile.repairToolArgumentQuotes === true
  const inheritSubagents = profile.inheritSubagents === true
  // ask_user_question:官方参数结构没变才允许改写(Host 在每次快照里现算)。
  // 开关 = 本插件是否接管等待;秒数 = 接管后的等待时长(留空 = 不设期限,落 -1)。
  const askTimeout = typeof profile.askUserTimeout === 'number' ? profile.askUserTimeout : undefined
  // 只有「宿主参数结构与基线不符」才禁用控件:那说明改写一定出错。没有 live 会话、该档位把
  // 工具延迟加载、定义缺字段都不算——档位是配置面,能否生效要到对应会话创建时才定。
  const askBlocked = askUser?.reason === 'schema'
  const askActive = askTimeout !== undefined
  const secondsValue = askTimeout !== undefined && askTimeout > 0 ? String(askTimeout) : ''
  // 超时后的落地方式:只有「接管 + 填了秒数」才有意义(留空 = -1 永不超时,没有超时后可言)。
  // 缺省 pending = 宿主 timed 工具原本的语义(问题留在界面上仍可回答)。
  const askMode = profile.askUserTimeoutMode === 'auto' ? 'auto' : 'pending'
  const askTimed = askActive && secondsValue !== ''
  // 右上角写实际生效的等待效果。只有本插件自己接管的两档能写死(实现就是如此);
  // 「不介入」时宿主怎么等待由版本与那行 loader 配置决定(legacy 阻塞 / timed 按行配置超时),
  // 所以这里只陈述「宿主原样」,不推断会不会超时。
  const askEffect = !askActive
    ? '不介入，宿主原样'
    : secondsValue
      ? `${secondsValue} 秒后${askMode === 'auto' ? '采用推荐项' : '返回 pending'}`
      : '不会超时，断线可恢复'
  return h(
    ConfigCard,
    {
      title: 'DSH 默认行为',
      note: '这里的开关改写 DSH 默认的发送行为：开启 = 由本插件介入，关闭 = 保持宿主原样。根会话按当前档位生效，显式指派的子代理按指派档位生效，开启继承后未指派子代理沿用根档位（输出截断自动续轮仍是根专属）；切换档位时重新计算。',
    },
    h(SwitchRow, {
      checked: injectedFirst,
      onChange: (checked) => patch((target) => {
        target.injectedFirst = checked
      }),
      title: '注入消息前置',
      meta: injectedFirst ? '上下文在前' : '用户消息在前',
      desc: '把工作区指令、技能目录、运行时快照这三类起始上下文按固定顺序排到用户消息之前发送，跨会话时它们能落进同一段可复用前缀。时间采样（每轮都变，前移没有收益）、技能正文与运行期通知保持宿主顺序。',
      tooltip: '开启后模型看到的顺序变了：三类上下文在前、用户消息在后。关闭时保持宿主默认顺序（用户消息在前、注入消息追加在其后）。',
    }),
    h(SwitchRow, {
      checked: dedupeUserSkill,
      onChange: (checked) => patch((target) => {
        target.injectDuplicateSkills = !checked
      }),
      title: '用户 /技能名 注入去重',
      meta: dedupeUserSkill ? '只留一份' : '宿主默认',
      desc: '宿主在用户消息里出现 /技能名 时无条件注入整份技能正文。开启后，同一份正文已在本会话可见历史里就跳过这次注入；被压缩或替换掉的正文不算，会重新注入。',
      tooltip: '判定依据是本会话将要发送的历史（deriveMessages）：压缩或替换掉的正文不在其中，所以被压缩后会重新注入；拿不到历史时不去重（宁可重复，不丢指令）。',
    }),
    h(SwitchRow, {
      checked: dedupeSkillTool,
      onChange: (checked) => patch((target) => {
        target.dedupeSkillToolResults = checked
      }),
      title: 'skill 工具结果去重',
      meta: dedupeSkillTool ? '只回提示' : '宿主默认',
      desc: '模型调用 skill 工具时，若同一份正文已经在可见历史里，工具结果只回一行「已加载」提示，不再重复整份正文。与上一条分开控制；只改模型看到的正文，不动技能定义与工具 schema。',
      tooltip: '只拦 skill 工具这一条路径：正文已在历史里才替换，压缩掉后重新加载仍拿完整正文。',
    }),
    h(SwitchRow, {
      checked: dedupeRead,
      onChange: (checked) => patch((target) => {
        target.dedupeReadInstructions = checked
      }),
      title: '已读工作区指令去重',
      meta: dedupeRead ? '跳过已读' : '宿主默认',
      desc: '模型用 read 整份读过某个 AGENTS.md 后，宿主在后续文件触碰时仍会把同一份正文再注入一次。开启后，与已读内容一致的「Additional instructions from」不再注入；文件改动后的更新与删除通知仍保留。',
      tooltip: '判定依据是本会话里 read 从第 1 行开始读（未显式只读一段）且可见内容一致：被单行上限截断的长行按同一上限重渲染后比对，被大小上限截断时只比已读前段（read 输出自带续读提示）。根会话与已指派或继承档位的子代理各自记录本会话的 read（未套用档位的子代理不记录），记录不落盘，重启或恢复会话后需要重新读过才生效。',
    }),
    h(
      'div',
      { className: styles.askRow, 'data-ask-guard': askUser?.reason ?? 'unknown' },
      h(
        'div',
        { className: styles.askTitle },
        h(
          'label',
          { className: styles.askSwitch },
          h('input', {
            type: 'checkbox',
            role: 'switch',
            className: styles.switchInput,
            checked: askActive,
            'aria-checked': askActive,
            disabled: askBlocked,
            onChange: (event: { target: { checked: boolean } }) => patch((target) => {
              target.askUserTimeout = event.target.checked ? -1 : undefined
            }),
          }),
          // 标题里嵌实际工具名:一眼看出这一项改的是哪个工具,而不是笼统的「超时」。
          h(
            'span',
            { className: styles.askLabel },
            '调整 ',
            h('span', { className: styles.askTool }, 'ask_user_question'),
            ' 超时时间',
          ),
        ),
        h('span', { className: styles.askMeta }, askEffect),
      ),
      h('p', { className: styles.askDesc }, '开启后由本插件接管等待：卡片带调用 id，断线重连后仍是同一张卡、草稿不丢、提交失败可见，工具调用行也能重新打开面板。在下方秒数框里填等待时间，超时按下面的方式落地：「等待用户」返回 pending（不是跳过），问题留在界面上仍可回答，用户之后补的答案会作为一条消息进入会话；「采用推荐项」按题目推荐的选项直接结算，结果里写明这是自动采用的，问题随即从界面消失、之后不能再回答。留空则不设期限、不会超时。关闭则保持宿主原样。'),
      h(
        'div',
        { className: styles.askSecondsRow },
        h('span', { className: styles.askSecondsLabel }, '超时'),
        h('input', {
          type: 'number',
          className: styles.askSeconds,
          value: secondsValue,
          min: 1,
          max: 2147483,
          placeholder: askActive ? '留空则不超时' : '',
          disabled: askBlocked || !askActive,
          'aria-label': '提问等待秒数',
          onChange: (event: { target: { value: string } }) => {
            const raw = event.target.value.trim()
            const parsed = raw === '' ? NaN : Number(raw)
            patch((target) => {
              // 开关已开启(本插件接管等待):清空或非法值回到 -1「不设期限」,
              // 不能写 undefined——那会把开关一起关掉。
              target.askUserTimeout = Number.isInteger(parsed) && parsed >= 1 ? parsed : -1
            })
          },
        }),
        h('span', { className: styles.askSecondsUnit }, '秒'),
      ),
      askTimed
        ? h(
            'div',
            { className: styles.askSecondsRow, 'data-ask-mode': askMode },
            h('span', { className: styles.askSecondsLabel }, '超时后'),
            h(SegmentedControl, {
              id: 'scc-ask-timeout-mode',
              value: askMode,
              options: ASK_TIMEOUT_MODES,
              onChange: (next: string) => patch((target) => {
                target.askUserTimeoutMode = next === 'auto' ? 'auto' : 'pending'
              }),
              label: 'ask_user_question 超时后的处理',
              disabled: askBlocked,
            }),
          )
        : null,
      askUser === undefined || askUser.reason === 'ok'
        ? null
        : h('p', { className: askBlocked ? styles.askWarn : styles.askHint }, askBlocked
          ? `· 本项已停用：${askUser.message}`
          : `· ${askUser.message}`),
    ),
    h(SwitchRow, {
      checked: autoContinue,
      onChange: (checked) => patch((target) => {
        target.autoContinueOnMaxTokens = checked
      }),
      title: '输出截断后自动续轮',
      meta: autoContinue ? '自动续轮' : '宿主原样',
      desc: '模型回答因达到输出 token 上限被截断时，自动续一轮让模型接着输出，不必手动发「继续」。连续 3 次都因超长退出就停下；中间任何一次正常结束都会重置计数。',
      tooltip: '续轮以本插件自己的来源发送，不冒充人类输入。计数只在本进程内、按会话保存，重启或恢复会话后重新计；只作用于当前档位的根会话，子代理（含显式指派的子代理）不自动续轮。',
    }),
    h(SwitchRow, {
      checked: repairQuotes,
      onChange: (checked) => patch((target) => {
        target.repairToolArgumentQuotes = checked
      }),
      title: '工具参数引号错位修复',
      meta: repairQuotes ? '自动修复' : '宿主原样',
      desc: '模型生成工具调用参数时，偶尔会把闭合双引号提前落在最后一个字符之前（如 {"job_id": "pwsh-44a0aeb9c54447e"1}）。开启后，请求交给工具执行前自动把错位的引号挪到字符串末尾（{"job_id": "pwsh-44a0aeb9c54447e1"}）；修复结果不是合法 JSON 对象就保持宿主原样，仍按失败重试或报错。',
      tooltip: '只修闭合双引号提前落在内容字符前这一种错位，不改写已经合法的参数，也不转义字符串内的引号。在模型流（llm/stream）上改写工具调用参数后按正常工具调用执行。修复后的那条回答不带提供商原生 replay metadata，下次请求按普通历史重放；经 DeepSeek Messages 路由修复的请求拿不到 usage。',
    }),
    h(SwitchRow, {
      checked: inheritSubagents,
      onChange: (checked) => patch((target) => {
        target.inheritSubagents = checked
      }),
      title: '子代理继承当前档位',
      meta: inheritSubagents ? '跟随根会话' : '仅跟随附加规则',
      desc: '未被显式指派的子代理沿用根会话的工具和上下文设置，保留自身角色、权限限制和任务回传能力。根会话切换档位后，子代理从下一轮开始跟随；保存面板配置不会中断未切档子代理的前缀缓存。',
      tooltip: '显式指派（sessionContextProfiles.assign）始终优先，解除指派后立即重新评估继承。自动续轮、提问超时与新注入消息自动拦截不继承；工具参数引号错位修复随根档位继承。',
    }),
  )
}
