/**
 * 扫 DSH checkout 的 `systemPrompt.section({...})` 注册点，输出「段 → 正文形态」候选表。
 *
 * 为什么需要它：宿主 `PromptSection` 没有「依赖哪些工具」的声明，本插件只能靠
 * `COMPANION_SECTION_MEMBERS` 人工登记「这段是工具说明书」。DSH 升级或新装插件后，
 * 新增的段不会自己出现在表里，静默漏配的表现是「工具关了、正文还在」。
 * 这个脚本把全部注册点列成一张表，按「正文是否会随会话状态变」分类，人工确认后进成员表
 * （或确认它是模式驱动 / 混合内容段，不进表）。
 *
 * 判读口径（`门控` 列是 `text:` 取值的**书写形态**，不是语义保证）：
 * - `literal` / `const`：字符串字面量、常量引用或它们的拼接 → **不随会话状态变**，最危险；
 *   若它讲的是某个工具的用法，必须登记成配套段。
 * - `id` / `call` / `tpl`：一个标识符、一次函数调用或带插值的模板 → 去看那一处，是常量就
 *   归到上面一类，是函数就归到下面一类。
 * - `fn`：函数 → 看 `信号` 列读了什么：读 `toolSet` / `toolStep` / `tools` 的会随工具
 *   可见性变空（安全）；读 `agentTeams` / `planState` / `mode` 的由模式驱动，默认不绑工具
 *   （绑了会在工具隐藏时删掉仍然成立的规则）。已定案的例外只写在成员表里：`team:policy`
 *   与 `plan:policy` / `plan:status`——前者团队模式开关与任务板工具同源，后者是规则声明、
 *   随 `exit_plan_mode` 终态进退。
 * - 段名列是 `<unresolved>` / `<expr:…>`：整段对象以变量传入、或名字是运行时表达式，
 *   静态解析不出，要人工看那一处。
 *
 * 用法（在包目录）：`node scripts/scan-sections.mjs`；checkout 路径用 `DSH_SRC` 覆盖。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PKG_ROOT = fileURLToPath(new URL('..', import.meta.url))
const DSH_ROOT = process.env.DSH_SRC ?? 'D:/workspace/IDE/deepseek-harness'
const PACKAGES = resolve(DSH_ROOT, 'packages')

if (!existsSync(PACKAGES)) {
  console.error(`scan-sections: 找不到 ${PACKAGES};用 DSH_SRC 指向 deepseek-harness checkout 根`)
  process.exit(1)
}

/** 递归收集 `src/` 下的 .ts 文件（跳过 tests 与声明文件）。 */
function collect(dir) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'tests' || entry.name === 'node_modules' || entry.name === 'lib') continue
      out.push(...collect(path))
      continue
    }
    if (!entry.name.endsWith('.ts') || entry.name.endsWith('.d.ts')) continue
    if (entry.name.includes('.spec.') || entry.name.includes('.test.')) continue
    out.push(path)
  }
  return out
}

