/**
 * applyTo 注册阶段失败的回滚回归。
 *
 * applyTo 先 release 旧档位再逐项注册占位 / restrict / 人设段；注册中途抛错时必须按注册
 * 逆序撤销这次已经拿到的资源，并且不把 applied 更新成半套档位，错误原样抛给调用方。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { DEFER, OFF } from '../src/host/constants.ts'
import { createProfileRuntime } from '../src/host/profiles.ts'

/** 延迟判据要求占位省下的量超过【延迟】标记成本，一句话小工具测不出 deferred 注册。 */
function bigTool(name) {
  return {
    name,
    description: `${name} 的完整描述第一句，说清它做什么。第二句是边界与路由提示，延迟占位里看不到。`,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { [name]: { type: 'string', description: '参数说明会被占位剥掉，占位因此真的更小。' } },
    },
  }
}

function makeProfile(overrides = {}) {
  const slot = () => ({ enabled: true, override: false, text: '' })
  return {
    id: 'p',
    name: 'p',
    description: '',
    prompt: { prefix: slot(), suffix: slot() },
    contexts: {},
    sections: {},
    channels: {},
    groups: {},
    servers: {},
    tools: {},
    summaries: {},
    baseline: {},
    ...overrides,
  }
}

test('applyTo 注册阶段抛错:按注册逆序撤销 deferred / restrict / 已注册段,不记 applied', async () => {
  const events = []
  const notes = []
  const definitions = [bigTool('big'), bigTool('other')]
  const badProfile = makeProfile({
    prompt: {
      prefix: { enabled: true, override: true, text: '坏档位人设' },
      suffix: { enabled: true, override: true, text: '坏档位后缀' },
    },
    tools: { big: DEFER, other: OFF },
  })
  const ctx = {
    get: () => undefined,
    tools: {
      view: () => ({ restrictableNames: definitions.map((definition) => definition.name) }),
      register: () => () => {},
    },
    systemPrompt: { assemble: async () => ({ sections: [], contexts: [] }) },
  }
  const agent = {
    id: 's1',
    sessionId: 's1',
    session: { id: 's1', header: {} },
    ctx: {
      tools: {
        register(definition) {
          events.push(`register:${definition.name}`)
          return () => events.push(`dispose:deferred:${definition.name}`)
        },
        restrict(filter) {
          events.push(`restrict:${filter.deny.join(',')}`)
          return () => events.push('dispose:restrict')
        },
      },
      systemPrompt: {
        section(section) {
          events.push(`section:${section.name}`)
          if (section.name === 'deployment:persona-suffix') throw new Error('模拟 section 注册失败')
          return () => events.push(`dispose:section:${section.name}`)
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
  }, (source, error) => {
    notes.push({ source, message: String(error?.message ?? error) })
  })

  await assert.rejects(profiles.applyTo(agent, 'p'), /模拟 section 注册失败/)

  // 注册顺序:deferred 占位 → restrict → prefix 人设 →(suffix 抛错);撤销必须逆序。
  assert.deepEqual(events, [
    'register:big',
    'restrict:other',
    'section:deployment:persona-prefix',
    'section:deployment:persona-suffix',
    'dispose:section:deployment:persona-prefix',
    'dispose:restrict',
    'dispose:deferred:big',
  ])
  assert.equal(profiles.applied.size, 0, '失败后不留下 applied')
  assert.equal(profiles.applied.has('s1'), false)
  assert.equal(notes.some((entry) => entry.source === 'applyTo' && entry.message.includes('模拟 section 注册失败')), true, '失败要记 note')

  // 修好注册后再次 applyTo 仍能正常落地(失败没有卡死运行时)。
  agent.ctx.systemPrompt.section = () => () => {}
  await profiles.applyTo(agent, 'p')
  assert.equal(profiles.applied.get('s1')?.profileId, 'p')
})
