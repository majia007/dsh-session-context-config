/**
 * catalog 与宿主 agentPresets 的调用契约：
 * acquireScope 保留 receiver + Symbol.asyncDispose、三路合并（不被占位覆盖）、
 * loadedPackages 静态兜底门控、保留名 readonly 标记。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { createCatalog } from '../src/host/catalog.ts'

const longDescription = 'A long tool description that exercises the full-text delivery path. '.repeat(16)

test('catalog: acquireScope 保留 this receiver 与租约释放，保留名标 readonly', async () => {
  const notes = []
  const resolvedNames = []
  let disposed = 0
  const scopes = []
  const registry = {
    async retain(id) { return { key: { id } } },
    async acquireScope(id) {
      const generation = await this.retain(id)
      return { key: generation.key, [Symbol.asyncDispose]: async () => { disposed += 1 } }
    },
    async list() { return [{ id: 'standard', name: '标准' }] },
  }
  const ctx = {
    get(name) {
      if (name === 'agentPresets') return registry
      if (name === 'agentPresetRegistry') return { config: { default: 'standard' } }
      return undefined
    },
    tools: {
      getAll(scope) {
        scopes.push(scope)
        return [
          { name: 'read', description: 'Read a file', parameters: { type: 'object', properties: {} } },
          { name: 'run_code', description: 'Program entry', parameters: { type: 'object', properties: {} } },
          { name: 'long_tool', description: longDescription, parameters: { type: 'object', properties: { path: { type: 'string', description: '路径' } } } },
          { name: 'tool_search', description: '延迟工具检索', parameters: { type: 'object', properties: {} } },
        ]
      },
    },
  }
  const catalog = createCatalog(ctx, (source, error) => notes.push(`${source}: ${error.message}`), {
    async resolveMany(tools) { resolvedNames.push(...tools.map((tool) => tool.name)) },
    resolve(name) {
      return name === 'read'
        ? { kind: 'plugin', label: '文件工具', detail: '插件：@deepseek-ai/dsh-tool-fs', evidence: 'catalog' }
        : undefined
    },
    loadedPackages: () => new Set(),
  })
  const value = await catalog.buildCatalog()

  assert.deepEqual(notes, [])
  assert.deepEqual(scopes, [{ id: 'standard' }, undefined])
  assert.deepEqual(value.tools.map((t) => t.name), ['long_tool', 'read', 'run_code'])
  const byName = new Map(value.tools.map((t) => [t.name, t]))
  assert.equal(byName.get('read').group, 'files')
  assert.equal(byName.get('read').readonly, false)
  assert.equal(byName.get('read').deferWorthwhile, false)
  assert.equal(byName.get('run_code').readonly, true)
  assert.equal(byName.get('long_tool').description, longDescription)
  assert.equal(byName.get('long_tool').deferWorthwhile, true)
  assert.ok(byName.get('long_tool').tokens > byName.get('long_tool').deferTokens)
  assert.deepEqual(resolvedNames, ['long_tool', 'read', 'run_code'])
  assert.equal(disposed, 1)
})

test('catalog: 三路并集补齐按会话放行工具，且不被 Agent 视图里的延迟占位覆盖', async () => {
  const agent = { session: { id: 's1' } }
  const registry = {
    async list() { return [{ id: 'standard', name: '标准' }] },
    async acquireScope(id) { return { key: { id }, [Symbol.asyncDispose]: async () => {} } },
    presetForSession: (session) => (session?.id === 's1' ? 'standard' : null),
  }
  const ctx = {
    get: (name) => (name === 'agentPresets' ? registry : name === 'agentPresetRegistry' ? { config: { default: 'standard' } } : undefined),
    agents: { list: () => [agent] },
    tools: {
      getAll(scope) {
        const base = [{ name: 'read', description: 'Read a file', parameters: { type: 'object', properties: {} } }]
        if (scope === undefined) return [...base, { name: 'team_task_create', description: 'Create task', parameters: { type: 'object', properties: {} } }]
        if (scope === agent) {
          return [
            ...base,
            { name: 'web_fetch', description: 'Fetch URL', parameters: { type: 'object', properties: {} } },
            { name: 'read', description: '【延迟】Read a file（完整参数用 tool_search）', parameters: { type: 'object', properties: {} } },
          ]
        }
        return base
      },
    },
  }
  const value = await createCatalog(ctx, () => {}, { async resolveMany() {}, resolve: () => undefined, loadedPackages: () => new Set() }).buildCatalog()
  assert.deepEqual(value.tools.map((t) => t.name), ['read', 'team_task_create', 'web_fetch'])
  const byName = new Map(value.tools.map((t) => [t.name, t]))
  assert.deepEqual(byName.get('team_task_create').modes, ['standard'])
  assert.deepEqual(byName.get('web_fetch').modes, ['standard'])
  assert.equal(byName.get('read').description, 'Read a file')
  assert.deepEqual(value.presets[0].tools.map((t) => t.name), ['read', 'team_task_create', 'web_fetch'])
})

test('catalog: 静态兜底按 loadedPackages 门控（含 null 放行）', async () => {
  const registry = {
    async list() { return [{ id: 'standard', name: '标准' }, { id: 'chat', name: '聊天' }] },
    async acquireScope(id) { return { key: { id }, [Symbol.asyncDispose]: async () => {} } },
  }
  const ctx = {
    get: (name) => (name === 'agentPresets' ? registry : name === 'agentPresetRegistry' ? { config: { default: 'standard' } } : undefined),
    agents: { list: () => [] },
    tools: { getAll: () => [{ name: 'read', description: 'Read a file', parameters: { type: 'object', properties: {} } }] },
  }
  const gated = await createCatalog(ctx, () => {}, {
    async resolveMany() {},
    resolve: () => undefined,
    loadedPackages: () => new Set(['@deepseek-ai/dsh-plan-mode', '@deepseek-ai/dsh-tool-document']),
  }).buildCatalog()
  const byName = new Map(gated.tools.map((t) => [t.name, t]))
  assert.equal(byName.has('exit_plan_mode'), true)
  assert.equal(byName.has('document_render'), true)
  assert.equal(byName.has('web_fetch'), false)
  assert.equal(byName.has('cua_run_code'), false)
  assert.deepEqual(byName.get('exit_plan_mode').modes, ['standard'])
  assert.deepEqual(gated.presets.find((p) => p.id === 'chat').tools.map((t) => t.name), ['read'])

  const permissive = await createCatalog(ctx, () => {}, {
    async resolveMany() {},
    resolve: () => undefined,
    loadedPackages: () => null,
  }).buildCatalog()
  const permissiveNames = new Set(permissive.tools.map((t) => t.name))
  assert.equal(permissiveNames.has('web_fetch'), true)
  assert.equal(permissiveNames.has('team_task_create'), true)
})
