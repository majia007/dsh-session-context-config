/**
 * 附加规则运行时（createBaselineRuntime）：
 * 根会话与子代理（显式指派 applied > assignments > 跟随根 > 孤儿回落顶层）的优先级不变量，
 * 以及 agent 作用域动态段注册。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { BASELINE_SECTIONS, BASELINE_TEXT } from '../src/baseline.ts'
import { createBaselineRuntime } from '../src/host/baseline-runtime.ts'
import { createEnvironmentRuntime } from '../src/host/environment.ts'
import { createSessionKit } from '../src/host/sessions.ts'

const off = () => ({
  contract: false,
  requestDiscipline: false,
  toolOutputDiscipline: false,
  contextBudget: false,
  cardReceipt: false,
  untrustedFiles: false,
  custom: false,
  customText: '',
})

test('baselineFor 优先级与 apply 段注册：显式指派(applied 优先) > 跟随根 > 孤儿回落顶层', () => {
  const sessions = new Map([
    ['root', { id: 'root', header: {} }],
    ['root-ghost-applied', { id: 'root-ghost-applied', header: {} }],
    ['assigned-applied', { id: 'assigned-applied', header: { origin: 'subagent', parentSession: 'root' } }],
    ['assigned-pending', { id: 'assigned-pending', header: { origin: 'subagent', parentSession: 'root' } }],
    ['assigned-both', { id: 'assigned-both', header: { origin: 'subagent', parentSession: 'root' } }],
    ['assigned-ghost-applied', { id: 'assigned-ghost-applied', header: { origin: 'subagent', parentSession: 'root' } }],
    ['assigned-empty-applied', { id: 'assigned-empty-applied', header: { origin: 'subagent', parentSession: 'root' } }],
    ['unassigned', { id: 'unassigned', header: { origin: 'subagent', parentSession: 'root' } }],
    ['ghost-assigned', { id: 'ghost-assigned', header: { origin: 'subagent', parentSession: 'root' } }],
    ['orphan', { id: 'orphan', header: { origin: 'subagent', parentSession: 'missing' } }],
  ])
  const ctx = {
    get: (name) => (name === 'sessions' ? { get: (id) => sessions.get(String(id)) } : undefined),
    agents: { list: () => [], turnBoundaryOf: () => null },
  }
  const kit = createSessionKit(ctx, () => {})
  const rootProfile = { id: 'root-profile', baseline: { ...off(), contract: true, requestDiscipline: true, contextBudget: true, untrustedFiles: true, customText: 'root' } }
  const ownProfile = { id: 'own-profile', baseline: { ...off(), toolOutputDiscipline: true, cardReceipt: true, customText: 'own' } }
  const profiles = {
    applied: new Map([
      ['root', { profileId: 'root-profile' }],
      ['assigned-applied', { profileId: 'own-profile' }],
      ['assigned-both', { profileId: 'root-profile' }],
      ['assigned-ghost-applied', { profileId: 'deleted-profile' }],
      ['assigned-empty-applied', { profileId: '' }],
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

  const makeAgent = (id) => {
    const sections = []
    const session = sessions.get(id)
    return {
      id,
      sessionId: id,
      session,
      sections,
      ctx: { systemPrompt: { section: (s) => { sections.push(s); return () => {} } } },
    }
  }

  const root = makeAgent('root')
  const unassigned = makeAgent('unassigned')
  const orphan = makeAgent('orphan')
  runtime.apply(root)
  runtime.apply(unassigned)
  runtime.apply(orphan)

  assert.equal(root.sections.length, BASELINE_SECTIONS.length + 1)
  const textOf = (agent, name) => agent.sections.find((s) => s.name === name)?.text({})
  assert.equal(textOf(root, 'session-context-config:contract'), BASELINE_TEXT.contract)
  assert.equal(textOf(root, 'session-context-config:tool-output-discipline'), '')
  assert.equal(textOf(unassigned, 'session-context-config:contract'), BASELINE_TEXT.contract)
  assert.equal(textOf(orphan, 'session-context-config:contract'), '')

  assert.deepEqual(runtime.baselineFor(root), rootProfile.baseline)
  assert.deepEqual(runtime.baselineFor(makeAgent('root-ghost-applied')), rootProfile.baseline)
  assert.deepEqual(runtime.baselineFor(makeAgent('assigned-applied')), ownProfile.baseline)
  assert.deepEqual(runtime.baselineFor(makeAgent('assigned-both')), rootProfile.baseline)
  assert.deepEqual(runtime.baselineFor(makeAgent('assigned-pending')), ownProfile.baseline)
  assert.deepEqual(runtime.baselineFor(makeAgent('assigned-ghost-applied')), ownProfile.baseline)
  assert.deepEqual(runtime.baselineFor(makeAgent('assigned-empty-applied')), ownProfile.baseline)
  assert.deepEqual(runtime.baselineFor(unassigned), rootProfile.baseline)
  assert.deepEqual(runtime.baselineFor(makeAgent('ghost-assigned')), rootProfile.baseline)
  assert.deepEqual(runtime.baselineFor(orphan), off())
})

test('environment runtime: 同 sessionId 换 agent 先撤旧再注册，旧 agent 迟到 dispose 不误清新条目', () => {
  const notes = []
  const kit = {
    sessionIdOf: (agent) => agent?.sessionId ?? null,
    sessionOf: () => ({ header: {} }),
    visibleSchemas: () => [],
  }
  const runtime = createEnvironmentRuntime({}, kit, (source, error) => notes.push({ source, error }))
  const makeContextAgent = (id) => {
    const calls = []
    return {
      id,
      sessionId: id,
      calls,
      ctx: {
        systemPrompt: {
          context: (entry) => {
            calls.push(entry)
            return () => calls.push('dispose')
          },
        },
      },
    }
  }
  const first = makeContextAgent('same-session')
  const second = makeContextAgent('same-session')

  runtime.applyEnvironment(first)
  assert.equal(first.calls.filter((item) => item !== 'dispose').length, 1)
  runtime.applyEnvironment(second)
  assert.equal(first.calls.filter((item) => item === 'dispose').length, 1, '同 sessionId 新 agent 接管时先撤旧条目')
  assert.equal(second.calls.filter((item) => item !== 'dispose').length, 1)

  runtime.releaseEnvironment(first)
  assert.equal(second.calls.includes('dispose'), false, '旧 agent 迟到 dispose 不得清掉新 agent 条目')
  runtime.releaseEnvironment(second)
  assert.equal(second.calls.includes('dispose'), true)
  assert.deepEqual(notes, [])
})
