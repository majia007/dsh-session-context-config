/**
 * Host 侧的纯函数契约：档位解析、延迟占位、状态归一化。
 *
 * 这三块此前完全没有测试覆盖（smoke 只测 client bundle），而它们决定了「哪个工具进不发」
 * 和「磁盘上坏掉的状态读回来是什么形状」——都是错了也只在运行时才暴露的地方。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { SESSIONS_LIMIT } from '../src/host/constants.ts'
import { defaultState, lastUsedFor, normalizeState, recordLastUsed, recordSession, WORKSPACES_LIMIT, workspaceKey } from '../src/host/state.ts'
import { estimateTokens } from '../src/tokens.ts'
import { deferSaving, DEFERRED_MARKER_TOKENS, effectiveServerState, effectiveState, firstSentence, groupOf, hiddenCompanionSection, hiddenToolGuide, mcpSectionServer, placehold, serverOf, skeleton, summaryFor, SUMMARY_TOKEN_BUDGET, worthDeferring } from '../src/host/tools.ts'
import { TOOL_GUIDE_GROUPS, TOOL_GUIDE_MEMBERS, expandCompanionMembers, hasPrefixMembers, isCompanionSectionName } from '../src/tool-guides.ts'
import { apply, inject, name } from '../src/index.ts'

/** 只写与默认不同的项：状态表里「开启」不落盘。 */
const profile = (overrides = {}) => ({
  groups: {},
  servers: {},
  tools: {},
  summaries: {},
  ...overrides,
})

test('插件面：name / inject / apply 形状不变', () => {
  assert.equal(name, 'session-context-config')
  assert.ok(Array.isArray(inject))
  assert.equal(typeof apply, 'function')
})

test('分组与 server 归属：锚定前缀，不靠子串猜', () => {
  assert.equal(groupOf('read'), 'files')
  assert.equal(groupOf('pwsh'), 'terminal')
  assert.equal(groupOf('mcp__github__create_issue'), 'mcp')
  // 共享资源工具不带 mcp 前缀,但由 mcp-resources 包注册,必须跟 MCP 组同进同退。
  assert.equal(groupOf('list_mcp_resources'), 'mcp')
  assert.equal(groupOf('list_mcp_resource_templates'), 'mcp')
  assert.equal(groupOf('read_mcp_resource'), 'mcp')
  // session-query 五个工具都属搜索;`session_trace` 不带 session_event_ 前缀,曾漏到 other。
  assert.equal(groupOf('session_trace'), 'search')
  assert.equal(groupOf('build_deploy'), 'other')
  // 平台只留运行时基础;插件开发/宿主诊断单独成组(极简也要保留平台这两个)。
  assert.equal(groupOf('working_directory'), 'platform')
  assert.equal(groupOf('load_workspace_dependencies'), 'platform')
  assert.equal(groupOf('plugin_manager'), 'devtools')
  assert.equal(groupOf('cordis_inspect_query'), 'devtools')
  // PTC 的 run_code 是宿主保留名，归 other；CUA 的 cua（ptc 预设）与 cua_run_code
  // （其余预设）同属独立 cua 组，跨预设统一管理。
  assert.equal(groupOf('run_code'), 'other')
  assert.equal(groupOf('cua_run_code'), 'cua')
  assert.equal(groupOf('cua'), 'cua')
  assert.equal(serverOf('mcp__github__create_issue'), 'github')
  assert.equal(serverOf('mcp_connector_list'), 'mcp_connector')
  assert.equal(serverOf('read'), null)
})

test('工具引导别名表与成员表一一对应', () => {
  // hiddenToolGuide 对别名段优先看成员表;缺成员会退回「组 OFF 就裁段」，
  // 那正是「组关闭 + 单个成员 force」会撕裂的旧形态,所以这里把不变式钉住。
  for (const [alias, group] of Object.entries(TOOL_GUIDE_GROUPS)) {
    const members = TOOL_GUIDE_MEMBERS[alias]
    assert.ok(Array.isArray(members) && members.length > 0, `${alias} 缺少成员表`)
    // 成员必须落在别名所指的组里:漏一个名字就意味着「组开关」管不到它。
    for (const member of members) assert.equal(groupOf(member), group, `${member} 应归入 ${group} 组`)
  }
})

