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
  })
  const value = await catalog.buildCatalog()

  assert.deepEqual(notes, [])
  assert.deepEqual(scopes, [{ id: 'standard' }])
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
