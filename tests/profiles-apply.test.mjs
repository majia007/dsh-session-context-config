/**
 * applyTo 注册阶段中途抛错的回滚回归：已拿到的句柄全部撤销、applied 不留半套档位、重试可恢复。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { DEFER, OFF } from '../src/host/constants.ts'
import { createProfileRuntime } from '../src/host/profiles.ts'

function bigTool(name) {
  return {
    name,
    description: `${name} 的完整描述第一句。第二句是边界与路由提示，延迟占位里看不到。`,
    parameters: {
      type: 'object',
      properties: { [name]: { type: 'string', description: '参数说明会被占位剥掉，占位因此真的更小。' } },
    },
  }
}

test('applyTo 注册阶段抛错: 已获取句柄全部释放、applied 为空、记诊断且重试可落地', async () => {
  const handles = []
  const notes = []
  const definitions = [bigTool('big'), bigTool('other')]
  const badProfile = {
    id: 'p',
    name: 'p',
    description: '',
    prompt: {
      prefix: { enabled: true, override: true, text: 'prefix' },
      suffix: { enabled: true, override: true, text: 'suffix' },
    },
    contexts: {},
    sections: {},
    channels: {},
    groups: {},
    servers: {},
    tools: { big: DEFER, other: OFF },
    summaries: {},
    baseline: {},
  }
  const track = (label) => {
    const record = { label, disposed: false }
    handles.push(record)
    return () => { record.disposed = true }
  }
  const ctx = {
    get: () => undefined,
    tools: { register: () => () => {} },
    systemPrompt: { assemble: async () => ({ sections: [], contexts: [] }) },
  }
  const agent = {
    id: 's1',
    sessionId: 's1',
    session: { id: 's1', header: {} },
    ctx: {
      tools: {
        register: (definition) => track(`deferred:${definition.name}`),
        restrict: (filter) => track(`restrict:${filter.deny.join(',')}`),
      },
      systemPrompt: {
        section(section) {
          if (section.name === 'deployment:persona-suffix') throw new Error('section boom')
          return track(`section:${section.name}`)
        },
        context: () => () => {},
        getSectionOrder: () => 0,
        getContextOrder: () => 0,
      },
    },
  }
  const profiles = createProfileRuntime(ctx, { state: { profiles: [badProfile], sessions: {} } }, {
    sessionIdOf: () => 's1',
    sessionOf: () => ({ id: 's1', header: {} }),
    definitionsOf: () => definitions,
    visibleSchemas: () => [],
  }, (source, error) => notes.push({ source, message: String(error?.message ?? error) }))

  await assert.rejects(profiles.applyTo(agent, 'p'), /section boom/)
  assert.equal(handles.length, 3, '失败前应已获取 deferred / restrict / prefix 三把句柄')
  assert.equal(handles.every((handle) => handle.disposed), true, '所有已获取句柄必须全部释放')
  assert.equal(profiles.applied.size, 0)
  assert.equal(notes.some((entry) => entry.source === 'applyTo' && entry.message.includes('section boom')), true)

  agent.ctx.systemPrompt.section = () => () => {}
  await profiles.applyTo(agent, 'p')
  assert.equal(profiles.applied.get('s1')?.profileId, 'p')
})