test('解析优先级：终态压过子项，延迟是可被隐藏覆盖的软状态', () => {
  // 组隐藏：工具自己开启也拦不住
  assert.equal(effectiveState(profile({ groups: { files: 'off' }, tools: { read: 'on' } }), 'read'), 'off')
  // 组强制开启：工具自己隐藏也拦不住
  assert.equal(effectiveState(profile({ groups: { files: 'force' }, tools: { read: 'off' } }), 'read'), 'on')
  // server 终态压过工具
  assert.equal(effectiveState(profile({ servers: { github: 'off' }, tools: { 'mcp__github__x': 'on' } }), 'mcp__github__x'), 'off')
  // 组延迟 + 工具开启 = 延迟
  assert.equal(effectiveState(profile({ groups: { mcp: 'defer' } }), 'mcp__github__x'), 'defer')
  // 工具级强制开启压过组的延迟与隐藏（「组全延迟 + 个别工具提回注入」的配置靠它）
  assert.equal(effectiveState(profile({ groups: { files: 'defer' }, tools: { read: 'force' } }), 'read'), 'on')
  assert.equal(effectiveState(profile({ groups: { files: 'off' }, tools: { read: 'force' } }), 'read'), 'on')
  assert.equal(effectiveState(profile({ servers: { github: 'defer' }, tools: { 'mcp__github__x': 'force' } }), 'mcp__github__x'), 'on')
  // 工具隐藏压过组延迟
  assert.equal(effectiveState(profile({ groups: { mcp: 'defer' }, tools: { 'mcp__github__x': 'off' } }), 'mcp__github__x'), 'off')
  // 默认全开
  assert.equal(effectiveState(profile(), 'read'), 'on')
})

test('工具引导强绑定：组/工具隐藏时自动隐藏，复合段看成员，延迟不算隐藏', () => {
  const base = { groups: {}, servers: {}, tools: {}, sections: {} }
  const terminalOff = { ...base, groups: { terminal: 'off' } }
  assert.equal(hiddenToolGuide(terminalOff, 'tool:pwsh'), true)
  assert.equal(hiddenToolGuide(terminalOff, 'tool:jobs'), true)
  assert.equal(hiddenToolGuide(terminalOff, 'tool:read'), false)
  assert.equal(hiddenToolGuide({ ...base, groups: { goal: 'off' } }, 'tool:goal'), true)
  assert.equal(hiddenToolGuide({ ...base, groups: { schedule: 'off' } }, 'tool:schedule'), true)
  assert.equal(hiddenToolGuide({ ...base, tools: { read: 'off' } }, 'tool:read'), true)
  assert.equal(hiddenToolGuide({ ...base, tools: { read: 'defer' } }, 'tool:read'), false)
  // 复合段:目标组还开着、但三个目标工具都被单独隐藏 -> 整段隐藏。
  assert.equal(hiddenToolGuide({ ...base, tools: { create_goal: 'off', get_goal: 'off', update_goal: 'off' } }, 'tool:goal'), true)
  // 工具级 force 能把引导段拉回来:组 OFF 不再无条件裁段(与 effectiveState 保持一致)。
  assert.equal(hiddenToolGuide({ ...base, groups: { files: 'off' }, tools: { read: 'force' } }, 'tool:read'), false)
  assert.equal(hiddenToolGuide({ ...base, groups: { goal: 'off' }, tools: { create_goal: 'force' } }, 'tool:goal'), false)
  // 组隐藏且成员都没被提回时,复合段仍然隐藏。
  assert.equal(hiddenToolGuide({ ...base, groups: { goal: 'off' } }, 'tool:goal'), true)
  // 普通段名不受影响。
  assert.equal(hiddenToolGuide(terminalOff, 'harness:identity'), false)
})

