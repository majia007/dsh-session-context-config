/**
 * catalog 与宿主 agentPresets 的调用契约。
 *
 * 这里守的是两个只在真机上才会暴露的坑：
 * - acquireScope 必须作为方法调用（宿主实现内部用 this.retain，解构后 receiver 丢失，
 *   工具目录会静默变成 0 条，面板下方的工具配置区整块消失）；
 * - 租约要用 Symbol.asyncDispose 释放（当前宿主不提供 dispose()）。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { createCatalog } from '../src/host/catalog.ts'

/** 超过 240 字符的描述:目录不能再截断,面板要拿到全文。 */
const longDescription = 'A long tool description that exercises the full-text delivery path. '.repeat(16)

test('catalog: acquireScope 保留 receiver，目录可用且租约被释放', async () => {
  const notes = []
  const resolvedNames = []
  let disposed = 0
  const registry = {
    async retain(id) {
      return { key: { id } }
    },
    async acquireScope(id) {
      // 关键：内部依赖 this；调用方解构方法后这里会抛
      // Cannot read properties of undefined (reading 'retain')
      const generation = await this.retain(id)
      return {
        key: generation.key,
        [Symbol.asyncDispose]: async () => {
          disposed += 1
        },
      }
    },
    async list() {
      return [{ id: 'standard', name: '标准' }]
    },
  }
  const scopes = []
  const ctx = {
    get(name) {
      if (name === 'agentPresets') return registry
      if (name === 'agentPresetRegistry') return { config: { default: 'standard' } }
      return undefined
    },
    tools: {
      schemas(scope) {
        scopes.push(scope)
        return [
          { name: 'read', description: 'Read a file', parameters: { type: 'object', properties: {} } },
          {
            name: 'long_tool',
            description: longDescription,
            parameters: { type: 'object', properties: { path: { type: 'string', description: '路径' } } },
          },
          // tool_search 是自动注入的基础设施,目录/面板不列它。
          { name: 'tool_search', description: '延迟工具检索', parameters: { type: 'object', properties: {} } },
        ]
      },
    },
  }
  const catalog = createCatalog(ctx, (source, error) => notes.push(`${source}: ${error.message}`), {
    async resolveMany(tools) {
      resolvedNames.push(...tools.map((tool) => tool.name))
    },
    resolve(name) {
      return name === 'read'
        ? { kind: 'plugin', label: '文件工具', detail: '插件：@deepseek-ai/dsh-tool-fs', evidence: 'catalog' }
        : undefined
    },
    // 本条只测 preset 枚举这条路;静态兜底的装载门关死,免得十个放行工具混进来。
    loadedPackages: () => new Set(),
  })
  const value = await catalog.buildCatalog()

  assert.deepEqual(notes, [])
  // 作用域读取顺序:preset 租约作用域 + 无作用域补充读(无 live agent 时就这两路)。
  assert.deepEqual(scopes, [{ id: 'standard' }, undefined])
  assert.deepEqual(value.tools.map((tool) => tool.name), ['long_tool', 'read'])
  const longTool = value.tools[0]
  const read = value.tools[1]
  assert.equal(read.group, 'files')
  assert.equal(read.source?.label, '文件工具')
  // 描述全文下发(不再截到 240 字符),两份体量都要算:总占用 > 初始占用 > 0。
  assert.equal(longTool.description, longDescription)
  assert.ok(longTool.description.length > 240)
  assert.ok(longTool.tokens > longTool.deferTokens)
  assert.ok(longTool.deferTokens > 0)
  assert.ok(read.tokens > 0 && read.deferTokens > 0)
  // 值得延迟的只有真能省的工具:一句话 + 无参数说明的 `read` 占位更长,面板不画箭头。
  assert.equal(longTool.deferWorthwhile, true)
  assert.equal(read.deferWorthwhile, false)
  assert.deepEqual(resolvedNames, ['long_tool', 'read'])
  assert.equal(disposed, 1)
})

