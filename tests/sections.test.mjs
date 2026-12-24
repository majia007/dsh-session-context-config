/**
 * 系统段相关的纯逻辑回归：
 * - 状态结构迁移（v2/v3 → v6、prompt 槽位、sections 剪除配套/人设键、windowsPathNote）；
 * - 交付物链接格式段替换与 Windows 路径说明（withFormatOnlyFileReferences）；
 * - 预设独占系统提示词判定与解析（personaIntervention / exclusiveFromAssembly）。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { FORMAT_ONLY_FILE_REFERENCES, WINDOWS_PATH_NOTE, withFormatOnlyFileReferences } from '../src/host/file-references.ts'
import { exclusiveFromAssembly, personaIntervention } from '../src/host/profiles.ts'
import { normalizeState } from '../src/host/state.ts'

const emptySlot = () => ({ enabled: true, override: false, text: '' })

test('v2 状态迁移:mode 映射 override,sections 默认空,inCompletePrompt 丢弃', () => {
  const migrated = normalizeState({
    version: 2,
    profiles: [
      { id: 'a', prompt: { mode: 'inherit', text: 'x' } },
      { id: 'b', prompt: { mode: 'replace', text: 'y' } },
      { id: 'c', prompt: { mode: 'complete', text: 'z' } },
    ],
    baseline: { contract: true, cardReceipt: true, untrustedFiles: true, inCompletePrompt: false },
  })
  assert.deepEqual(migrated.profiles.map((profile) => profile.prompt), [
    { prefix: { enabled: true, override: false, text: 'x' }, suffix: emptySlot() },
    { prefix: { enabled: true, override: true, text: 'y' }, suffix: emptySlot() },
    { prefix: { enabled: true, override: true, text: 'z' }, suffix: emptySlot() },
  ])
  assert.deepEqual(migrated.profiles.map((profile) => profile.sections), [{}, {}, {}])
  assert.equal(migrated.version, 6)
  assert.deepEqual(migrated.assignments, {})
  assert.equal(Object.hasOwn(migrated.baseline, 'inCompletePrompt'), false)
})

test('v3 状态只保留普通段的 sections=false；配套段与人设槽位剪除', () => {
  const current = normalizeState({
    version: 3,
    profiles: [{
      id: 'a',
      sections: {
        'tool:read': false,
        'tool:write': true,
        'mcp:zcode-media': false,
        'deployment:persona-suffix': false,
        'harness:source': false,
        'harness:identity': 'off',
      },
    }],
  })
  assert.deepEqual(current.profiles[0].sections, { 'harness:source': false })
})

test('v3 → v6: 只做结构迁移，用户档位值与人设槽位原样保留', () => {
  const state = normalizeState({
    version: 3,
    lastUsedId: 'custom-1',
    profiles: [
      { id: 'full', name: '我的完整', groups: { platform: 'off' }, prompt: { enabled: false, override: true, text: '我的前缀' } },
      { id: 'c', prompt: { prefix: { enabled: true, override: true, text: 'p' }, suffix: { enabled: false, override: false, text: 's' } } },
      { id: 'custom-1', name: 'Chat' },
    ],
    sessions: { s1: 'custom-1' },
    baseline: { contract: false },
  })
  assert.equal(state.version, 6)
  assert.deepEqual(state.assignments, {})
  assert.deepEqual(state.profiles.map((profile) => profile.id), ['full', 'c', 'custom-1'])
  assert.equal(state.profiles[0].name, '我的完整')
  assert.deepEqual(state.profiles[0].groups, { platform: 'off' })
  assert.deepEqual(state.profiles[0].prompt, {
    prefix: { enabled: false, override: true, text: '我的前缀' },
    suffix: emptySlot(),
  })
  assert.deepEqual(state.profiles[1].prompt, {
    prefix: { enabled: true, override: true, text: 'p' },
    suffix: { enabled: false, override: false, text: 's' },
  })
  assert.equal(state.sessions.s1, 'custom-1')
})

test('windowsPathNote 归一化：缺省开启，显式关闭保留', () => {
  assert.equal(normalizeState({ version: 4, profiles: [{ id: 'a' }] }).profiles[0].windowsPathNote, true)
  assert.equal(normalizeState({ version: 4, profiles: [{ id: 'a', windowsPathNote: false }] }).profiles[0].windowsPathNote, false)
  assert.equal(normalizeState({ version: 4, profiles: [{ id: 'a', windowsPathNote: true }] }).profiles[0].windowsPathNote, true)
})

test('withFormatOnlyFileReferences: present 关时替换格式段、仅 win32 追加路径说明、基线不符不动、幂等', () => {
  const hostText = 'Prefer showing the primary results within your final response alongside a brief explanation. Do not call present just to list edited source files.'
  const assembly = (text) => ({ sections: [{ name: 'ui:deliverable-file-references', text }] })

  // present 开 + win32 + 子开关开：在原文末尾追加路径说明。
  assert.equal(
    withFormatOnlyFileReferences(assembly(hostText), false, { windowsPathNote: true, platform: 'win32' }).sections[0].text,
    hostText + WINDOWS_PATH_NOTE,
  )
  // 非 win32 或子开关关：原对象透传。
  const darwin = assembly(hostText)
  assert.equal(withFormatOnlyFileReferences(darwin, false, { windowsPathNote: true, platform: 'darwin' }), darwin)
  const off = assembly(hostText)
  assert.equal(withFormatOnlyFileReferences(off, false, { windowsPathNote: false, platform: 'win32' }), off)

  // present 关：替换正文不再出现 present，win32 附带路径说明。
  const replaced = withFormatOnlyFileReferences(assembly(hostText), true, { windowsPathNote: true, platform: 'win32' })
  assert.equal(replaced.sections[0].text, FORMAT_ONLY_FILE_REFERENCES + WINDOWS_PATH_NOTE)
  assert.doesNotMatch(FORMAT_ONLY_FILE_REFERENCES, /present/i)
  assert.equal(
    withFormatOnlyFileReferences(assembly(hostText), true, { windowsPathNote: false, platform: 'win32' }).sections[0].text,
    FORMAT_ONLY_FILE_REFERENCES,
  )

  // 宿主改过文案（基线对不上）：两分支都原样不动。
  const changed = assembly('Rewritten host guidance.')
  assert.equal(withFormatOnlyFileReferences(changed, false, { windowsPathNote: true, platform: 'win32' }), changed)
  assert.equal(withFormatOnlyFileReferences(changed, true, { windowsPathNote: true, platform: 'win32' }), changed)

  // 重复调用不叠加。
  const once = withFormatOnlyFileReferences(assembly(hostText), false, { windowsPathNote: true, platform: 'win32' })
  const twice = withFormatOnlyFileReferences(once, false, { windowsPathNote: true, platform: 'win32' })
  assert.equal(twice.sections[0].text, hostText + WINDOWS_PATH_NOTE)
})

test('personaIntervention / exclusiveFromAssembly: 独占段探测与人设改动判据', () => {
  const slot = (override, enabled = true) => ({ enabled, override, text: '' })
  assert.equal(personaIntervention({ prompt: { prefix: slot(false), suffix: slot(false) } }), false)
  assert.equal(personaIntervention({ prompt: { prefix: slot(true), suffix: slot(false) } }), true)
  assert.equal(personaIntervention({ prompt: { prefix: slot(false), suffix: slot(true) } }), true)
  assert.equal(personaIntervention({ prompt: { prefix: slot(false, false), suffix: slot(false) } }), true)
  assert.equal(personaIntervention({ prompt: { prefix: slot(false), suffix: slot(false, false) } }), true)

  assert.deepEqual(
    exclusiveFromAssembly({
      sections: [
        { name: 'harness:identity', text: 'id' },
        { name: 'deployment:persona-prefix', text: 'preset', complete: true, interpolate: false, order: 640 },
      ],
    }),
    { name: 'deployment:persona-prefix', text: 'preset', interpolate: false, order: 640 },
  )
  assert.equal(exclusiveFromAssembly({ sections: [{ name: 'deployment:persona-prefix', text: 'normal' }] }), null)
  assert.equal(exclusiveFromAssembly({ sections: [{ name: '', text: 'x', complete: true }] }), null)
  assert.equal(exclusiveFromAssembly(null), null)
})