test('MCP 服务器指令强绑定 server 状态：隐藏时裁段，延迟不算隐藏，组规则同工具层', () => {
  const base = { groups: {}, servers: {}, tools: {}, sections: {} }
  // 段名解析:两种形态都归到同一个 server;非 MCP 服务器段返回 null。
  assert.equal(mcpSectionServer('mcp:zcode-media'), 'zcode-media')
  assert.equal(mcpSectionServer('mcp:zcode-media:tools'), 'zcode-media')
  assert.equal(mcpSectionServer('mcp-resource-servers'), null)
  assert.equal(mcpSectionServer('harness:identity'), null)

  // server 关闭 → 该 server 的指令与工具目录段都不注入。
  assert.equal(hiddenCompanionSection({ ...base, servers: { demo: 'off' } }, 'mcp:demo'), true)
  assert.equal(hiddenCompanionSection({ ...base, servers: { demo: 'off' } }, 'mcp:demo:tools'), true)
  // 只影响自己的 server。
  assert.equal(hiddenCompanionSection({ ...base, servers: { demo: 'off' } }, 'mcp:other'), false)
  // 延迟只改工具的加载方式,指令是使用说明,照常注入(与 tool:* 的 defer 处理一致)。
  assert.equal(hiddenCompanionSection({ ...base, servers: { demo: 'defer' } }, 'mcp:demo'), false)
  // 组关闭连带所有 server;组关闭压过 server 强制开启,与 effectiveState 的层级顺序一致。
  assert.equal(hiddenCompanionSection({ ...base, groups: { mcp: 'off' } }, 'mcp:demo'), true)
  assert.equal(hiddenCompanionSection({ ...base, groups: { mcp: 'off' }, servers: { demo: 'force' } }, 'mcp:demo'), true)
  // 组强制开启压过 server 关闭。
  assert.equal(hiddenCompanionSection({ ...base, groups: { mcp: 'force' }, servers: { demo: 'off' } }, 'mcp:demo'), false)
  // server 层终态本身。
  assert.equal(effectiveServerState({ ...base, servers: { demo: 'force' } }, 'demo'), 'on')
  assert.equal(effectiveServerState({ ...base, servers: { demo: 'defer' } }, 'demo'), 'defer')
  assert.equal(effectiveServerState({ ...base, groups: { mcp: 'off' } }, 'demo'), 'off')
  assert.equal(effectiveServerState(base, 'demo'), 'on')
  // tool:* 规则不受影响,普通段永远保留,没有档位时不裁段。
  assert.equal(hiddenCompanionSection({ ...base, groups: { terminal: 'off' } }, 'tool:pwsh'), true)
  assert.equal(hiddenCompanionSection(base, 'harness:identity'), false)
  assert.equal(hiddenCompanionSection(null, 'mcp:demo'), false)
})

test('团队协作段强绑定 team 工具：协作组隐藏时裁段，延迟不算隐藏', () => {
  const base = { groups: {}, servers: {}, tools: {}, sections: {} }
  const teamTools = ['team_task_create', 'team_task_list', 'team_task_get', 'team_task_update']
  // 宿主 tool-agent-team 只按「Agent Teams 是否开启」出正文、不看工具可见性(上游测试
  // 专门钉住这条独立性),所以协作组关掉时必须由本插件裁段,否则模型会照着一段
  // 描述不存在工具的规则去调 team_task_*。
  assert.equal(hiddenCompanionSection({ ...base, groups: { delegation: 'off' } }, 'team:policy'), true)
  // 延迟只改加载方式,规则仍是使用说明:照常注入(与 tool:* / mcp:<server> 同口径)。
  assert.equal(hiddenCompanionSection({ ...base, groups: { delegation: 'defer' } }, 'team:policy'), false)
  // 只关掉部分成员时保留。
  assert.equal(hiddenCompanionSection({ ...base, tools: { team_task_update: 'off' } }, 'team:policy'), false)
  // 组仍开着、但四个成员被逐个关闭 → 整段隐藏。
  assert.equal(hiddenCompanionSection({ ...base, tools: Object.fromEntries(teamTools.map((name) => [name, 'off'])) }, 'team:policy'), true)
  // 工具级 force 能把成员提回:组 OFF 不再无条件裁段(与 effectiveState 一致)。
  assert.equal(hiddenCompanionSection({ ...base, groups: { delegation: 'off' }, tools: { team_task_create: 'force' } }, 'team:policy'), false)
})

test('计划模式两段强绑定 exit_plan_mode：工具终态关闭即撤回声明，延迟不算关闭', () => {
  const base = { groups: {}, servers: {}, tools: {}, sections: {} }
  // plan:policy / plan:status 是事先声明不是约束本身(写类调用的限制在宿主侧),
  // 且上游只在计划模式进入/激活时出正文。绑 exit_plan_mode 后:编排组关掉或工具
  // 单关 → 两段撤回;延迟只改加载方式,照常保留;工具级 force 能在组关时提回。
  for (const name of ['plan:policy', 'plan:status']) {
    assert.equal(hiddenCompanionSection({ ...base, groups: { workflow: 'off' } }, name), true, `${name} 组关应撤回`)
    assert.equal(hiddenCompanionSection({ ...base, tools: { exit_plan_mode: 'off' } }, name), true, `${name} 工具单关应撤回`)
    assert.equal(hiddenCompanionSection({ ...base, groups: { workflow: 'defer' } }, name), false, `${name} 延迟不撤回`)
    assert.equal(hiddenCompanionSection({ ...base, groups: { workflow: 'off' }, tools: { exit_plan_mode: 'force' } }, name), false, `${name} force 应提回`)
    assert.equal(hiddenCompanionSection(base, name), false, `${name} 默认保留(上游按计划状态出空正文)`)
  }
  // 旧状态里残留的 sections 键由 normalizeSections 剪掉(配套段不单独配置),见 state 归一化用例。
})