test('catalog: 按 Agent 放行的工具从无作用域视图与 live Agent 补进目录', async () => {
  // 复现真机形态:team_task_* 注册在全局 include 的 AgentToolRegistry 里,preset
  // 作用域枚举为空、只有无作用域视图列得出;web_fetch / exit_plan_mode 是 preset
  // 拥有的放行注册表,只有被放行的 live Agent 视图里有;Agent 视图里若混着本插件的
  // 延迟占位(【延迟】开头)不能当原定义进目录。
  const agent = { session: { id: 's1' } }
  const registry = {
    async list() {
      return [{ id: 'standard', name: '标准' }]
    },
    async acquireScope(id) {
      return { key: { id }, [Symbol.asyncDispose]: async () => {} }
    },
    presetForSession(session) {
      return session?.id === 's1' ? 'standard' : null
    },
  }
  const ctx = {
    get(name) {
      if (name === 'agentPresets') return registry
      if (name === 'agentPresetRegistry') return { config: { default: 'standard' } }
      return undefined
    },
    agents: {
      list: () => [agent],
    },
    tools: {
      schemas(scope) {
        const base = [
          { name: 'read', description: 'Read a file', parameters: { type: 'object', properties: {} } },
          { name: 'tool_search', description: '延迟工具检索', parameters: { type: 'object', properties: {} } },
        ]
        if (scope === undefined) {
          return [
            ...base,
            { name: 'team_task_create', description: 'Create one unowned pending task on the shared Team task board.', parameters: { type: 'object', properties: { subject: { type: 'string' } } } },
          ]
        }
        if (scope === agent) {
          return [
            ...base,
            { name: 'web_fetch', description: 'Fetch a URL and return its content as markdown.', parameters: { type: 'object', properties: { url: { type: 'string' } } } },
            { name: 'exit_plan_mode', description: 'Submit the finished plan for approval and leave plan mode.', parameters: { type: 'object', properties: { plan: { type: 'string' } } } },
            { name: 'read', description: '【延迟】Read a file（完整参数用 tool_search）', parameters: { type: 'object', properties: {} } },
          ]
        }
        return base
      },
    },
  }
  const catalog = createCatalog(ctx, () => {}, { async resolveMany() {}, resolve: () => undefined, loadedPackages: () => new Set() })
  const value = await catalog.buildCatalog()

  // 三路并集:team_task_* 来自无作用域,web_fetch / exit_plan_mode 来自 live Agent。
  assert.deepEqual(value.tools.map((tool) => tool.name), ['exit_plan_mode', 'read', 'team_task_create', 'web_fetch'])
  const byName = new Map(value.tools.map((tool) => [tool.name, tool]))
  // 无作用域补进来的工具归全部 preset(全局层在每条 preset 作用域链上),Agent 补进来的归其所属 preset。
  assert.deepEqual(byName.get('team_task_create').modes, ['standard'])
  assert.deepEqual(byName.get('web_fetch').modes, ['standard'])
  assert.equal(byName.get('team_task_create').group, 'delegation')
  // preset 名单同步补行:面板统计按 preset 过滤,漏补会把新工具排除在计数外。
  assert.deepEqual(value.presets[0].tools.map((tool) => tool.name), ['exit_plan_mode', 'read', 'team_task_create', 'web_fetch'])
  // Agent 视图里同名的延迟占位没有把目录里 read 的原定义换掉。
  assert.equal(byName.get('read').description, 'Read a file')
})