/** 从 `(` 起做括号配对，跳过字符串与注释。返回配对位置，失败返回 -1。 */
function matchParen(text, open) {
  let depth = 0
  for (let index = open; index < text.length; index += 1) {
    const char = text[index]
    if (char === '/' && text[index + 1] === '/') {
      const end = text.indexOf('\n', index)
      index = end === -1 ? text.length : end
      continue
    }
    if (char === '/' && text[index + 1] === '*') {
      const end = text.indexOf('*/', index + 2)
      index = end === -1 ? text.length : end + 1
      continue
    }
    if (char === "'" || char === '"' || char === '`') {
      for (index += 1; index < text.length; index += 1) {
        if (text[index] === '\\') {
          index += 1
          continue
        }
        if (text[index] === char) break
      }
      continue
    }
    if (char === '(') depth += 1
    else if (char === ')') {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return -1
}

/** 同文件里的 `const X = '...'` 常量，用来解析 `name: X` / `text: X` 这种写法。 */
function constantsOf(text) {
  const map = new Map()
  for (const match of text.matchAll(/const\s+([A-Z][A-Z0-9_]*)\s*=\s*'([^']*)'/g)) map.set(match[1], match[2])
  return map
}

/** 正文门控的判据关键词：命中即说明这段正文读了对应状态。 */
const SIGNALS = [
  ['toolSet', 'toolSet'],
  ['toolStep', 'toolStep'],
  ['ctx.tools', 'tools'],
  ['agentTeams', 'agentTeams'],
  ['planState', 'planState'],
  ['planMode', 'planMode'],
  ['enabled(', 'enabled()'],
  ['registry.', 'registry'],
  ['context.agent', 'agent'],
]

/**
 * `text:` 取值的书写形态（判读口径见文件头）。
 *
 * 只认书写形态：常量名（`text: GUIDANCE`）与函数调用（`text: build()`）语法上都是标识符，
 * 这里按「全大写 = 常量名」分开并各自保留一档，剩下的交给人工看——把常量误判成函数是
 * 最坏的方向（常量恰恰是最该登记的那一类）。
 */
function textKind(slice) {
  const at = slice.search(/\btext:\s*/)
  if (at === -1) return 'none'
  const rest = slice.slice(at).replace(/^text:\s*/, '')
  if (rest.startsWith('`')) return rest.includes('${') ? 'tpl' : 'literal'
  if (/^['"]/.test(rest)) return 'literal'
  // 以 [ 或 ( 起头、里面是字面量或常量名的拼接：同样是常量。
  if (/^[\[(]\s*['"`]/.test(rest)) return 'literal'
  if (/^\[\s*[A-Z][A-Z0-9_]*(?:\s*,\s*[A-Z][A-Z0-9_]*)*\s*\]/.test(rest)) return 'const'
  const plain = /^([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*[,)}\n]/.exec(rest)
  if (plain) return /^[A-Z][A-Z0-9_]*$/.test(plain[1].split('.').pop()) ? 'const' : 'id'
  if (/^(?:await\s+)?[A-Za-z_$][\w$.]*\s*\(/.test(rest)) return 'call'
  return 'fn'
}

const rows = []
for (const file of collect(PACKAGES)) {
  const text = readFileSync(file, 'utf8')
  if (!text.includes('systemPrompt.section(')) continue
  const constants = constantsOf(text)
  for (const match of text.matchAll(/systemPrompt\.section\(/g)) {
    const open = match.index + match[0].length - 1
    const close = matchParen(text, open)
    if (close === -1) continue
    const slice = text.slice(open, close + 1)
    // `name` 可能是字面量、同文件常量，或任意表达式（如 sectionName）——后者原样打印，
    // 由人去看上下文，不猜。
    const nameMatch = /name:\s*([^,\n}]+)/.exec(slice)
    const rawExpr = nameMatch?.[1]?.trim()
    const name = (() => {
      if (!rawExpr) return '<unresolved>'
      const quoted = /^['"`]([^'"`]+)['"`]$/.exec(rawExpr)
      if (quoted) return quoted[1]
      if (/^[A-Z][A-Z0-9_]*$/.test(rawExpr)) return constants.get(rawExpr) ?? `<const:${rawExpr}>`
      return `<expr:${rawExpr}>`
    })()
    const signals = SIGNALS.filter(([needle]) => slice.includes(needle)).map(([, label]) => label)
    const line = text.slice(0, match.index).split('\n').length
    rows.push({ name, kind: textKind(slice), signals, where: `${relative(DSH_ROOT, file)}:${line}` })
  }
}

rows.sort((left, right) => left.name.localeCompare(right.name))
const width = Math.max(...rows.map((row) => row.name.length), 4)
console.log(`${'段名'.padEnd(width)}  ${'门控'.padEnd(7)}  ${'信号'.padEnd(24)}  位置`)
for (const row of rows) {
  console.log(`${row.name.padEnd(width)}  ${row.kind.padEnd(7)}  ${(row.signals.join(',') || '-').padEnd(24)}  ${row.where}`)
}
console.log(`\n共 ${rows.length} 处注册。`)
console.log('literal / const 不随会话状态变:讲工具用法的段必须进 COMPANION_SECTION_MEMBERS;')
console.log('fn 看「信号」列(读 toolSet / toolStep / tools 的会自己变空;读 agentTeams / planState 的是模式驱动段,默认不绑工具,例外见成员表);')
console.log('id / call / tpl 与 <unresolved> / <expr:…> 段名解析不出,要人工看那一处。')