test('配套段成员表：资源工具 / PTC / cua 按终态，前缀成员按真实工具名', () => {
  const base = { groups: {}, servers: {}, tools: {}, sections: {} }
  // MCP 资源段:正文点名三个共享资源工具,三个都关才移除。
  assert.equal(hiddenCompanionSection({ ...base, groups: { mcp: 'off' } }, 'mcp-resource-servers'), true)
  assert.equal(hiddenCompanionSection({ ...base, tools: { read_mcp_resource: 'off' } }, 'mcp-resource-servers'), false)
  // workspace-mods 会话创建类共享目录段:create/spawn/update 任一开启或延迟都保留,全关才撤回。
  assert.equal(hiddenCompanionSection(base, 'workspace-mods:session-catalog'), false)
  assert.equal(hiddenCompanionSection({ ...base, tools: { session_update: 'off' } }, 'workspace-mods:session-catalog'), false)
  assert.equal(hiddenCompanionSection({ ...base, tools: { session_create: 'off', session_spawn: 'off', session_update: 'defer' } }, 'workspace-mods:session-catalog'), false, '延迟不算隐藏')
  assert.equal(hiddenCompanionSection({ ...base, tools: { session_create: 'off', session_spawn: 'off', session_update: 'off' } }, 'workspace-mods:session-catalog'), true)
  // PTC:run_code 是程序入口,按功能归 other 组;但它同时是宿主保留名——档位关不掉它
  // (effectiveState 早退返回「开启」),所以 other 关掉、甚至把它记成 off/defer,引导段都不撤回:
  // 工具还在请求里,讲它用法的段就不能先没。
  assert.equal(hiddenCompanionSection({ ...base, groups: { other: 'off' } }, 'tools:ptc-only'), false)
  assert.equal(hiddenCompanionSection({ ...base, groups: { other: 'off' } }, 'tools:sdk'), false)
  assert.equal(hiddenCompanionSection({ ...base, tools: { run_code: 'off' } }, 'tools:ptc-only'), false, '保留名关不掉,段也不撤回')
  // cua 族两个名字同落 cua 组:组关闭即两个工具名同时为 OFF，两个 CUA 引导段都撤回。
  assert.equal(hiddenCompanionSection({ ...base, groups: { cua: 'off' } }, 'computer-use:cua-driver-native'), true)
  assert.equal(hiddenCompanionSection({ ...base, groups: { cua: 'off' } }, 'computer-use:dsh-cua'), true)
  assert.equal(hiddenCompanionSection({ ...base, groups: { cua: 'defer' } }, 'computer-use:dsh-cua'), false)
  assert.equal(hiddenCompanionSection({ ...base, tools: { cua: 'off' } }, 'computer-use:cua-driver-native'), false)
  assert.equal(hiddenCompanionSection({ ...base, tools: { cua: 'off' } }, 'computer-use:dsh-cua'), false)
  assert.equal(hiddenCompanionSection({ ...base, tools: { cua: 'off', cua_run_code: 'off' } }, 'computer-use:dsh-cua'), true)
  assert.equal(hiddenCompanionSection({ ...base, tools: { cua: 'off', cua_run_code: 'off' } }, 'computer-use:cua-driver-native'), true)
  // 前缀成员按「可见工具名」判定:拿不到名单(宿主查询面不可用)时保守不裁;拿了名单就按
  // 匹配到的工具判——一个都没匹配上 = 这族工具对当前 agent 整族不可见(被隐藏的工具不进
  // 可见名单),而正文是静态常量、不会自己变空,必须移除。
  assert.equal(hiddenCompanionSection({ ...base, groups: { other: 'off' } }, 'browser-use:stagehand-native'), false, '没有工具名单时不裁')
  assert.equal(hiddenCompanionSection({ ...base, groups: { other: 'off' } }, 'browser-use:stagehand-native', { toolNames: ['stagehand_click'] }), true)
  assert.equal(hiddenCompanionSection({ ...base, groups: { other: 'off' } }, 'browser-use:stagehand-native', { toolNames: ['read'] }), true, '可见名单里没有该族工具 = 整族不可见,同样移除')
  assert.equal(hiddenCompanionSection(base, 'browser-use:stagehand-native', { toolNames: ['stagehand_click'] }), false, '工具开启时保留')
  // 裸 server 名段(内置连接器 linear / notion / tencent-docs 按 server 名注册段,不带 mcp: 前缀):
  // 按宿主 server 名单识别;名单里没有这个段名(认不出 server)时不裁。
  const servers = new Set(['linear'])
  assert.equal(hiddenCompanionSection({ ...base, servers: { linear: 'off' } }, 'linear', { serverNames: servers }), true)
  assert.equal(hiddenCompanionSection(base, 'linear', { serverNames: servers }), false)
  assert.equal(hiddenCompanionSection({ ...base, groups: { mcp: 'off' } }, 'linear', { serverNames: servers }), true)
  assert.equal(hiddenCompanionSection({ ...base, groups: { mcp: 'off' } }, 'linear', { serverNames: new Set() }), false, '认不出 server 时不裁')
  // 前缀段只在命中时才需要枚举工具名,Host 据此避免每个请求都白跑工具表。
  assert.equal(hasPrefixMembers('browser-use:stagehand-native'), true)
  assert.equal(hasPrefixMembers('team:policy'), false)
})

