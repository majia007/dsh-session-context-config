/**
 * 附加规则按档位 + 子代理跟随根档位的契约：
 * - 旧顶层 baseline 只在档位缺 baseline 时复制进来,已有档位值不覆盖;
 * - agent 作用域注册七段,文本读所属根会话的档位 baseline;
 * - 子代理沿 parentSession 找根;找不到根档位时才回落顶层兜底。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { BASELINE_SECTIONS, BASELINE_TEXT } from '../src/baseline.ts'
import { createBaselineRuntime } from '../src/host/baseline-runtime.ts'
import { createSessionKit } from '../src/host/sessions.ts'
import { normalizeState } from '../src/host/state.ts'
import { childProfile } from '../src/host/subagent.ts'

const off = () => ({ contract: false, requestDiscipline: false, toolOutputDiscipline: false, contextBudget: false, cardReceipt: false, untrustedFiles: false, custom: false, customText: '' })

test('baseline:旧顶层复制进缺失档位,已有档位值保留', () => {
  const state = normalizeState({
    version: 4,
    baseline: off(),
    profiles: [
      { id: 'a' },
      { id: 'b', baseline: { contract: true, requestDiscipline: true, toolOutputDiscipline: false, contextBudget: true, cardReceipt: true, untrustedFiles: true, custom: false, customText: 'x' } },
    ],
  })
  assert.deepEqual(state.profiles[0].baseline, off())
  assert.deepEqual(state.profiles[1].baseline, { contract: true, requestDiscipline: true, toolOutputDiscipline: false, contextBudget: true, cardReceipt: true, untrustedFiles: true, custom: false, customText: 'x' })
  assert.deepEqual(state.baseline, off())
})

test('baseline runtime:根档位取值,子代理跟随根会话', () => {
  const sessions = new Map([
    ['root', { id: 'root', header: {} }],
    ['sub', { id: 'sub', header: { origin: 'subagent', parentSession: 'root' } }],
    ['orphan', { id: 'orphan', header: { origin: 'subagent', parentSession: 'missing' } }],
  ])
  const ctx = {
    get(name) {
      return name === 'sessions' ? { get: (id) => sessions.get(String(id)) } : undefined
    },
    agents: { list: () => [], turnBoundaryOf: () => null },
  }
  const kit = createSessionKit(ctx, () => {})
  const profile = {
    id: 'full',
    baseline: { contract: true, requestDiscipline: true, toolOutputDiscipline: false, contextBudget: true, cardReceipt: false, untrustedFiles: true, custom: false, customText: 'hello' },
  }
  const profiles = {
    applied: new Map([['root', { profileId: 'full' }]]),
    profileById: (id) => id === 'full' ? profile : null,
  }
  const store = { state: { profiles: [profile], sessions: { root: 'full' }, baseline: off() } }
  const runtime = createBaselineRuntime(ctx, store, kit, profiles, (source, error) => {
    throw new Error(`${source}: ${String(error)}`)
  })

  function agent(id, header) {
    const sections = []
    return {
      id,
      sessionId: id,
      session: { id, header },
      sections,
      ctx: {
        systemPrompt: {
          section(section) {
            sections.push(section)
            return () => {}
          },
        },
      },
    }
  }
  const root = agent('root', {})
  const sub = agent('sub', { origin: 'subagent', parentSession: 'root' })
  const orphan = agent('orphan', { origin: 'subagent', parentSession: 'missing' })
  runtime.apply(root)
  runtime.apply(sub)
  runtime.apply(orphan)

  assert.deepEqual(runtime.baselineFor(sub), profile.baseline)
  assert.deepEqual(runtime.baselineFor(orphan), off())
  assert.equal(root.sections.length, BASELINE_SECTIONS.length + 1)
  assert.equal(sub.sections.length, BASELINE_SECTIONS.length + 1)
  const textOf = (agentValue, name) => agentValue.sections.find((section) => section.name === name)?.text({})
  assert.equal(textOf(root, 'session-context-config:contract'), BASELINE_TEXT.contract)
  assert.equal(textOf(root, 'session-context-config:request-discipline'), BASELINE_TEXT.requestDiscipline)
  assert.equal(textOf(root, 'session-context-config:tool-output-discipline'), '')
  assert.equal(textOf(root, 'session-context-config:context-budget'), BASELINE_TEXT.contextBudget)
  assert.equal(textOf(root, 'session-context-config:card-receipt'), '')
  assert.equal(textOf(root, 'session-context-config:untrusted-files'), BASELINE_TEXT.untrustedFiles)
  assert.equal(textOf(sub, 'session-context-config:contract'), BASELINE_TEXT.contract)
  assert.equal(textOf(orphan, 'session-context-config:contract'), '')
})

test('baseline runtime:显式指派的子代理用自己档位(applied 优先),未指派跟随根', () => {
  const sessions = new Map([
    ['root', { id: 'root', header: {} }],
    ['assigned-applied', { id: 'assigned-applied', header: { origin: 'subagent', parentSession: 'root' } }],
    ['assigned-pending', { id: 'assigned-pending', header: { origin: 'subagent', parentSession: 'root' } }],
    ['assigned-both', { id: 'assigned-both', header: { origin: 'subagent', parentSession: 'root' } }],
    ['assigned-ghost-applied', { id: 'assigned-ghost-applied', header: { origin: 'subagent', parentSession: 'root' } }],
    ['assigned-empty-applied', { id: 'assigned-empty-applied', header: { origin: 'subagent', parentSession: 'root' } }],
    ['root-ghost-applied', { id: 'root-ghost-applied', header: {} }],
    ['unassigned', { id: 'unassigned', header: { origin: 'subagent', parentSession: 'root' } }],
    ['ghost-assigned', { id: 'ghost-assigned', header: { origin: 'subagent', parentSession: 'root' } }],
  ])
  const ctx = {
    get(name) {
      return name === 'sessions' ? { get: (id) => sessions.get(String(id)) } : undefined
    },
    agents: { list: () => [], turnBoundaryOf: () => null },
  }
  const kit = createSessionKit(ctx, () => {})
  const rootProfile = {
    id: 'root-profile',
    baseline: { contract: true, requestDiscipline: true, toolOutputDiscipline: false, contextBudget: true, cardReceipt: false, untrustedFiles: true, custom: false, customText: 'root' },
  }
  const ownProfile = {
    id: 'own-profile',
    baseline: { contract: false, requestDiscipline: false, toolOutputDiscipline: true, contextBudget: false, cardReceipt: true, untrustedFiles: false, custom: false, customText: 'own' },
  }
  const profiles = {
    applied: new Map([
      ['root', { profileId: 'root-profile' }],
      // applied 指向 own-profile,即使 assignments 写着 root-profile 也以 applied 为准。
      ['assigned-applied', { profileId: 'own-profile' }],
      // applied 指向 root-profile,即使 assignments 写着 own-profile 也以 applied 为准。
      ['assigned-both', { profileId: 'root-profile' }],
      // 坏 applied(已删档位/空串)不能截断回退:跳过坏值后按有效 assignment 取 own-profile。
      ['assigned-ghost-applied', { profileId: 'deleted-profile' }],
      ['assigned-empty-applied', { profileId: '' }],
      // 根会话的 applied 坏值同样回退 sessions 记录(有效 applied 时行为不变)。
      ['root-ghost-applied', { profileId: 'deleted-profile' }],
    ]),
    profileById: (id) => (id === 'root-profile' ? rootProfile : id === 'own-profile' ? ownProfile : null),
  }
  const store = {
    state: {
      sessions: { root: 'root-profile', 'root-ghost-applied': 'root-profile' },
      assignments: {
        'assigned-applied': 'root-profile',
        'assigned-pending': 'own-profile',
        'assigned-both': 'own-profile',
        'assigned-ghost-applied': 'own-profile',
        'assigned-empty-applied': 'own-profile',
        'ghost-assigned': 'missing-profile',
      },
      profiles: [rootProfile, ownProfile],
      baseline: off(),
    },
  }
  const runtime = createBaselineRuntime(ctx, store, kit, profiles, (source, error) => {
    throw new Error(`${source}: ${String(error)}`)
  })

  function agent(id, header) {
    return { id, sessionId: id, session: { id, header }, ctx: { systemPrompt: { section: () => () => {} } } }
  }
  const root = agent('root', {})
  const assignedApplied = agent('assigned-applied', { origin: 'subagent', parentSession: 'root' })
  const assignedPending = agent('assigned-pending', { origin: 'subagent', parentSession: 'root' })
  const assignedBoth = agent('assigned-both', { origin: 'subagent', parentSession: 'root' })
  const assignedGhostApplied = agent('assigned-ghost-applied', { origin: 'subagent', parentSession: 'root' })
  const assignedEmptyApplied = agent('assigned-empty-applied', { origin: 'subagent', parentSession: 'root' })
  const rootGhostApplied = agent('root-ghost-applied', {})
  const unassigned = agent('unassigned', { origin: 'subagent', parentSession: 'root' })
  const ghostAssigned = agent('ghost-assigned', { origin: 'subagent', parentSession: 'root' })

  // 根行为不变:仍按根档位(root-profile)。
  assert.deepEqual(runtime.baselineFor(root), rootProfile.baseline)
  // 非根:applied 优先于 assignments。
  assert.deepEqual(runtime.baselineFor(assignedApplied), ownProfile.baseline, 'applied 指向 own-profile 时用 own-profile')
  assert.deepEqual(runtime.baselineFor(assignedBoth), rootProfile.baseline, 'applied 指向 root-profile 时压过 assignments')
  // 只有持久指派(尚未 applied)时同样用自己档位。
  assert.deepEqual(runtime.baselineFor(assignedPending), ownProfile.baseline, '无 applied 时按 assignments 取自己的档位')
  // applied 指向已删档位或为空串:跳过坏值,回退有效 assignment。
  assert.deepEqual(runtime.baselineFor(assignedGhostApplied), ownProfile.baseline, 'applied 指向已删档位时回退有效 assignment')
  assert.deepEqual(runtime.baselineFor(assignedEmptyApplied), ownProfile.baseline, 'applied 为空串时回退有效 assignment')
  // 根会话 applied 坏值回退 sessions 记录(有效 applied 时仍按 applied,行为不变)。
  assert.deepEqual(runtime.baselineFor(rootGhostApplied), rootProfile.baseline, '根会话坏 applied 回退 sessions 记录')
  // 未指派子代理仍沿 parentSession 跟随根档位。
  assert.deepEqual(runtime.baselineFor(unassigned), rootProfile.baseline)
  // 指派指向已不存在的档位:不算有效指派,回落根档位。
  assert.deepEqual(runtime.baselineFor(ghostAssigned), rootProfile.baseline)
})

test('子代理保留宿主人设、身份与权限提示，裁剪普通上下文且不改根配置', () => {
  const [root] = normalizeState({ version: 4, profiles: [{
    id: 'demo', inheritSubagents: true,
    prompt: { prefix: { enabled: true, override: true, text: 'root only' } },
    contexts: { 'subagent:identity': false, 'subagent:delegation': false, 'sandbox:policy': false, 'harness:source': false },
    sections: { 'harness:identity': false, 'app:web-surface': false },
    autoContinueOnMaxTokens: true,
  }] }).profiles
  const child = childProfile(root)
  assert.equal(root.inheritSubagents, true)
  assert.equal(root.prompt.prefix.override, true)
  assert.equal(root.contexts['subagent:identity'], false)
  assert.equal(child.prompt.prefix.override, false)
  assert.deepEqual(child.contexts, { 'harness:source': false })
  assert.deepEqual(child.sections, { 'app:web-surface': false })
  assert.equal(child.autoContinueOnMaxTokens, false)
})
