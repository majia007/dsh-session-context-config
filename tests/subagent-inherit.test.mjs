/**
 * 子代理自动继承纯逻辑（childProfile）与历史快照真实 FS 往返不变量。
 * 零假 ctx / 零 apply(ctx) 剧本；并发竞态在 profiles-service.test.mjs，
 * 血缘追溯在 sessions.test.mjs，HTTP 路由契约在 routes.test.mjs。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { FORCE, OFF } from '../src/host/constants.ts'
import { createSessionHistory, SUBAGENT_HISTORY_LIMIT } from '../src/host/session-history.ts'
import { normalizeState } from '../src/host/state.ts'
import { childProfile } from '../src/host/subagent.ts'

function withTempHome(fn) {
  const previous = process.env.DSH_HOME
  const home = mkdtempSync(join(tmpdir(), 'scc-inherit-'))
  process.env.DSH_HOME = home
  return Promise.resolve()
    .then(() => fn(home))
    .finally(() => {
      if (previous === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previous
      rmSync(home, { recursive: true, force: true })
    })
}

test('childProfile: 保护协议工具/workspace-mods 上下文/depth/人设，仅继承四类通道与无副作用行为开关', () => {
  const [root] = normalizeState({
    version: 6,
    profiles: [{
      id: 'demo',
      inheritSubagents: true,
      prompt: { prefix: { enabled: true, override: true, text: 'root only' } },
      tools: {
        read: OFF,
        send_message: OFF,
        wait_agent: OFF,
        interrupt_agent: OFF,
        structured_output: OFF,
        team_task_update: OFF,
      },
      sections: {
        'harness:identity': false,
        'team:policy': false,
        'subagent:identity': false,
        'subagent:delegation': false,
        'tool:wait_agent': false,
        'app:web-surface': false,
      },
      contexts: {
        'subagent:identity': false,
        'subagent:delegation': false,
        'tool:subagent:depth': false,
        'tool:custom_spawn:depth': false,
        'sandbox:policy': false,
        'approval:policy': false,
        'workspace-mods:subagent-identity': false,
        'workspace-mods:subagent-profile': false,
        'harness:source': false,
      },
      channels: {
        workspaceInstructions: OFF,
        timeContext: OFF,
        'skill-catalog': OFF,
        'workspace-sidebar-instructions': OFF,
        'subagent-settled': OFF,
        'runtime-context': OFF,
      },
      autoContinueOnMaxTokens: true,
      autoBlockNewChannels: true,
      repairToolArgumentQuotes: true,
      dedupeReadInstructions: true,
      askUserTimeout: 30,
      askUserTimeoutMode: 'auto',
    }],
  }).profiles

  const child = childProfile(root)
  // 原对象未变
  assert.equal(root.tools.send_message, OFF)
  assert.equal(root.prompt.prefix.override, true)
  assert.equal(root.contexts['workspace-mods:subagent-identity'], false)

  // 协议工具保护（含 wait_agent），但不强制 interrupt_agent
  assert.equal(child.tools.read, OFF)
  assert.equal(child.tools.send_message, FORCE)
  assert.equal(child.tools.wait_agent, FORCE)
  assert.equal(child.tools.structured_output, FORCE)
  assert.equal(child.tools.team_task_update, FORCE)
  assert.equal(child.tools.interrupt_agent, OFF)

  // 段与上下文保护（含 workspace-mods:* 与通配 depth）
  assert.deepEqual(child.sections, { 'app:web-surface': false })
  assert.deepEqual(child.contexts, { 'harness:source': false })

  // 仅继承四类通道
  assert.deepEqual(child.channels, {
    workspaceInstructions: OFF,
    timeContext: OFF,
    'skill-catalog': OFF,
    'workspace-sidebar-instructions': OFF,
  })

  // 行为开关取舍
  assert.equal(child.prompt.prefix.override, false)
  assert.equal(child.autoContinueOnMaxTokens, false)
  assert.equal(child.autoBlockNewChannels, false)
  assert.equal(child.askUserTimeout, undefined)
  assert.equal(child.askUserTimeoutMode, undefined)
  assert.equal(child.repairToolArgumentQuotes, true)
  assert.equal(child.dedupeReadInstructions, true)
})

test('session-history: 单文件 LRU 上限裁剪、flush 重载往返与损坏 JSON 容错', () => {
  return withTempHome((home) => {
    const store = createSessionHistory()
    for (let i = 0; i < SUBAGENT_HISTORY_LIMIT + 10; i += 1) {
      store.save({ sessionId: `sub-${i}`, subagent: true, inherited: true, profileId: 'p', profileName: 'P', applied: true, tools: [] })
    }
    store.flush()
    const reloaded = createSessionHistory()
    assert.equal(reloaded.read('sub-0'), null)
    assert.equal(reloaded.read('sub-9'), null)
    assert.equal(reloaded.read('sub-10')?.sessionId, 'sub-10')
    assert.equal(reloaded.read(`sub-${SUBAGENT_HISTORY_LIMIT + 9}`)?.archived, true)

    writeFileSync(join(home, 'session-context-config-history.json'), '{not-json', 'utf8')
    const notes = []
    const broken = createSessionHistory((source) => notes.push(source))
    assert.equal(broken.read('sub-10'), null)
    assert.deepEqual(notes, ['session history parse'])

    writeFileSync(join(home, 'session-context-config-history.json'), JSON.stringify({
      version: 1,
      entries: {
        'bad-tools': { ok: true, sessionId: 'bad-tools', subagent: true, archived: true, capturedAt: 1, tools: [null] },
        'no-ok': { sessionId: 'no-ok', subagent: true, archived: true, capturedAt: 1, tools: [] },
        'bad-time': { ok: true, sessionId: 'bad-time', subagent: true, archived: true, capturedAt: 'x', tools: [] },
      },
    }), 'utf8')
    const invalid = createSessionHistory()
    assert.equal(invalid.read('bad-tools'), null)
    assert.equal(invalid.read('no-ok'), null)
    assert.equal(invalid.read('bad-time'), null)
  })
})