test('配套段名字口径：Host 与 Client 共用一份，面板列成只读行', () => {
  for (const name of [
    'tool:read', 'mcp:demo', 'mcp:demo:tools', 'team:policy',
    'mcp-resource-servers', 'workspace-mods:session-catalog',
    'browser-use:stagehand-native', 'computer-use:cua-driver-native',
    'computer-use:dsh-cua', 'tools:ptc-only', 'tools:sdk', 'plan:policy', 'plan:status',
  ]) {
    assert.equal(isCompanionSectionName(name), true, `${name} 应判为配套段`)
  }
  // 不是配套段的段照旧由面板单独开关:混合内容的交付物段、宿主固定段与未知段不绑工具。
  for (const name of [
    'harness:identity', 'context:file-reference', 'ui:deliverable-file-references',
    'team:identity', '',
  ]) {
    assert.equal(isCompanionSectionName(name), false, `${name} 不应判为配套段`)
  }
})

test('成员展开：前缀成员换成实际工具名，普通成员原样（面板明细用）', () => {
  const names = ['read', 'stagehand_click', 'stagehand_navigate', 'cua', 'mcp__x__y']
  assert.deepEqual(expandCompanionMembers(['cua', 'stagehand_*'], names), ['cua', 'stagehand_click', 'stagehand_navigate'])
  // 前缀一个都没匹配上:不产出模式本身(面板据此显示「未识别到绑定工具」,而不是误报不注入)。
  assert.deepEqual(expandCompanionMembers(['stagehand_*'], ['read']), [])
})

test('延迟占位：保留每个参数的名称与类型，只剥说明与默认值', () => {
  const schema = {
    type: 'object',
    required: ['path'],
    properties: {
      path: { type: 'string', title: 'Path', description: '要读的文件' },
      limit: { type: 'number', description: '最多多少行' },
      enabled: { type: 'boolean', default: true },
    },
  }
  const kept = skeleton(schema)
  assert.deepEqual(Object.keys(kept.properties).sort(), ['enabled', 'limit', 'path'])
  assert.equal(kept.properties.path.title, undefined)
  assert.equal(kept.properties.path.description, undefined)
  assert.equal(kept.properties.limit.type, 'number')
  assert.equal(kept.properties.enabled.type, 'boolean')
  assert.equal(kept.properties.enabled.default, undefined)
  assert.deepEqual(kept.required, ['path'])
})

test('摘要优先级：server 手写 > 组手写 > 描述首句 > 工具名', () => {
  const p = profile({ summaries: { github: 'GitHub 操作', mcp: '组摘要' } })
  assert.equal(summaryFor(p, 'mcp__github__list', '原文。后半句。'), 'GitHub 操作')
  assert.equal(summaryFor(p, 'mcp__gitlab__list', '原文。后半句。'), '组摘要')
  assert.equal(summaryFor(profile(), 'read', '读取文件。别的描述。'), '读取文件。')
  assert.equal(summaryFor(profile(), 'read', ''), 'read')
})

test('描述首句:预算内整句保留,中英文按 token 同一额度', () => {
  // 超过 60 个字符、但只有约 27 token:按字符截会把它切成「glob patt…」。
  const english = 'Find files, not directories, whose paths match a glob pattern, including hidden and ignored files.'
  assert.equal(firstSentence(english), english)
  assert.equal(summaryFor(profile(), 'glob', english), english)
  // 预算是上限不是目标:首句短就只取首句,不往后多带。
  assert.equal(firstSentence('读取文件。别的描述。'), '读取文件。')
  assert.equal(firstSentence('  \n '), '')
})

