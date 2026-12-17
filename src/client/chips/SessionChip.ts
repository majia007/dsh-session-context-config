/**
 * 会话头部的紧凑 chip:注入计数 + 全量工具状态清单 + 切换确认块。
 * 工具状态在挂载与每次打开时各取一次,保证清单最新。
 */
import { createElement as h, Fragment, useEffect, useState, type ReactElement } from 'react'
import { Popover } from '../menu/popup.ts'
import { MenuRow, Seat } from '../menu/seat.ts'
import { request } from '../state/store.ts'
import { DEFER, ON, STATE_LABEL } from '../state/resolve.ts'
import type { SessionStatus } from '../contract/types.ts'
import { usePicker, type ChipProps } from './picker.ts'
import menuStyles from '../menu/menu.module.css'

const API_SESSION = '/session-context-config/api/session'

export function SessionChip(props: ChipProps): ReactElement | null {
  const picker = usePicker(props)
  const [response, setStatus] = useState<SessionStatus | null>(null)
  const [failedId, setFailedId] = useState<string | null>(null)
  const status = response?.sessionId === picker.sessionId ? response : null
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const anchor = picker.anchor

  useEffect(() => setConfirmId(null), [picker.sessionId, picker.open])

  // 工具状态也是「注入计数」的来源:挂载时就取一次,别等用户点开才知道
  // 有几个工具在注入;打开时再取一次,保证清单是最新的。
  useEffect(() => {
    if (!picker.sessionId) return
    setFailedId(null)
    let alive = true
    request<SessionStatus>(`${API_SESSION}?id=${encodeURIComponent(picker.sessionId)}`)
      .then((value) => {
        if (alive) setStatus(value)
      })
      .catch(() => {
        if (!alive) return
        setStatus(null)
        setFailedId(picker.sessionId)
      })
    return () => {
      alive = false
    }
  }, [picker.open, picker.sessionId])

  if (!picker.snapshot || !picker.sessionId) return null

  // 旧 Host 的快照不带 applied:缺字段时按「已套用」显示,与旧行为一致。
  const applied = status?.applied !== false
  // 档位名与勾选以 /api/session 的实时状态为准:整页共享的快照可能是本会话创建之前
  // 取的(新建/ fork 的会话在旧快照的 sessions、live 里都没有),那时回落 lastUsedId
  // 会把别的档位名挂到本会话上(实测 fork 后显示「Chat」,而实际生效的是「完整」)。
  const statusProfileId = typeof status?.profileId === 'string' ? status.profileId : null
  const subagent = status?.subagent === true
  const canSwitch = status !== null && !subagent
  const selectedId = statusProfileId ?? (subagent ? null : picker.currentId)
  const selected = picker.snapshot.profiles.find((item) => item.id === selectedId) ?? null

  const hint = subagent ? '子代理档位由显式指派或根会话控制' : status?.blank ? '尚未开始的会话可随时切换' : '切换会重建前缀缓存'
  const pending = failedId === picker.sessionId ? '读取失败，请重新打开' : '正在读取状态…'
  const label = subagent
    ? applied ? `${status?.inherited ? '继承' : '指派'} · ${selected?.name ?? statusProfileId ?? '根会话'}` : '未套用'
    : selected?.name ?? '不处理'

  return h(
    Fragment,
    null,
    h(Seat, {
      anchorRef: anchor,
      compact: true,
      open: picker.open,
      onClick: () => picker.setOpen(!picker.open),
      title: subagent ? hint : applied ? '本会话的工具档位' : '本会话未套用档位：工具按模式原样注入',
      label: status ? label : '档位',
      count: status ? status.tools.filter((tool) => tool.state === ON).length : null,
    }),
    picker.open
      ? h(
          Popover,
          { anchor, onClose: () => picker.setOpen(false), label: '本会话工具状态' },
          h(
            'div',
            { className: menuStyles.menuHead },
            h('span', null, '本会话工具状态'),
            h('span', { className: menuStyles.menuNote }, status ? hint : ''),
          ),
          status
            ? h(
                'div',
                { className: menuStyles.status },
                // 未套用档位时不列「开启/延迟/关闭」:那三组数字统计的是已应用的 plan,
                // 未应用的会话恒显示「全开启」,读起来像某个档位真的生效了。
                applied
                  ? h(
                      'div',
                      { className: menuStyles.statusRow },
                      h('span', null, `开启 ${status.tools.filter((tool) => tool.state === ON).length}`),
                      h('span', null, `延迟 ${status.tools.filter((tool) => tool.state === DEFER).length}`),
                      h('span', null, `关闭 ${status.tools.filter((tool) => tool.state === 'off').length}`),
                    )
                  : h(
                      'div',
                      { className: menuStyles.statusRow },
                      h('span', null, !subagent && status.blank ? '尚未开始 · 选中档位后从第一条消息起生效' : '未套用档位 · 工具按模式原样注入'),
                    ),
                // 全部工具都进清单,区域高度固定、里面自己滚——不靠截断。
                h(
                  'div',
                  { className: menuStyles.tools },
                  ...status.tools.map((tool) =>
                    h(
                      'div',
                      { className: menuStyles.statusRow, key: tool.name },
                      h('span', { className: menuStyles.sw, 'data-s': tool.state }),
                      h('span', { className: menuStyles.nm }, tool.name),
                      h(
                        'span',
                        { className: menuStyles.st },
                        applied
                          ? tool.state === DEFER && tool.loaded ? '延迟 · 已取定义' : STATE_LABEL[tool.state]
                          : '原样',
                      ),
                    ),
                  ),
                ),
              )
            : h('div', { className: `${menuStyles.status} ${menuStyles.mini}` }, pending),
          canSwitch ? h('div', { className: menuStyles.menuSep }) : null,
          ...(canSwitch ? picker.chips : []).map((chip) =>
            h(MenuRow, {
              key: chip.id,
              selected: chip.id === selectedId,
              name: chip.name,
              desc: chip.desc,
              count: chip.stats ? chip.stats.on + chip.stats.defer : null,
              onClick: () => setConfirmId(chip.id),
            }),
          ),
          canSwitch && confirmId
            ? h(
                'div',
                { className: menuStyles.status },
                h('div', { className: menuStyles.mini, style: { marginBottom: 8 } }, '确认切换？工具表整体替换，缓存从第一个变化的 schema 处重建。'),
                h(
                  'div',
                  { style: { display: 'flex', gap: 8, justifyContent: 'flex-end' } },
                  h('button', { className: menuStyles.btn, onClick: () => setConfirmId(null) }, '取消'),
                  h(
                    'button',
                    {
                      className: menuStyles.btn,
                      'data-kind': 'primary',
                      onClick: () => {
                        setConfirmId(null)
                        picker.choose(confirmId)
                      },
                    },
                    '确认',
                  ),
                ),
              )
            : null,
        )
      : null,
  )
}