test('catalog: CUA 静态定义把 cua / cua_run_code 补进对应预设', async () => {
  // CUA provider 在 bundle 层按 live Agent 注册工具：没有 ptc Agent 时 cua 取不到，
  // 没有 live 会话时 cua_run_code 也取不到。静态定义按模式归属补齐。
  const registry = {
    async list() {
      return [
        { id: 'standard', name: '标准' },
        { id: 'ptc', name: 'PTC' },
      ]
    },
    async acquireScope(id) {
      return { key: { id }, [Symbol.asyncDispose]: async () => {} }
    },
  }
  const makeCtx = (loaded) => ({
    get(name) {
      if (name === 'agentPresets') return registry
      if (name === 'agentPresetRegistry') return { config: { default: 'standard' } }
      return undefined
    },
    agents: { list: () => [] },
    tools: {
      schemas: () => [{ name: 'read', description: 'Read a file', parameters: { type: 'object', properties: {} } }],
    },
  })
  const sources = (loaded) => ({
    loadedPackages: () => loaded,
    async resolveMany() {},
    resolve() { return undefined },
  })
  const catalog = createCatalog(makeCtx(), () => {}, sources(new Set(['@deepseek-ai/dsh-cua'])))
  const value = await catalog.buildCatalog()
  const byName = new Map(value.tools.map((tool) => [tool.name, tool]))
  assert.ok(byName.has('cua'))
  assert.ok(byName.has('cua_run_code'))
  assert.equal(byName.get('cua').group, 'cua')
  assert.equal(byName.get('cua_run_code').group, 'cua')
  assert.ok(byName.get('cua').description.includes('desktop access'))
  assert.ok(byName.get('cua_run_code').description.includes('TypeScript program'))
  const standard = value.presets.find((preset) => preset.id === 'standard')
  const ptc = value.presets.find((preset) => preset.id === 'ptc')
  assert.ok(standard.tools.some((tool) => tool.name === 'cua_run_code'))
  assert.equal(standard.tools.some((tool) => tool.name === 'cua'), false)
  assert.ok(ptc.tools.some((tool) => tool.name === 'cua'))
  assert.equal(ptc.tools.some((tool) => tool.name === 'cua_run_code'), false)
  // CUA 包没装载时不产生幻影行。
  const absent = await createCatalog(makeCtx(), () => {}, sources(new Set())).buildCatalog()
  assert.equal(absent.tools.some((tool) => tool.name === 'cua' || tool.name === 'cua_run_code'), false)
})

test('catalog: 没人被放行时静态定义兜底补齐放行工具(只对已装载的包)', async () => {
  // 三路枚举都拿不到放行工具的情形(没人进计划模式/加载 Office skill):用随包的
  // 静态定义(dynamic-tools.ts,生成自官方工具目录)补行,但包没装载就不留幻影行,
  // preset 归属取静态表的声明(exit_plan_mode 只在 standard/ptc)。
  const registry = {
    async list() {
      return [
        { id: 'standard', name: '标准' },
        { id: 'chat', name: '聊天' },
      ]
    },
    async acquireScope(id) {
      return { key: { id }, [Symbol.asyncDispose]: async () => {} }
    },
  }
  const ctx = {
    get(name) {
      if (name === 'agentPresets') return registry
      if (name === 'agentPresetRegistry') return { config: { default: 'standard' } }
      return undefined
    },
    agents: { list: () => [] },
    tools: {
      schemas: () => [
        { name: 'read', description: 'Read a file', parameters: { type: 'object', properties: {} } },
      ],
    },
  }
  const catalog = createCatalog(ctx, () => {}, {
    async resolveMany() {},
    resolve: () => undefined,
    loadedPackages: () => new Set(['@deepseek-ai/dsh-plan-mode', '@deepseek-ai/dsh-tool-document']),
  })
  const value = await catalog.buildCatalog()
  const byName = new Map(value.tools.map((tool) => [tool.name, tool]))

  assert.ok(byName.has('exit_plan_mode'))
  assert.ok(byName.has('document_render'))
  assert.ok(byName.has('document_convert'))
  assert.ok(byName.has('document_recalculate'))
  // 没装载的包不补:tool-web 与 tool-agent-team 不在装载名单里。
  assert.equal(byName.has('web_fetch'), false)
  assert.equal(byName.has('team_task_create'), false)
  // 归属按静态表:exit_plan_mode 在 standard/ptc,本目录只有 standard 有此行(preset 名单同步)。
  assert.deepEqual(byName.get('exit_plan_mode').modes, ['standard'])
  assert.equal(byName.get('exit_plan_mode').group, 'workflow')
  assert.ok(byName.get('exit_plan_mode').description.includes('plan mode'))
  assert.ok(byName.get('exit_plan_mode').tokens > 0)
  assert.deepEqual(value.presets.find((p) => p.id === 'chat').tools.map((tool) => tool.name), ['read'])

  // 注册表读不到(loadedPackages 返回 null)时不设门:宁可多列一行,也不能静默丢掉补读。
  const permissive = createCatalog(ctx, () => {}, { async resolveMany() {}, resolve: () => undefined, loadedPackages: () => null })
  const permissiveNames = new Set((await permissive.buildCatalog()).tools.map((tool) => tool.name))
  assert.ok(permissiveNames.has('web_fetch'))
  assert.ok(permissiveNames.has('team_task_create'))
})