test('描述首句:超预算在子句边界回退,不带逗号,省略号计入预算', () => {
  const sentence = `说明这个工具做什么，${'再讲清楚适用的范围与前提条件，'.repeat(20)}最后收尾。后半句不该出现。`
  const summary = firstSentence(sentence)
  assert.ok(summary.endsWith('前提条件…'), summary)
  assert.ok(!summary.includes('后半句'))
  assert.ok(estimateTokens(summary) <= SUMMARY_TOKEN_BUDGET)
})

test('描述首句:没有子句边界时退到词边界,不切断单词', () => {
  const words = Array.from({ length: 80 }, (_, index) => `word${index}`).join(' ')
  const summary = firstSentence(`${words}.`)
  const head = summary.slice(0, -1)
  assert.ok(summary.endsWith('…'))
  // 截点后面紧跟空白:没有单词被切掉一半。
  assert.ok(`${words}.`.startsWith(`${head} word`), summary)
  assert.ok(!/[，；、,;\s]$/.test(head))
  assert.ok(estimateTokens(summary) <= SUMMARY_TOKEN_BUDGET)
})

test('描述首句:完全没有边界时才硬截,结果仍不超预算', () => {
  const summary = firstSentence(`${'汉'.repeat(200)}。`)
  assert.match(summary, /^汉+…$/)
  assert.ok(estimateTokens(summary) <= SUMMARY_TOKEN_BUDGET)
})

test('占位定义带延迟标记，参数保留类型', () => {
  const placeholder = placehold(
    { name: 'read', parameters: { type: 'object', required: ['path'], properties: { path: { type: 'string' }, limit: { type: 'number' } } } },
    '读取文件',
  )
  assert.equal(placeholder.name, 'read')
  assert.match(placeholder.description, /^【延迟】/)
  assert.deepEqual(Object.keys(placeholder.parameters.properties).sort(), ['limit', 'path'])
  assert.equal(placeholder.parameters.properties.limit.type, 'number')
})

test('延迟值不值得:省下的必须超过【延迟】标记成本', () => {
  // 小工具(一句话描述 + 无参数说明)的占位反而更长:套上标记是净亏,不该延迟。
  const tiny = { name: 'job_list', description: 'List your background jobs (running and finished).', parameters: { type: 'object', properties: {} } }
  assert.ok(deferSaving(tiny, firstSentence(tiny.description)) < 0)
  assert.equal(worthDeferring(tiny, firstSentence(tiny.description)), false)

  // 带第二句描述与参数说明的工具:省出的 token 远超标记成本。
  const big = {
    name: 'plugin_manager',
    description: '列出插件或切换它们的启用状态。第二句与参数说明不该进占位。',
    parameters: { type: 'object', properties: { target: { type: 'string', description: '组合包名或 include:<行 id>，插件行与组合包分别用各自的入口。' } } },
  }
  assert.ok(deferSaving(big, firstSentence(big.description)) > DEFERRED_MARKER_TOKENS)
  assert.equal(worthDeferring(big, firstSentence(big.description)), true)
  // 手写摘要也要计入:摘要越长,能省的越少(判据带的是实际要写进占位的那份摘要)。
  assert.ok(deferSaving(tiny, '很长的一段手写摘要，'.repeat(20)) < deferSaving(tiny, firstSentence(tiny.description)))
})

