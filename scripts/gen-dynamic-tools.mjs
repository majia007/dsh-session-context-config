/**
 * 从 DSH checkout 生成 src/host/dynamic-tools.ts(按 Agent 放行工具的静态定义表)。
 *
 * 为什么需要:exit_plan_mode / web_fetch / document_* 等工具注册在上游
 * AgentToolRegistry 里,只对被放行的单个 Agent 可见,preset 作用域与无作用域
 * 视图都枚举不到(preset 拥有的那批),配置页目录因此整行缺失。运行期靠 live
 * Agent 视图采样补齐大部分,但没人被放行时仍缺行。官方工具目录
 * (docs/tool-catalog.md)每项都有描述与参数 schema,从它生成一份静态表兜底:
 * 运行时只在「包确实装载、且三路枚举都没拿到」时用,拿到的真定义永远优先。
 *
 * 白名单只收 AgentToolRegistry 的十个工具(四个包),别往里加普通工具——普通
 * 工具 preset 枚举本来就有,静态表命中只会增加漂移面。preset 归属从 web-app
 * 的 preset 声明文件扫包名得出;全局行注册的包(tool-agent-team)记 null = 全部
 * preset 可达。
 *
 * 用法(在包目录):`node scripts/gen-dynamic-tools.mjs`;checkout 路径可用 DSH_SRC 覆盖。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PKG_ROOT = fileURLToPath(new URL('..', import.meta.url))
const DSH_ROOT = process.env.DSH_SRC ?? 'D:/workspace/IDE/deepseek-harness'
const CATALOG = resolve(DSH_ROOT, 'docs/tool-catalog.md')
const PRESET_FILES = ['standard', 'ptc', 'chat'].map((id) => ({
  id,
  path: resolve(DSH_ROOT, `packages/bundle/web-app/presets/${id}.patch.yml`),
}))
const OUT = resolve(PKG_ROOT, 'src/host/dynamic-tools.ts')

/** 工具名 → 提供包;必须与 docs/tool-catalog.md 的章节归属一致,不一致时生成报错而非静默写错。 */
const WHITELIST = new Map([
  ['exit_plan_mode', '@deepseek-ai/dsh-plan-mode'],
  ['web_fetch', '@deepseek-ai/dsh-tool-web'],
  ['web_search', '@deepseek-ai/dsh-tool-web'],
  ['document_render', '@deepseek-ai/dsh-tool-document'],
  ['document_convert', '@deepseek-ai/dsh-tool-document'],
  ['document_recalculate', '@deepseek-ai/dsh-tool-document'],
  ['team_task_create', '@deepseek-ai/dsh-tool-agent-team'],
  ['team_task_list', '@deepseek-ai/dsh-tool-agent-team'],
  ['team_task_get', '@deepseek-ai/dsh-tool-agent-team'],
  ['team_task_update', '@deepseek-ai/dsh-tool-agent-team'],
])

for (const path of [CATALOG, ...PRESET_FILES.map((f) => f.path)]) {
  if (!existsSync(path)) {
    console.error(`gen-dynamic-tools: 找不到 ${path};用 DSH_SRC 指向 deepseek-harness checkout 根`)
    process.exit(1)
  }
}

let dshVersion = 'unknown'
try {
  dshVersion = JSON.parse(readFileSync(resolve(DSH_ROOT, 'package.json'), 'utf8')).version
} catch {
  /* 版本只用于生成文件头注释 */
}

/** 每个 preset 声明文件里出现的包集合(粗扫即可,只用于归属判定)。 */
const presetPackages = PRESET_FILES.map(({ id, path }) => ({
  id,
  pkgs: new Set([...readFileSync(path, 'utf8').matchAll(/@deepseek-ai\/[a-z0-9-]+/g)].map((m) => m[0])),
}))

