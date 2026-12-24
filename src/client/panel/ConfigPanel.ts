/**
 * 配置面板:档位草稿(增删改名/组/server/工具状态/摘要)、系统提示词与基线开关、
 * 保存与预览。草稿干净时跟随快照镜像,脏时冻结;写成功后按响应快照重建并置干净。
 */
import { createElement as h, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { SegmentedControl } from '@deepseek-ai/dsh-client-ui-primitives'
import { Glyph, Help } from '../menu/icons.ts'
import { Popover } from '../menu/popup.ts'
import { useError, useSnapshot } from '../state/hooks.ts'
import { loadSnapshot, request, setSnapshot, emit } from '../state/store.ts'
import { effective, formatTokens, NONE, ON, presetNames, statsFor } from '../state/resolve.ts'
import type { CatalogTool, Profile, Snapshot } from '../contract/types.ts'
import { GROUP_STATES, GROUP_STATE_HINT, CHANNEL_CARDS } from './options.ts'
import { ChannelCard, CardToggle, DefaultBehaviorCard, ObservedMessagesCard, SectionHeading, SnapshotCard, SystemMessageCard } from './cards.ts'
import { DEFAULT_BASELINE, draftOf, type PanelDraft } from './draft.ts'
import { readPref, writePref } from './prefs.ts'
import { stateTag, toolRow } from './group-cards.ts'
import { ProfileTabs } from './ProfileTabs.ts'
import { fatalDiagnostics } from '../state/diagnostics.ts'
import { PreviewDialog } from './PreviewDialog.ts'
import { useStuck } from './sticky.ts'
import styles from './panel.module.css'
import menuStyles from '../menu/menu.module.css'

const API_STATE = '/session-context-config/api/state'
const LABEL = '上下文档位'

type Patch = (mutate: (target: Profile) => void) => void

/** 取快照诊断里的第一条可读消息;工具目录为空时给面板一个自报告入口,而不是静默少一块。 */
function firstDiagnostic(diagnostics: unknown[]): string | null {
  for (const item of diagnostics) {
    if (!item || typeof item !== 'object') continue
    const { source, message } = item as { source?: unknown; message?: unknown }
    if (typeof message !== 'string' || !message) continue
    return typeof source === 'string' && source ? `${source}: ${message}` : message
  }
  return null
}

/** 新建档位可用的下一个 custom id。 */
function nextProfileId(profiles: Profile[]): string {
  let index = profiles.length + 1
  let id = `custom-${index}`
  while (profiles.some((profile) => profile.id === id)) {
    index += 1
    id = `custom-${index}`
  }
  return id
}

/** 复制预设时避免同名:先「 副本」,再「 副本 2」。 */
function uniqueProfileName(profiles: Profile[], base: string): string {
  if (!profiles.some((profile) => profile.name === base)) return base
  let candidate = `${base} 副本`
  let copy = 2
  while (profiles.some((profile) => profile.name === candidate)) {
    candidate = `${base} 副本 ${copy}`
    copy += 1
  }
  return candidate
}

/** 直接点「新建档位」:全启用模板(组/工具/上下文/段/通道都按默认注入)。 */
function allOnProfile(id: string, name: string): Profile {
  return {
    id,
    name,
    description: '',
    prompt: {
      prefix: { enabled: true, override: false, text: '' },
      suffix: { enabled: true, override: false, text: '' },
    },
    contexts: {},
    sections: {},
    baseline: { ...DEFAULT_BASELINE, customText: '' },
    channels: {},
    injectDuplicateSkills: true,
    injectedFirst: false,
    dedupeSkillToolResults: false,
    dedupeReadInstructions: false,
    autoContinueOnMaxTokens: false,
    repairToolArgumentQuotes: false,
    inheritSubagents: false,
    autoBlockNewChannels: false,
    windowsPathNote: true,
    groups: {},
    servers: {},
    tools: {},
    summaries: {},
  }
}

/** 从插件内置预设复制:换 custom id 与不撞名称,其余字段原样深拷贝。 */
function copyOfPreset(preset: Profile, profiles: Profile[]): Profile {
  const copy = JSON.parse(JSON.stringify(preset)) as Profile
  copy.id = nextProfileId(profiles)
  copy.name = uniqueProfileName(profiles, preset.name)
  if (!copy.baseline) copy.baseline = { ...DEFAULT_BASELINE, customText: '' }
  return copy
}

/** 加载骨架的卡内行宽(百分比):三张卡对应档位卡 / 消息卡 / 工具卡的版面节奏。 */
const LOADING_SKELETON = [
  [42, 92, 68, 54],
  [36, 88, 74, 58, 44],
  [30, 84, 62],
] as const

/** 页头:页面骨架的一部分,快照没到时也要先出现——加载与错误只占正文区。 */
function PanelHead(props: { closePanel?: () => void }): ReactElement {
  return h(
    'header',
    { className: styles.head },
    h('div', { className: styles.headIcon }, h(Glyph, { size: 18 })),
    h(
      'div',
      { className: styles.headText },
      h('h1', { className: styles.title }, LABEL),
      h('p', { className: styles.sub }, '在这里配置档位；新会话与已开始的会话都可以选它。状态从左到右，优先级从高到低。'),
    ),
    props.closePanel
      ? h('button', { className: styles.iconBtn, onClick: props.closePanel, title: '关闭' }, '✕')
      : null,
  )
}

/** 正文加载态:页头已先出,这里只占滚动区。状态行说明在等什么,骨架卡让版面不跳空。 */
function PanelLoading(): ReactElement {
  return h(
    'div',
    { className: styles.scroll },
    h(
      'div',
      { className: styles.loading, role: 'status', 'aria-live': 'polite' },
      h('span', { className: styles.loadingDot, 'aria-hidden': 'true' }),
      h(
        'div',
        { className: styles.loadingText },
        h('span', { className: styles.loadingTitle }, '正在读取档位与工具目录…'),
        h('span', { className: styles.loadingHint }, '装配系统提示词、运行时上下文与工具表'),
      ),
    ),
    h(
      'div',
      { className: styles.skeleton, 'aria-hidden': 'true' },
      ...LOADING_SKELETON.map((rows, card) => h(
        'div',
        { className: styles.skelCard, key: card },
        h('span', { className: styles.skelHead }),
        ...rows.map((width, row) => h('span', { className: styles.skelLine, key: row, style: { width: `${width}%` } })),
      )),
    ),
  )
}

/**
 * 工具组卡片:卡头(折叠箭头 + 组名 + 计数 + 组状态)可点整块折叠,与消息卡同一套折叠手感。
 *
 * 组状态分段与问号提示必须与卡头热区隔开(stopPropagation):它们是交互控件,
 * 点「延迟」不该顺带把这一组收起来。折叠态按组 id 记在显示偏好里,与卡片折叠同源。
 */
function ToolGroupCard({ groupId, title, count, serverCount, state, onState, customized, onClear, children }: {
  groupId: string
  title: string
  count: number
  serverCount: number
  state: string
  onState(next: string): void
  customized: boolean
  onClear(): void
  children?: ReactNode
}): ReactElement {
  const pref = `group:${groupId}`
  const [open, setOpen] = useState(() => readPref(pref, true))
  const bodyId = useId()
  const toggle = (): void => {
    setOpen(!open)
    writePref(pref, !open)
  }
  return h(
    'div',
    { className: `${styles.card} ${styles.groupCard}`, 'data-open': open ? '1' : '0' },
    h(
      'div',
      { className: styles.groupHead, onClick: toggle },
      h(CardToggle, { title: `${title} 组`, open, controls: bodyId, onToggle: toggle }),
      h('span', { className: styles.groupName }, title),
      h('span', { className: styles.count }, `${count} 个`),
      serverCount > 0 ? h('span', { className: styles.mini }, `${serverCount} 个 server`) : null,
      h(
        'span',
        {
          className: `${styles.push} ${styles.groupHeadActions}`,
          onClick: (event: { stopPropagation(): void }) => event.stopPropagation(),
        },
        // 组层「开启」与「默认」字面太近:问号标记说明这里有悬停提示。
        h('span', { className: styles.hintIcon, title: GROUP_STATE_HINT }, h(Help, { size: 13 })),
        h(SegmentedControl, {
          id: `scc-group-${groupId}`,
          value: state,
          options: GROUP_STATES,
          onChange: onState,
          label: `${title}组状态`,
        }),
      ),
    ),
    h(
      'div',
      { className: styles.groupBody, id: bodyId, hidden: !open },
      children,
      groupId === 'mcp' || !customized
        ? null
        : h(
            'button',
            { className: styles.clear, type: 'button', onClick: onClear },
            '清除本组工具级设置',
          ),
    ),
  )
}

export function ConfigPanel(props: { closePanel?: () => void }): ReactElement {
  const snapshot = useSnapshot()
  const error = useError()
  const [draft, setDraft] = useState<PanelDraft | null>(null)
  // 「干净锚点」:草稿最近一次从快照派生(或保存成功)时的序列化镜像。
  // 草稿与锚点一致 = 干净,快照更新时跟随重建;不一致 = 用户改过,冻结等保存。
  // 「重新读取」不走这条冻结路径:它是显式丢弃入口,见 reload。
  const [anchor, setAnchor] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [previewMode, setPreviewMode] = useState<string | null>(null)
  const [presetMenuOpen, setPresetMenuOpen] = useState(false)
  const presetAnchor = useRef<HTMLButtonElement | null>(null)
  const presetCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // 悬停下拉读的是宿主快照里的当前插件内置预设,不是 state.profiles 里的已安装档位。
  const defaultPresets = snapshot?.defaults ?? []
  // 吸顶检测读实时矩形:回调 ref 把元素放进 state,面板从错误/加载态切成正文时元素
  // 换了一棵子树,effect 会因此重新挂上。
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null)
  const [barEl, setBarEl] = useState<HTMLElement | null>(null)
  const stuck = useStuck(scrollEl, barEl)

  useEffect(() => () => {
    if (presetCloseTimer.current) clearTimeout(presetCloseTimer.current)
  }, [])

  useEffect(() => {
    if (!snapshot) return
    // 脏草稿冻结:外部更新(如会话 chip 切档位)不得覆盖用户未保存的编辑。
    if (draft && anchor !== null && JSON.stringify(draft) !== anchor) return
    const next = draftOf(snapshot)
    const serialized = JSON.stringify(next)
    // 内容与锚点一致时跳过,避免每个快照帧都重建草稿对象(setState 新对象会再触发本 effect)。
    if (serialized === anchor) return
    setAnchor(serialized)
    setDraft(next)
    setSelectedId((current) => {
      const ids = next.profiles.map((item) => item.id)
      return current && ids.includes(current) ? current : (ids[0] ?? null)
    })
  }, [snapshot, draft, anchor])

  // 打开面板先重读一次:工具目录、段、上下文与注入消息都由宿主动态生成,而 store 里的
  // 快照可能是很久以前挂载留下的(不轮询、chip 也不刷新)——不重读就会出现「工具表里
  // 明明有、面板里没有」。槽位是 keyed 的,每次打开都是一次新挂载,所以挂在 mount 上即可;
  // 在途请求由 store 单飞复用,首次打开不会打两份;刷新失败保留旧快照,只在脚注提示。
  useEffect(() => {
    loadSnapshot().catch((cause: unknown) => {
      setStatus(`重新读取失败：${(cause as Error).message || String(cause)}`)
    })
  }, [])

  const profile = useMemo(
    () => draft?.profiles?.find((item) => item.id === selectedId) ?? null,
    [draft, selectedId],
  )

  const groups = snapshot?.groups ?? []
  const tools: CatalogTool[] = snapshot?.tools ?? []
  const toolsByGroup = useMemo(() => {
    const map = new Map<string, CatalogTool[]>()
    for (const tool of tools) {
      if (!map.has(tool.group)) map.set(tool.group, [])
      map.get(tool.group)!.push(tool)
    }
    return map
  }, [tools])

  // 「未保存改动」只看草稿与锚点的差异:外部快照更新对干净草稿不是改动(跟随重建后仍干净)。
  // 拿草稿对比最新快照会把 chip 切档位误报成用户改动,诱导保存把旧 lastUsedId 回滚。
  const dirty = useMemo(() => {
    if (!snapshot || !draft || anchor === null) return false
    return JSON.stringify(draft) !== anchor
  }, [snapshot, draft, anchor])

  const patchBaseline = useCallback((key: string, value: boolean | string) => {
    setDraft((current) => {
      if (!current) return current
      const next = JSON.parse(JSON.stringify(current)) as PanelDraft
      const target = next.profiles.find((item) => item.id === selectedId)
      if (!target) return current
      const baseline = target.baseline ?? { ...DEFAULT_BASELINE, customText: '' }
      target.baseline = { ...baseline, [key]: value }
      return next
    })
    setStatus(null)
  }, [selectedId])

  const patch: Patch = useCallback(
    (mutate) => {
      setDraft((current) => {
        if (!current) return current
        const next = JSON.parse(JSON.stringify(current)) as PanelDraft
        const target = next.profiles.find((item) => item.id === selectedId)
        if (!target) return current
        mutate(target)
        return next
      })
      setStatus(null)
    },
    [selectedId],
  )

  const setGroupState = useCallback(
    (groupId: string, state: string) => {
      patch((target) => {
        if (state === ON) delete target.groups[groupId]
        else target.groups[groupId] = state
      })
    },
    [patch],
  )

  const setServerState = useCallback(
    (serverId: string, state: string) => {
      patch((target) => {
        if (state === ON) delete target.servers[serverId]
        else target.servers[serverId] = state
      })
    },
    [patch],
  )

  const setToolState = useCallback(
    (toolName: string, state: string) => {
      patch((target) => {
        if (state === ON) delete target.tools[toolName]
        else target.tools[toolName] = state
      })
    },
    [patch],
  )

  const clearGroupTools = useCallback(
    (groupId: string) => {
      patch((target) => {
        for (const tool of toolsByGroup.get(groupId) ?? []) delete target.tools[tool.name]
      })
    },
    [patch, toolsByGroup],
  )

  const cancelPresetClose = useCallback(() => {
    if (!presetCloseTimer.current) return
    clearTimeout(presetCloseTimer.current)
    presetCloseTimer.current = null
  }, [])

  const closePresetMenu = useCallback(() => {
    cancelPresetClose()
    setPresetMenuOpen(false)
  }, [cancelPresetClose])

  // 吸顶后「+ 新建档位 / 删除当前」整组收起:预设下拉要一起关掉,不能挂在不可见的锚点上。
  useEffect(() => {
    if (stuck) setPresetMenuOpen(false)
  }, [stuck])

  const openPresetMenu = useCallback(() => {
    if (defaultPresets.length === 0) return
    cancelPresetClose()
    setPresetMenuOpen(true)
  }, [defaultPresets.length, cancelPresetClose])

  // 指针从触发器移到 portal 菜单要跨过 4px 间隙:延后关闭,菜单的 mouseenter 会取消。
  const schedulePresetClose = useCallback(() => {
    cancelPresetClose()
    presetCloseTimer.current = setTimeout(() => {
      presetCloseTimer.current = null
      setPresetMenuOpen(false)
    }, 140)
  }, [cancelPresetClose])

  const addProfile = useCallback(() => {
    if (!draft) return
    const id = nextProfileId(draft.profiles)
    const next = allOnProfile(id, `档位 ${id.slice('custom-'.length)}`)
    setDraft({ ...draft, profiles: [...draft.profiles, next] })
    setSelectedId(id)
    setStatus(null)
    closePresetMenu()
  }, [draft, closePresetMenu])

  const addProfileFromPreset = useCallback((preset: Profile) => {
    if (!draft) return
    const next = copyOfPreset(preset, draft.profiles)
    setDraft({ ...draft, profiles: [...draft.profiles, next] })
    setSelectedId(next.id)
    setStatus(null)
    closePresetMenu()
  }, [draft, closePresetMenu])

  const removeProfile = useCallback(() => {
    if (!draft || draft.profiles.length <= 1) return
    const rest = draft.profiles.filter((item) => item.id !== selectedId)
    setDraft({ ...draft, profiles: rest })
    setSelectedId(rest[0].id)
    setStatus(null)
  }, [draft, selectedId])

  // 左右移动档位:状态里的 `profiles` 数组顺序就是页签顺序,所以在草稿里交换相邻两项即可。
  // 选中项按 id 跟随被移动的档位,不因下标变化跳到别的档位;越界即不动。
  const moveProfile = useCallback((delta: -1 | 1) => {
    setDraft((current) => {
      if (!current) return current
      const index = current.profiles.findIndex((item) => item.id === selectedId)
      const target = index + delta
      if (index < 0 || target < 0 || target >= current.profiles.length) return current
      const profiles = [...current.profiles]
      const [moved] = profiles.splice(index, 1)
      profiles.splice(target, 0, moved)
      return { ...current, profiles }
    })
    setStatus(null)
  }, [selectedId])

  const save = useCallback(async () => {
    if (!draft) return
    setBusy(true)
    try {
      const result = await request<{ snapshot: Snapshot }>(API_STATE, { method: 'POST', body: JSON.stringify(draft) })
      const saved = draftOf(result.snapshot)
      setSnapshot(result.snapshot)
      setAnchor(JSON.stringify(saved))
      setDraft(saved)
      setStatus('已保存')
      emit()
    } catch (cause) {
      setStatus((cause as Error).message || String(cause))
    } finally {
      setBusy(false)
    }
  }, [draft])

  // 「重新读取」= 放弃草稿:所有未保存修改一律丢弃,按最新快照重建。外部快照更新(如
  // chip 切档位)不经过这里,仍由上面的 effect 冻结脏草稿。
  const reload = useCallback(async () => {
    setBusy(true)
    try {
      const fresh = await loadSnapshot()
      const next = draftOf(fresh)
      setAnchor(JSON.stringify(next))
      setDraft(next)
      setSelectedId((current) => {
        const ids = next.profiles.map((item) => item.id)
        return current && ids.includes(current) ? current : (ids[0] ?? null)
      })
      setStatus(null)
    } catch {
      // 读取失败时 store 的错误会让面板切到错误卡;草稿留在组件里,不让读失败顺带清掉。
    } finally {
      setBusy(false)
    }
  }, [])

  // 页头不随数据状态消失:错误与加载只换正文,重试入口留在内容卡里。
  if (error) {
    return h(
      'div',
      { className: styles.root },
      h(PanelHead, { closePanel: props?.closePanel }),
      h(
        'div',
        { className: styles.scroll },
        h('div', { className: styles.card }, h('p', { className: styles.error }, error), h('button', { className: styles.btn, onClick: reload, style: { marginTop: 10 } }, '重试')),
      ),
    )
  }
  if (!snapshot || !draft || !profile) {
    return h('div', { className: styles.root }, h(PanelHead, { closePanel: props?.closePanel }), h(PanelLoading))
  }

  const profileIndex = draft.profiles.findIndex((item) => item.id === profile.id)
  const modeNames = presetNames(snapshot, previewMode ?? snapshot.defaultPreset) ?? presetNames(snapshot, snapshot.defaultPreset)
  const s = statsFor(profile, tools, modeNames)
  const catalogDiagnostic = tools.length === 0 ? firstDiagnostic(snapshot.diagnostics) : null
  // 注册失败不能只藏在诊断数组里:工具目录非空时也要在页顶挂出来。
  const fatalNotes = fatalDiagnostics(snapshot.diagnostics)
  const unboundSections = snapshot.unboundSections ?? []
  // 拦截没装上时「没有未登记项」不可信:必须单独提示,否则面板的安静会被读成「没有漏项」。
  const sectionCaptureBroken = snapshot.sectionSources !== undefined && snapshot.sectionSources.patched === false
  // 工具状态拦截降级(如装了 tool-exec-host)时 Host 会下发原因与拦不住的工具名;面板顶部说明。
  const toolState = snapshot.toolState
  const toolStateDegraded = toolState?.degraded === true || (toolState?.blocked?.length ?? 0) > 0

  const perMode = snapshot.presets.map((preset) => ({
    id: preset.id,
    name: preset.name,
    ...statsFor(profile, tools, new Set(preset.tools.map((tool) => tool.name))),
  }))

  const groupRows = groups.map((group) => {
    const list = toolsByGroup.get(group.id) ?? []
    const configuredServers = group.id === 'mcp' ? Object.keys(profile.servers ?? {}) : []
    const servers = [
      ...new Set([...list.map((tool) => tool.server).filter((server): server is string => Boolean(server)), ...configuredServers]),
    ]
    // 跨 server 的共享资源工具(list_mcp_resources / read_mcp_resource 等)没有 server,
    // 不单独成块就会被下面的按 server 渲染整块漏掉。
    const sharedTools = list.filter((tool) => !tool.server)
    if (list.length === 0 && servers.length === 0) return null
    const groupState = profile.groups?.[group.id] ?? ON
    const customized = list.some((tool) => (profile.tools?.[tool.name] ?? ON) !== ON)
    return h(
      ToolGroupCard,
      {
        key: group.id,
        groupId: group.id,
        title: group.title,
        count: list.length,
        serverCount: group.id === 'mcp' ? servers.length : 0,
        state: groupState,
        onState: (next: string) => setGroupState(group.id, next),
        customized,
        onClear: () => clearGroupTools(group.id),
      },
      group.id === 'mcp'
        ? [
            // 先列组级资源访问区,再列各 server 块:位置固定,不随 server 增减漂移。
            ...(sharedTools.length > 0
              ? [
                  h(
                    'div',
                    { className: styles.serverRow, key: '__shared' },
                    h('span', { className: styles.srv, title: '跨 server 的 MCP 资源访问工具' }, '资源访问'),
                    h('span', { className: styles.count }, `${sharedTools.length} 个`),
                  ),
                  ...sharedTools.map((tool) => toolRow(tool, profile, setToolState)),
                ]
              : []),
            ...servers.map((serverId) => {
              const serverTools = list.filter((tool) => tool.server === serverId)
              const serverState = profile.servers?.[serverId] ?? ON
              const serverEffective = effective(profile, { name: '', group: group.id, server: serverId })
              return h(
                'div',
                { key: serverId },
                h(
                  'div',
                  { className: styles.serverRow },
                  h('span', { className: styles.srv, title: serverId }, serverId),
                  stateTag(serverEffective, serverState),
                  h('span', { className: styles.count }, serverTools.length > 0 ? `${serverTools.length} 个` : '未上线'),
                  h('span', { className: styles.push }),
                  h(SegmentedControl, {
                    id: `scc-server-${serverId}`,
                    value: serverState,
                    options: GROUP_STATES,
                    onChange: (next) => setServerState(serverId, next),
                    label: `${serverId} 状态`,
                  }),
                ),
                ...serverTools.map((tool) => toolRow(tool, profile, setToolState)),
              )
            }),
          ]
        : list.map((tool) => toolRow(tool, profile, setToolState)),
    )
  })

  return h(
    'div',
    { className: styles.root },
    h(PanelHead, { closePanel: props?.closePanel }),
    h(
      'div',
      { className: styles.scroll, ref: setScrollEl },
      fatalNotes.length > 0
        ? h(
            'section',
            { className: styles.card, 'data-kind': 'diagnostics' },
            h('h2', { className: styles.cardTitle }, '装载自检'),
            h('p', { className: styles.hint }, '宿主拒绝了下面这些注册，相关工具或档位行为不会生效；修复后点「重新读取」。'),
            h(
              'ul',
              { className: styles.diagList },
              ...fatalNotes.map((note, index) => h('li', { key: index, className: styles.error }, note)),
            ),
          )
        : null,
      unboundSections.length > 0
        ? h(
            'section',
            { className: styles.card, 'data-kind': 'unbound-sections' },
            h('h2', { className: styles.cardTitle }, '未登记的配套段'),
            h('p', { className: styles.hint }, '下面这些 system 段由「也注册了工具」的插件提供，但没有登记进配套段成员表。若它们只描述工具用法，工具关闭后正文仍会注入；确认后把段名登记进成员表（COMPANION_SECTION_MEMBERS），模式驱动的段则加进豁免表。'),
            h(
              'ul',
              { className: styles.diagList },
              ...unboundSections.map((item, index) => h('li', { key: index, className: styles.error }, `${item.section} ← ${item.pkg}`)),
            ),
          )
        : null,
      sectionCaptureBroken
        ? h(
            'section',
            { className: styles.card, 'data-kind': 'section-capture' },
            h('h2', { className: styles.cardTitle }, '配套段检测未生效'),
            h('p', { className: styles.hint }, '没能拦截 systemPrompt.section 的注册，当前发现不了未登记的配套段——上面没有告警不代表没有漏项。重新载入插件后点「重新读取」。'),
          )
        : null,
      toolStateDegraded
        ? h(
            'section',
            { className: styles.card, 'data-kind': 'tool-state-degraded' },
            h('h2', { className: styles.cardTitle }, toolState?.degraded === true ? '工具状态拦截已降级' : '部分工具无法修改'),
            h('p', { className: styles.hint }, toolState?.reason ?? toolState?.blockedReason ?? '当前组合下部分工具无法延迟或关闭，相关行已设为只读。'),
            (toolState?.blocked?.length ?? 0) > 0
              ? h(
                  'ul',
                  { className: styles.diagList },
                  ...(toolState?.blocked ?? []).map((name) => h('li', { key: name }, name)),
                )
              : null,
          )
        : null,
      h(
        'div',
        {
          className: styles.profileBar,
          'data-stuck': stuck ? '1' : undefined,
          ref: setBarEl,
        },
        h(
          'div',
          { className: styles.chipRow },
          h(ProfileTabs, { profiles: draft.profiles, value: profile.id, onSelect: setSelectedId }),
          h(
            'div',
            {
              className: styles.newProfile,
              onMouseEnter: openPresetMenu,
              onMouseLeave: schedulePresetClose,
            },
            h(
              'button',
              {
                ref: presetAnchor,
                className: styles.link,
                type: 'button',
                onClick: addProfile,
                'aria-haspopup': defaultPresets.length > 0 ? 'menu' : undefined,
                'aria-expanded': presetMenuOpen,
                title: defaultPresets.length > 0 ? '点击新建全启用档位；悬停选择插件内置预设' : '新建全启用档位',
              },
              '+ 新建档位',
              defaultPresets.length > 0 ? h('span', { className: styles.caret, 'aria-hidden': 'true' }, '▾') : null,
            ),
            presetMenuOpen && defaultPresets.length > 0
              ? h(
                  Popover,
                  {
                    anchor: presetAnchor,
                    onClose: closePresetMenu,
                    onMouseEnter: cancelPresetClose,
                    onMouseLeave: schedulePresetClose,
                    label: '从插件内置预设新建档位',
                  },
                  h(
                    'div',
                    { className: menuStyles.menuHead },
                    '从插件内置预设新建',
                    h('span', { className: menuStyles.menuNote }, '复制为新档位'),
                  ),
                  ...defaultPresets.map((preset) => h(
                    'button',
                    {
                      key: preset.id,
                      className: menuStyles.row,
                      type: 'button',
                      role: 'menuitem',
                      title: preset.description || preset.name,
                      onClick: () => addProfileFromPreset(preset),
                    },
                    h(
                      'span',
                      { className: menuStyles.rowMain },
                      h('span', { className: menuStyles.rowName }, preset.name),
                      h('span', { className: menuStyles.rowDesc }, preset.description || '（无描述）'),
                    ),
                    h('span', { className: menuStyles.rowCount }, '内置'),
                  )),
                )
              : null,
          ),
          h(
            'button',
            {
              className: styles.link,
              type: 'button',
              'data-move': 'prev',
              onClick: () => moveProfile(-1),
              disabled: profileIndex <= 0,
              title: '把当前档位往前移一位（顺序随「保存」落盘）',
            },
            '左移',
          ),
          h(
            'button',
            {
              className: styles.link,
              type: 'button',
              'data-move': 'next',
              onClick: () => moveProfile(1),
              disabled: profileIndex >= draft.profiles.length - 1,
              title: '把当前档位往后移一位（顺序随「保存」落盘）',
            },
            '右移',
          ),
          h('button', { className: styles.link, type: 'button', onClick: removeProfile, disabled: draft.profiles.length <= 1 }, '删除当前'),
        ),
      ),
      h(
        'section',
        { className: styles.card },
        h(
          'div',
          { className: styles.field },
          h(
            'label',
            { className: styles.fieldRow },
            h('span', { className: styles.fieldLabel }, '名称'),
            h('input', {
              className: styles.input,
              value: profile.name,
              maxLength: 60,
              'aria-label': '档位名称',
              onChange: (event: { target: { value: string } }) => {
                const value = event.target.value
                patch((target) => {
                  target.name = value
                })
              },
            }),
          ),
          h(
            'label',
            { className: styles.fieldRow },
            h('span', { className: styles.fieldLabel }, '描述'),
            h('input', {
              className: styles.input,
              value: profile.description,
              maxLength: 200,
              placeholder: '一句话说明这套档位用来做什么',
              'aria-label': '档位说明',
              onChange: (event: { target: { value: string } }) => {
                const value = event.target.value
                patch((target) => {
                  target.description = value
                })
              },
            }),
          ),
        ),
        h('div', { className: styles.sep }),
        h(
          'div',
          { className: styles.chipRow },
          h('span', { className: styles.mini }, `开启 ${s.on} · 延迟 ${s.defer} · 关闭 ${s.off}`),
          h('span', { className: styles.mini }, `约 ${formatTokens(s.onTokens)} token`),
          h('button', { className: styles.link, type: 'button', onClick: () => setPreviewOpen(true) }, '预览各模式结果'),
        ),
        h(
          'div',
          { className: styles.chipRow, style: { marginTop: 6 } },
          ...perMode.map((item) => h('span', { className: styles.mini, key: item.id }, `${item.name} ${item.on}${item.defer ? `+${item.defer}迟` : ''}`)),
        ),
      ),

      h(DefaultBehaviorCard, { profile, patch, askUser: snapshot.askUser }),

      h(SystemMessageCard, {
        profile,
        patch,
        patchBaseline,
        sections: snapshot.sections ?? [],
        tools: snapshot.tools ?? [],
        mcpServers: snapshot.mcpServers ?? [],
        // 本档位下「系统提示词被预设独占」的会话:段开关在那里没有对象,只有人设覆盖能接管。
        // 只看使用当前档位的会话——别的档位是否接管与这张草稿无关。
        exclusive: (snapshot.live ?? []).flatMap((item) => item.profileId === profile.id && item.exclusive
          ? [{ section: item.exclusive.section, takeover: item.exclusive.takeover }]
          : []),
      }),

      h(SnapshotCard, { profile, patch, contexts: snapshot.contexts ?? [] }),

      ...CHANNEL_CARDS.map((option) => h(ChannelCard, {
        key: option.key,
        profile,
        patch,
        option,
        preview: snapshot.channelsByProfile?.[profile.id]?.[option.key],
      })),

      h(ObservedMessagesCard, {
        observed: snapshot.observedChannelsByProfile?.[profile.id] ?? [],
        liveCount: snapshot.live?.filter((item) => item.profileId === profile.id).length ?? 0,
        profile,
        patch,
      }),

      h(SectionHeading, {
        title: '工具目录',
        desc: '按组 / server / 单个工具控制开启、延迟与关闭；工具引导段（tool:*）跟随这里的工具/组状态自动隐藏或恢复，不单独配置。',
      }),

      tools.length === 0
        ? h(
            'section',
            { className: styles.card },
            h('h2', { className: styles.cardTitle }, '工具目录'),
            h('p', { className: styles.error }, catalogDiagnostic ?? '没有读到任何工具。'),
            h(
              'p',
              { className: styles.hint },
              catalogDiagnostic
                ? '上面的诊断来自宿主工具目录枚举；修复后点「重新读取」。'
                : '宿主没有返回工具表；确认已配置 agent preset 后点「重新读取」。',
            ),
            h('button', { className: `${styles.btn} ${styles.cardAction}`, type: 'button', onClick: reload }, '重新读取'),
          )
        : null,

      ...groupRows,

      snapshot.live?.some((item) => !item.blank)
        ? h(
            'p',
            { className: styles.mini },
            '已开始的会话不会自动套用这里的改动；它们只在会话头部确认切换时重算。',
          )
        : null,
    ),
    h(
      'footer',
      { className: styles.foot },
      h('div', { className: styles.footNote }, status ?? (dirty ? '有未保存的改动' : '已保存')),
      h('button', { className: styles.btn, type: 'button', onClick: reload, disabled: busy }, '重新读取'),
      h('button', { className: styles.btn, 'data-kind': 'primary', type: 'button', onClick: save, disabled: busy || !dirty }, busy ? '保存中…' : '保存'),
    ),
    previewOpen ? h(PreviewDialog, { profile, snapshot, onClose: () => setPreviewOpen(false) }) : null,
  )
}