test('状态归一化：版本不符整份作废，重复 id 去掉，坏引用回落', () => {
  const base = defaultState()
  assert.equal(base.lastUsedId, 'none')
  assert.deepEqual(base.lastUsedByWorkspace, {})
  assert.ok(base.profiles.length > 0)

  assert.deepEqual(normalizeState({ version: 1, profiles: [{ id: 'x' }] }), base)

  const normalized = normalizeState({
    version: 2,
    lastUsedId: 'ghost',
    profiles: [
      { id: 'a', name: 'A' },
      { id: 'a', name: '重复' },
      { id: 'Bad Id', name: '非法 id' },
    ],
    sessions: { s1: 'a', s2: 'ghost' },
  })
  assert.deepEqual(normalized.profiles.map((p) => p.id), ['a', 'profile-3'])
  assert.deepEqual(normalized.sessions, { s1: 'a' })
  assert.equal(normalized.lastUsedId, 'none')
  // 新字段缺省=全注入；旧 runtimeContext/workingDirectory/环境事实一次性迁成逐项 false。
  assert.deepEqual(normalized.profiles[0].contexts, {})
  const legacy = normalizeState({
    version: 2,
    profiles: [{ id: 'a', runtimeContext: false, workingDirectory: false }],
    baseline: { environmentFacts: false },
  }).profiles[0]
  assert.equal(legacy.contexts['working-directory:current'], false)
  assert.equal(legacy.contexts['sandbox:policy'], false)
  assert.equal(legacy.contexts['session-context-config:environment'], false)
  assert.equal(legacy.contexts['harness:source'], false)
  const wdOnly = normalizeState({ version: 2, profiles: [{ id: 'a', workingDirectory: false }] }).profiles[0]
  assert.deepEqual(wdOnly.contexts, { 'working-directory:current': false })
  // contexts 一旦存在就是新模型；旧字段和旧全局环境事实开关都不再参与。
  const explicit = normalizeState({
    version: 2,
    profiles: [{ id: 'a', contexts: { 'sandbox:policy': false, 'approval:policy': true } }],
    baseline: { environmentFacts: false },
  }).profiles[0]
  assert.deepEqual(explicit.contexts, { 'sandbox:policy': false })
  // channels 是「kind -> 决策」:off=拦截、on=放行。落盘的 on 表示「这个 kind 已经
  // 决策过」——新类型默认拦截只处理没有键的新类型,所以放行也要显式记下来。
  // 其它取值(例如误写的 defer)读入即丢,不当成任何一种决策。
  const channels = normalizeState({
    version: 4,
    profiles: [{ id: 'a', channels: { timeContext: 'off', 'third-party-kind': 'off', allowed: 'on', broken: 'defer' } }],
  }).profiles[0]
  assert.deepEqual(channels.channels, { timeContext: 'off', 'third-party-kind': 'off', allowed: 'on' })
  // 新类型默认拦截:只认显式 true,缺失与坏值一律落回 false(放行)。
  const blockFlags = normalizeState({
    version: 4,
    profiles: [
      { id: 'a', autoBlockNewChannels: true },
      { id: 'b', autoBlockNewChannels: 'yes' },
      { id: 'c' },
    ],
  }).profiles
  assert.deepEqual(blockFlags.map((item) => item.autoBlockNewChannels), [true, false, false])
  // tool_search 由插件自动管理,旧状态里的键读入即剪掉。
  const cleaned = normalizeState({
    version: 4,
    profiles: [{ id: 'a', tools: { tool_search: 'off', read: 'off' } }],
  }).profiles[0]
  assert.deepEqual(cleaned.tools, { read: 'off' })
  // 配套段(tool:* / mcp:<server> / team:policy)不进 sections 通配表:它们的出现与否
  // 只看来源状态,旧状态里的残留读入即剪掉,面板只读列出、不提供开关。
  const prunedSections = normalizeState({
    version: 4,
    profiles: [{ id: 'a', sections: { 'harness:identity': false, 'tool:read': false, 'mcp:demo': false, 'team:policy': false } }],
  }).profiles[0]
  assert.deepEqual(prunedSections.sections, { 'harness:identity': false })
  // 旧字段 dedupeSkillInjection=true 语义相反，读入迁成 injectDuplicateSkills=false。
  const legacyDedupe = normalizeState({
    version: 4,
    profiles: [{ id: 'a', dedupeSkillInjection: true }, { id: 'b' }],
  }).profiles
  assert.equal(legacyDedupe[0].injectDuplicateSkills, false)
  assert.equal(legacyDedupe[1].injectDuplicateSkills, true)
  // 旧顶层 baseline 只在档位缺 baseline 时复制进来，已有档位值保留。
  const offBaseline = { contract: false, requestDiscipline: false, toolOutputDiscipline: false, contextBudget: false, cardReceipt: false, untrustedFiles: false, custom: false, customText: '' }
  const customBaseline = { ...offBaseline, contract: true, customText: 'x' }
  const baselineMigrated = normalizeState({
    version: 4,
    baseline: offBaseline,
    profiles: [{ id: 'a' }, { id: 'b', baseline: customBaseline }],
  })
  assert.deepEqual(baselineMigrated.profiles[0].baseline, offBaseline)
  assert.deepEqual(baselineMigrated.profiles[1].baseline, customBaseline)
})