/** 按 ## 包 / ### 工具切章节,返回 name → {pkg, description, parameters}。 */
function parseCatalog(text) {
  const found = new Map()
  let pkg = ''
  let current = null
  const flush = () => {
    if (!current) return
    const { name, lines } = current
    if (WHITELIST.has(name)) {
      // 描述 = 首个非空段落(到首个空行或代码块为止)。
      const descLines = []
      for (const line of lines) {
        if (line.startsWith('```')) break
        if (line.trim() === '') {
          if (descLines.length > 0) break
          continue
        }
        descLines.push(line.trim())
      }
      const fence = lines.findIndex((line) => line.trim() === '```json')
      let parameters
      if (fence >= 0) {
        const end = lines.findIndex((line, i) => i > fence && line.trim() === '```')
        parameters = JSON.parse(lines.slice(fence + 1, end).join('\n'))
      }
      found.set(name, { pkg, description: descLines.join(' '), parameters })
    }
    current = null
  }
  for (const line of text.split('\n')) {
    const pkgMatch = /^## `(@deepseek-ai\/[^`]+)`/.exec(line)
    if (pkgMatch) {
      flush()
      pkg = pkgMatch[1]
      continue
    }
    const toolMatch = /^### `([^`]+)`/.exec(line)
    if (toolMatch) {
      flush()
      current = { name: toolMatch[1], lines: [] }
      continue
    }
    if (current) current.lines.push(line)
  }
  flush()
  return found
}

const parsed = parseCatalog(readFileSync(CATALOG, 'utf8'))
const entries = []
for (const name of [...WHITELIST.keys()].sort()) {
  const expectedPkg = WHITELIST.get(name)
  const hit = parsed.get(name)
  if (!hit) throw new Error(`gen-dynamic-tools: 工具目录里没有 ${name} 的章节`)
  if (hit.pkg !== expectedPkg) throw new Error(`gen-dynamic-tools: ${name} 归属 ${hit.pkg},与白名单的 ${expectedPkg} 不一致`)
  if (!hit.description) throw new Error(`gen-dynamic-tools: ${name} 没有描述段落`)
  if (!hit.parameters) throw new Error(`gen-dynamic-tools: ${name} 没有参数 schema 代码块`)
  const presets = presetPackages.filter((p) => p.pkgs.has(expectedPkg)).map((p) => p.id)
  entries.push({ name, pkg: expectedPkg, description: hit.description, parameters: hit.parameters, presets: presets.length > 0 ? presets : null })
}

const body = `/**
 * 按 Agent 放行工具的静态定义(生成文件,勿手改)。
 *
 * 来源:deepseek-harness ${dshVersion} 的 docs/tool-catalog.md 与 web-app preset 声明。
 * 重新生成:在包目录执行 \`node scripts/gen-dynamic-tools.mjs\`(checkout 路径用 DSH_SRC 覆盖)。
 *
 * 这批工具(exit_plan_mode / web_fetch / web_search / document_* / team_task_*)
 * 注册在上游 AgentToolRegistry 里,只对被放行的单个 Agent 可见,目录枚举不到:
 * 平时由无作用域视图与 live Agent 视图补读定义,两者都拿不到时用这份静态表兜底
 * (描述与参数只需支撑面板展示与体量估算,运行期判定仍用 Agent 上的真定义)。
 * presets 为 null 表示全局行注册、全部 preset 可达;否则为声明了该包的 preset id 列表。
 */
export interface DynamicToolDefinition {
  name: string
  pkg: string
  description: string
  parameters: unknown
  presets: readonly string[] | null
}

export const DYNAMIC_TOOL_DEFINITIONS: readonly DynamicToolDefinition[] = [
${entries.map((e) => `  ${JSON.stringify({ name: e.name, pkg: e.pkg, description: e.description, parameters: e.parameters, presets: e.presets }, null, 2).split('\n').join('\n  ')}`).join(',\n')},
]
`

writeFileSync(OUT, body)
console.log(`gen-dynamic-tools: wrote ${OUT} (${entries.length} tools, DSH ${dshVersion})`)
