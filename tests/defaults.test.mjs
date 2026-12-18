/**
 * 插件内置预设的契约：
 * - 六个模板（full / lean / minimal / lite / zen / chat）只在首次安装与新建下拉里用；
 * - 它们是插件通用预设，不是用户当前配置的副本；旧状态迁移只做结构转换；
 * - lite / zen 是精简运行时就绪档：固定工具面（read/write/edit/read_image + grep/glob + pwsh/job_*），
 *   搜索只用工具级 force 单开 grep/glob，不让组级 force 顺带放开组内其它搜索工具；
 * - 精简档位保留沙箱与审批策略说明，这两段在完全权限下也不是空文本。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { DEFAULT_PROFILES, DEFER, FORCE, LITE_PROMPT, MINIMAL_PROMPT, OFF, ON } from '../src/host/constants.ts'
import { normalizeState } from '../src/host/state.ts'
import { effectiveState, groupOf } from '../src/host/tools.ts'

function profileById(id) {
  const profile = DEFAULT_PROFILES.find((entry) => entry.id === id)
  assert.ok(profile, `缺少内置预设 ${id}`)
  return profile
}

test('默认预设：六档 id 与顺序稳定', () => {
  assert.deepEqual(DEFAULT_PROFILES.map((profile) => profile.id), ['full', 'lean', 'minimal', 'lite', 'zen', 'chat'])
})

test('默认预设：完整/精简/极简使用插件通用值，不是用户当前配置', () => {
  const full = profileById('full')
  const lean = profileById('lean')
  const minimal = profileById('minimal')
  for (const profile of [full, lean]) {
    assert.deepEqual(profile.prompt.prefix, { enabled: true, override: false, text: '' })
    assert.deepEqual(profile.prompt.suffix, { enabled: true, override: false, text: '' })
  }
  assert.equal(full.groups.delegation, undefined)
  assert.equal(lean.groups.workflow, OFF)
  assert.equal(lean.groups.schedule, OFF)
  assert.equal(lean.groups.devtools, OFF)
  assert.deepEqual(lean.contexts, {})
  assert.deepEqual(lean.sections, {})
  assert.deepEqual(minimal.prompt.prefix, { enabled: true, override: true, text: MINIMAL_PROMPT })
  assert.deepEqual(minimal.prompt.suffix, { enabled: true, override: false, text: '' })
  assert.equal(minimal.groups.interaction, OFF)
  assert.equal(minimal.groups.mcp, OFF)
  assert.equal(minimal.contexts['working-directory:current'], undefined)
  // MCP 组关闭会隐藏三个资源访问工具；资源服务器段是配套段，随这族工具的终态自动移除，
  // 不再写进 sections（写进去也会被归一化剪掉）。
  assert.equal(minimal.sections['mcp-resource-servers'], undefined, '资源段由配套段规则自动移除')
  // 附加规则是用户偏好,内置模板一律全关;用户在自己档位里勾开后才是开。
  for (const profile of [full, lean, minimal]) {
    assert.equal(profile.baseline.contract, false)
    assert.equal(profile.baseline.requestDiscipline, false)
    assert.equal(profile.baseline.toolOutputDiscipline, false)
    assert.equal(profile.baseline.contextBudget, false)
    assert.equal(profile.baseline.cardReceipt, false)
    assert.equal(profile.baseline.untrustedFiles, false)
    assert.equal(profile.baseline.custom, false)
  }
})

test('默认预设：精简档位保留沙箱与审批策略说明', () => {
  // 两段在完全权限下也有正文:沙箱段说明不限制修改,审批段说明请求会被自动拒绝。
  for (const id of ['minimal', 'lite', 'zen']) {
    const profile = profileById(id)
    assert.equal(profile.contexts['sandbox:policy'], undefined, `${id} 应注入沙箱策略段`)
    assert.equal(profile.contexts['approval:policy'], undefined, `${id} 应注入审批策略段`)
    // 其余可选上下文照旧关掉。
    assert.equal(profile.contexts['tool:subagent:depth'], false)
    assert.equal(profile.contexts['harness:source'], false)
    assert.equal(profile.contexts['app:web-surface'], false)
  }
})

test('默认预设：Chat 保持全关', () => {
  const chat = profileById('chat')
  assert.deepEqual(chat.prompt.prefix, { enabled: false, override: false, text: '' })
  assert.deepEqual(chat.prompt.suffix, { enabled: false, override: false, text: '' })
  assert.equal(chat.groups.files, OFF)
  assert.equal(chat.groups.platform, OFF)
  assert.equal(chat.groups.cua, OFF)
  assert.equal(chat.contexts['working-directory:current'], false)
  assert.equal(chat.contexts['subagent:identity'], false)
  assert.equal(chat.sections['harness:identity'], false)
  assert.equal(chat.channels.workspaceInstructions, OFF)
  assert.equal(chat.channels.timeContext, OFF)
  assert.equal(chat.baseline.contract, false)
  assert.equal(chat.baseline.contextBudget, false)
  assert.equal(chat.baseline.custom, false)
})

test('默认预设：Lite 放开读写/搜索/命令工具面，MCP 与第三方延迟', () => {
  const lite = profileById('lite')
  // 文件与终端工具随组开启。
  for (const name of ['read', 'write', 'edit', 'read_image', 'pwsh']) {
    assert.equal(effectiveState(lite, name), ON, `${name} 应注入`)
  }
  // 搜索组关闭,grep/glob 用工具级 force 单开:组级 force 会顺带放开组内其它搜索工具。
  assert.equal(lite.groups.search, OFF)
  for (const name of ['grep', 'glob']) {
    assert.equal(lite.tools[name], FORCE, `${name} 应显式强制开启`)
    assert.equal(effectiveState(lite, name), ON, `${name} 应注入`)
  }
  // interaction 组关闭,只把 present 提回;ask_user_question / todo_write 有意不给。
  assert.equal(lite.groups.interaction, OFF)
  assert.equal(lite.tools.present, FORCE)
  assert.equal(effectiveState(lite, 'present'), ON)
  assert.equal(effectiveState(lite, 'ask_user_question'), OFF)
  assert.equal(effectiveState(lite, 'todo_write'), OFF)
  // skill 组关闭、工具级 force 提回,技能目录消息不关。
  assert.equal(lite.groups.skill, OFF)
  assert.equal(lite.tools.skill, FORCE)
  assert.equal(effectiveState(lite, 'skill'), ON)
  assert.equal(lite.channels['skill-catalog'], undefined, '技能目录消息应注入')
  // 只有 MCP 与第三方延迟 → planFor 照常注入 tool_search。
  assert.equal(lite.groups.mcp, DEFER)
  assert.equal(lite.groups.cua, DEFER)
  assert.equal(lite.groups.other, DEFER)
  assert.equal(effectiveState(lite, 'cua'), DEFER)
  assert.equal(effectiveState(lite, 'cua_run_code'), DEFER)
  assert.equal(effectiveState(lite, 'mcp_connector_demo'), DEFER)
  assert.equal(lite.tools.tool_search, undefined, 'tool_search 由 planFor 自动管理，不进档位表')
  // 插件开发/编排/目标/调度/协作全关。
  for (const name of ['plugin_manager', 'cordis_inspect_list', 'workflow', 'create_goal', 'schedule_create', 'subagent', 'send_message']) {
    assert.equal(effectiveState(lite, name), OFF, `${name} 应关闭`)
  }
  assert.equal(lite.prompt.prefix.enabled, true)
  assert.equal(lite.prompt.prefix.override, true)
  assert.equal(lite.prompt.prefix.text, LITE_PROMPT)
  assert.deepEqual(lite.prompt.suffix, { enabled: false, override: false, text: '' }, 'Lite 的后缘人设关闭')
})

test('默认预设：Zen 关 MCP 与第三方，连 tool_search 一起隐藏', () => {
  const zen = profileById('zen')
  for (const name of ['read', 'write', 'edit', 'read_image', 'pwsh']) {
    assert.equal(effectiveState(zen, name), ON, `${name} 应注入`)
  }
  assert.equal(zen.groups.search, OFF)
  for (const name of ['grep', 'glob']) {
    assert.equal(zen.tools[name], FORCE)
    assert.equal(effectiveState(zen, name), ON)
  }
  // MCP 与第三方全关 → 没有延迟工具,planFor 把 tool_search 放进 hidden。
  assert.equal(zen.groups.mcp, OFF)
  assert.equal(zen.groups.cua, OFF)
  assert.equal(zen.groups.other, OFF)
  assert.equal(effectiveState(zen, 'cua'), OFF)
  assert.equal(effectiveState(zen, 'cua_run_code'), OFF)
  for (const name of ['mcp_connector_demo', 'session_recall', 'plugin_manager']) {
    assert.equal(effectiveState(zen, name), OFF, `${name} 应关闭`)
  }
  // MCP 组关闭 → 宿主 mcp-resource-servers 段是配套段,随三个资源工具自动移除。
  assert.equal(zen.sections['mcp-resource-servers'], undefined, '资源段由配套段规则自动移除')
  // 裸跑:工作区指令(含全局 AGENTS.md)与技能目录都不注入。
  assert.equal(zen.channels.workspaceInstructions, OFF)
  assert.equal(zen.channels['skill-catalog'], OFF)
  assert.equal(zen.prompt.prefix.text, LITE_PROMPT)
  assert.deepEqual(zen.prompt.suffix, { enabled: false, override: false, text: '' }, 'Zen 的后缘人设关闭')
})

test('默认预设：Lite / Zen 提示词只做工具路由，不复述工具用法', () => {
  assert.match(LITE_PROMPT, /^You are a coding assistant powered by the \{\{model\}\} model, running inside DeepSeek Harness\./)
  assert.match(LITE_PROMPT, /<rules>/)
  assert.match(LITE_PROMPT, /Use the glob tool to find files by name, extension, or path pattern/)
  assert.match(LITE_PROMPT, /Use the grep tool to search file contents/)
  assert.match(LITE_PROMPT, /Use the \{\{shell\}\} tool to list directories and run commands/)
  // 三条工具规则各自独立成行,不再把文件/目录/内容写进同一句(会出「列文件算哪边」的滑坡)。
  assert.doesNotMatch(LITE_PROMPT, /Use grep for file contents, glob for files by path/)
  // 工具用法归各自的 description / 参数说明,提示词不抄第二份。
  assert.doesNotMatch(LITE_PROMPT, /old_string must match exactly/)
  assert.doesNotMatch(LITE_PROMPT, /replace_all/)
  assert.doesNotMatch(LITE_PROMPT, /read_image for images/)
  // 不写 <tools> 清单:工具说明由 tools 数组与 tool:* 引导段自动注入。
  assert.doesNotMatch(LITE_PROMPT, /<tools>/)
})

test('默认预设：CUA 独立成组，PTC 入口保留名恒开启（档位关不掉）', () => {
  // PTC 是「批量执行方式」而不是功能:run_code 无独立功能、归 other;
  // cua(仅 ptc 预设的原始工具)与 cua_run_code(其余预设的程序入口)同属 cua 组,
  // 组状态对两套预设生效。
  assert.equal(groupOf('run_code'), 'other')
  assert.equal(groupOf('cua_run_code'), 'cua')
  assert.equal(groupOf('cua'), 'cua')
  // run_code 是宿主保留名(不能注册/遮蔽/restrict 点名,见 src/tool-names.ts 的 RESERVED_TOOL_NAMES),
  // 档位改不动它:终态恒「开启」。配套段判定也走同一个函数——不早退的话,「其他」组一关,
  // 工具还在请求里、讲它用法的 tools:ptc-only / tools:sdk 却被撤回。
  for (const id of ['full', 'lean', 'lite', 'minimal', 'zen', 'chat']) {
    assert.equal(effectiveState(profileById(id), 'run_code'), ON, `${id} 的 run_code 恒开启`)
  }
  // cua 族随 cua 组:完整/精简/Lite 延迟,极简/Zen/Chat 关闭。
  for (const id of ['full', 'lean', 'lite']) {
    assert.equal(effectiveState(profileById(id), 'cua'), DEFER, `${id} 的 cua 应延迟`)
    assert.equal(effectiveState(profileById(id), 'cua_run_code'), DEFER, `${id} 的 cua_run_code 应延迟`)
  }
  for (const id of ['minimal', 'zen', 'chat']) {
    assert.equal(effectiveState(profileById(id), 'cua'), OFF, `${id} 的 cua 应关闭`)
    assert.equal(effectiveState(profileById(id), 'cua_run_code'), OFF, `${id} 的 cua_run_code 应关闭`)
  }
})

test('默认预设：Chat 连模式驱动段、技能目录与 PTC 一起关（全关语义）', () => {
  const chat = profileById('chat')
  // 计划模式两段现在是配套段(绑 exit_plan_mode 终态,不进 sections):Chat 的编排组
  // 关闭 → exit_plan_mode 关闭 → 两段随之撤回,这才符合「全关」且不靠手动开关。
  assert.equal(chat.sections['plan:policy'], undefined)
  assert.equal(chat.sections['plan:status'], undefined)
  assert.equal(effectiveState(chat, 'exit_plan_mode'), OFF, 'exit_plan_mode 关闭是两段撤回的来源')
  assert.equal(chat.channels['skill-catalog'], OFF, '技能目录消息也要关')
  // 例外只有宿主保留名:run_code 关不掉(见 effectiveState 的早退),「全关」不含它。
  assert.equal(effectiveState(chat, 'run_code'), ON, 'PTC 入口是保留名,档位关不掉')
  // 已知上下文全关(配套段之外,上下文没有自动跟随机制)。
  for (const name of [
    'working-directory:current', 'sandbox:policy', 'approval:policy', 'subagent:identity',
    'tool:subagent:depth', 'tool:subagent_fork:depth', 'session-context-config:environment',
    'harness:source', 'app:web-surface',
  ]) {
    assert.equal(chat.contexts[name], false, `${name} 应关闭`)
  }
})

test('ask 超时后的落地方式:只认 pending / auto,坏值读入即丢', () => {
  const state = normalizeState({
    version: 4,
    profiles: [
      { id: 'a', askUserTimeout: 30, askUserTimeoutMode: 'auto' },
      // 坏值不能被当成某个模式去执行(既不能静默变成 auto,也不该拦住整个档位)。
      { id: 'b', askUserTimeout: 30, askUserTimeoutMode: 'wait' },
      // 永不超时(-1)也允许记模式:运行时不用它,来回切换开关时用户的选择不会丢。
      { id: 'c', askUserTimeout: -1, askUserTimeoutMode: 'pending' },
    ],
  })
  assert.equal(state.profiles[0].askUserTimeoutMode, 'auto')
  assert.equal('askUserTimeoutMode' in state.profiles[1], false, '坏值不能落进档位')
  assert.equal(state.profiles[1].askUserTimeout, 30, '同一条里的合法秒数照常保留')
  assert.equal(state.profiles[2].askUserTimeoutMode, 'pending')
  assert.equal(state.profiles[2].askUserTimeout, -1)
})

test('默认预设：新发现的注入类型默认放行（不拦截）', () => {
  for (const id of ['full', 'lean', 'minimal', 'lite', 'zen', 'chat']) {
    assert.equal(profileById(id).autoBlockNewChannels, false, `${id} 默认不拦截新类型`)
  }
})

test('默认预设：Windows 路径说明子开关默认开启', () => {
  for (const id of ['full', 'lean', 'minimal', 'lite', 'zen', 'chat']) {
    assert.equal(profileById(id).windowsPathNote, true, `${id} 默认追加 Windows 路径说明`)
  }
})

test('默认预设：行为改写开关按档位取值，不统一置否', () => {
  // 完整/精简/极简/Chat 保持宿主默认行为。
  for (const id of ['full', 'lean', 'minimal', 'chat']) {
    const profile = profileById(id)
    assert.equal(profile.injectedFirst, false, `${id} 默认不调整发送顺序`)
    assert.equal(profile.dedupeSkillToolResults, false, `${id} 默认不去重 skill 工具结果`)
    assert.equal(profile.dedupeReadInstructions, false, `${id} 默认不跳过已读工作区指令`)
    assert.equal(profile.askUserTimeout, undefined, `${id} 默认不改写 ask_user_question`)
  }
  // Lite / Zen 的现况是四个改写开关都开(dedupeSkillToolResults 在 Zen 因技能关闭无对象)。
  for (const id of ['lite', 'zen']) {
    const profile = profileById(id)
    assert.equal(profile.injectedFirst, true, `${id} 前置注入消息`)
    assert.equal(profile.dedupeReadInstructions, true, `${id} 跳过已读工作区指令`)
    assert.equal(profile.autoContinueOnMaxTokens, true, `${id} 截断后自动续轮`)
    assert.equal(profile.askUserTimeout, undefined, `${id} 不改写 ask_user_question`)
  }
  assert.equal(profileById('lite').dedupeSkillToolResults, true)
  assert.equal(profileById('zen').dedupeSkillToolResults, false)
})