test('工作区默认档位：按会话 cwd 记录/读取，不回落其它工作区的 lastUsedId', () => {
  const state = defaultState()
  assert.deepEqual(state.lastUsedByWorkspace, {})
  recordLastUsed(state, 'D:/work/zen', 'full')
  assert.equal(lastUsedFor(state, 'D:/work/zen'), 'full')
  assert.equal(state.lastUsedId, 'full')
  // 同一路径的不同写法归一到一个键(Windows 分隔符/大小写都不敏感)。
  if (process.platform === 'win32') {
    assert.equal(workspaceKey('D:/work/zen'), workspaceKey('D:\\WORK\\zen'))
    assert.equal(lastUsedFor(state, 'D:\\WORK\\zen'), 'full')
  }
  // 没有记录的工作区按「不处理」,不把别的工作区的选择带过来。
  assert.equal(lastUsedFor(state, 'D:/work/other'), 'none')
  // 拿不到 cwd 时才回落全局 lastUsedId(旧行为),key 相关函数也都不炸。
  assert.equal(lastUsedFor(state, undefined), 'full')
  assert.equal(lastUsedFor(state, ''), 'full')
  assert.equal(workspaceKey(''), null)
})

// 面板的「左移 / 右移」只交换草稿里的数组顺序,落盘靠的就是这条:归一化必须原样保留
// profiles 的顺序(补 id、去重都不能重排),否则页签顺序保存后会被打回。
test('状态归一化：profiles 数组顺序原样保留（页签左右移动靠它落盘）', () => {
  const normalized = normalizeState({
    version: 4,
    profiles: [{ id: 'c', name: 'C' }, { id: 'a', name: 'A' }, { id: 'b', name: 'B' }],
  })
  assert.deepEqual(normalized.profiles.map((item) => item.name), ['C', 'A', 'B'])
})

test('状态归一化：工作区默认档位只留有效引用，超出上限淘汰最旧', () => {
  const normalized = normalizeState({
    version: 4,
    profiles: [{ id: 'a', name: 'A' }],
    lastUsedByWorkspace: {
      [workspaceKey('D:/work/a')]: 'a',
      [workspaceKey('D:/work/b')]: 'ghost',
      '': 'a',
      [workspaceKey('D:/work/c')]: 'none',
    },
  })
  assert.deepEqual(normalized.lastUsedByWorkspace, {
    [workspaceKey('D:/work/a')]: 'a',
    [workspaceKey('D:/work/c')]: 'none',
  })
  // 旧状态没有该字段:空映射(新会话按「不处理」起步),不拿 lastUsedId 冒充每工作区记录。
  assert.deepEqual(normalizeState({ version: 4, profiles: [{ id: 'a' }] }).lastUsedByWorkspace, {})
  // 有界:超出上限的最旧条目读入时淘汰。
  const many = {}
  for (let index = 0; index < WORKSPACES_LIMIT + 2; index += 1) many[`D:/work/${index}`] = 'a'
  const bounded = normalizeState({ version: 4, profiles: [{ id: 'a' }], lastUsedByWorkspace: many })
  assert.equal(Object.keys(bounded.lastUsedByWorkspace).length, WORKSPACES_LIMIT)
  assert.equal(bounded.lastUsedByWorkspace['D:/work/0'], undefined)
  assert.equal(bounded.lastUsedByWorkspace['D:/work/1'], undefined)
})

test('sessions 有界保留：重复写入移到最新端，超限淘汰最旧', () => {
  const state = defaultState()
  for (let index = 0; index < SESSIONS_LIMIT; index += 1) recordSession(state, `session-${index}`, 'none')
  assert.equal(Object.keys(state.sessions).length, SESSIONS_LIMIT)
  assert.equal(state.sessions['session-0'], 'none')
  // 第一条超限写入淘汰最旧的 session-0。
  recordSession(state, 'session-new', 'none')
  assert.equal(Object.keys(state.sessions).length, SESSIONS_LIMIT)
  assert.equal(state.sessions['session-0'], undefined)
  assert.equal(state.sessions['session-1'], 'none')
  // 已有条目重复写入移到最新端：下一条淘汰的是 session-2 而不是它。
  recordSession(state, 'session-1', 'none')
  recordSession(state, 'session-newer', 'none')
  assert.equal(state.sessions['session-1'], 'none')
  assert.equal(state.sessions['session-2'], undefined)
})

test('normalizeState：超限的旧 sessions 读入时收缩到上限（淘汰最旧）', () => {
  const sessions = {}
  for (let index = 0; index < SESSIONS_LIMIT + 3; index += 1) sessions[`session-${index}`] = 'none'
  const normalized = normalizeState({ version: 4, profiles: [{ id: 'a', name: 'A' }], sessions })
  assert.equal(Object.keys(normalized.sessions).length, SESSIONS_LIMIT)
  assert.equal(normalized.sessions['session-0'], undefined)
  assert.equal(normalized.sessions['session-2'], undefined)
  assert.equal(normalized.sessions['session-3'], 'none')
})
