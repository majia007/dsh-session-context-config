/**
 * 插件内置预设的契约：
 * - 六个模板（full / standard / balanced / lite / zen / chat）只在首次安装与新建下拉里用；
 * - 它们是插件通用预设，不是用户当前配置的副本；旧状态迁移只做结构转换；
 * - full / standard / balanced 直接加载核心工具，其余按需延迟，附加规则与行为增强全开；
 * - web_search / web_fetch 在 MCP 未关闭的档位（full / standard / balanced / lite）延迟；
 * - balanced / lite / zen 关闭子代理上下文；Lite 开启环境事实并保留 skill 入口；
 * - Zen 不默认注入可经命令行获取的环境信息，保留交付物链接规则段并默认拦截新注入类型；
 * - sandbox:policy / approval:policy 除 Chat 外全部保留（动态策略说明，命令行取不到）。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { DEFAULT_PROFILES, DEFER, FORCE, LITE_PROMPT, OFF, ON } from '../src/host/constants.ts'
import { normalizeState } from '../src/host/state.ts'
import { effectiveState, groupOf } from '../src/host/tools.ts'

function profileById(id) {
  const profile = DEFAULT_PROFILES.find((entry) => entry.id === id)
  assert.ok(profile, `缺少内置预设 ${id}`)
  return profile
}

test('默认预设：六档 id、顺序与英文名稳定', () => {
  assert.deepEqual(DEFAULT_PROFILES.map((profile) => profile.id), ['full', 'standard', 'balanced', 'lite', 'zen', 'chat'])
  assert.deepEqual(DEFAULT_PROFILES.map((profile) => profile.name), ['Full', 'Standard', 'Balanced', 'Lite', 'Zen', 'Chat'])
})

test('默认预设：full / standard / balanced 沿用部署人设，附加规则与行为增强全开', () => {
  for (const id of ['full', 'standard', 'balanced']) {
    const profile = profileById(id)
    assert.deepEqual(profile.prompt.prefix, { enabled: true, override: false, text: '' })
    assert.deepEqual(profile.prompt.suffix, { enabled: true, override: false, text: '' })
    assert.equal(profile.injectDuplicateSkills, false, `${id} 开启技能注入去重`)
    assert.equal(profile.injectedFirst, true, `${id} 注入消息前置`)
    assert.equal(profile.dedupeSkillToolResults, true, `${id} skill 结果去重`)
    assert.equal(profile.dedupeReadInstructions, true, `${id} 已读工作区指令去重`)
    assert.equal(profile.autoContinueOnMaxTokens, true, `${id} 截断续轮`)
    assert.equal(profile.repairToolArgumentQuotes, true, `${id} 工具参数引号错位修复`)
    assert.equal(profile.autoBlockNewChannels, false, `${id} 不默认拦截新类型`)
    assert.equal(profile.windowsPathNote, true, `${id} 追加 Windows 路径说明`)
    assert.equal(profile.askUserTimeout, -1, `${id} 不设问询超时`)
    assert.deepEqual(profile.baseline, {
      contract: true,
      requestDiscipline: true,
      toolOutputDiscipline: true,
      contextBudget: true,
      cardReceipt: true,
      untrustedFiles: true,
      custom: true,
      customText: '用户爱你, 你也爱用户. 要好好工作哦',
    })
  }
})

test('默认预设：full / standard / balanced 工具面按能力递减', () => {
  const full = profileById('full')
  const standard = profileById('standard')
  const balanced = profileById('balanced')
  for (const id of ['full', 'standard', 'balanced']) {
    const profile = profileById(id)
    for (const name of ['read', 'write', 'edit', 'read_image', 'apply_patch', 'grep', 'glob', 'skill', 'working_directory']) {
      assert.equal(effectiveState(profile, name), ON, `${id} 的 ${name} 直接可见`)
    }
    for (const name of ['web_search', 'web_fetch', 'pwsh', 'ask_user_question', 'todo_write', 'present', 'get_goal', 'create_goal', 'update_goal', 'mcp_connector_demo', 'session_recall']) {
      assert.equal(effectiveState(profile, name), DEFER, `${id} 的 ${name} 延迟`)
    }
    assert.equal(profile.tools.web_search, DEFER, `${id} 显式延迟 web_search`)
    assert.equal(profile.tools.web_fetch, DEFER, `${id} 显式延迟 web_fetch`)
    assert.equal(effectiveState(profile, 'run_code'), ON, '保留名恒开启')
  }
  assert.equal(full.groups.delegation, DEFER)
  assert.equal(effectiveState(full, 'exit_plan_mode'), DEFER)
  assert.equal(standard.groups.delegation, DEFER)
  assert.equal(effectiveState(standard, 'subagent'), DEFER)
  assert.equal(effectiveState(standard, 'exit_plan_mode'), DEFER)
  assert.equal(effectiveState(standard, 'plugin_manager'), OFF)
  assert.equal(effectiveState(standard, 'schedule_create'), OFF)
  assert.equal(effectiveState(standard, 'cua'), DEFER)
  assert.equal(effectiveState(balanced, 'subagent'), OFF)
  assert.equal(effectiveState(balanced, 'send_message'), OFF)
  assert.equal(effectiveState(balanced, 'exit_plan_mode'), OFF)
  assert.equal(effectiveState(balanced, 'cua'), DEFER)
  assert.equal(effectiveState(balanced, 'plugin_manager'), OFF)
  assert.equal(effectiveState(balanced, 'schedule_create'), OFF)
  // Balanced 比 Standard 多关子代理身份与深度上下文，其余核心面相同。
  assert.equal(standard.contexts['subagent:identity'], undefined)
  assert.equal(balanced.contexts['subagent:identity'], false)
  assert.equal(balanced.contexts['tool:subagent:depth'], false)
  assert.equal(balanced.contexts['tool:subagent_fork:depth'], false)
})

test('默认预设：Lite 保留 skill 入口、Web 延迟并开启环境事实', () => {
  const lite = profileById('lite')
  for (const name of ['read', 'write', 'edit', 'read_image', 'apply_patch', 'grep', 'glob', 'skill']) {
    assert.equal(effectiveState(lite, name), ON, `${name} 直接可见`)
  }
  for (const name of ['web_search', 'web_fetch', 'pwsh', 'ask_user_question', 'present', 'get_goal', 'update_goal', 'mcp_connector_demo', 'session_recall']) {
    assert.equal(effectiveState(lite, name), DEFER, `${name} 延迟`)
  }
  for (const name of ['create_goal', 'todo_write', 'subagent', 'exit_plan_mode', 'cua', 'plugin_manager', 'working_directory']) {
    assert.equal(effectiveState(lite, name), OFF, `${name} 关闭`)
  }
  assert.equal(lite.groups.skill, DEFER)
  assert.equal(lite.tools.skill, FORCE)
  assert.equal(lite.tools.web_search, DEFER)
  assert.equal(lite.tools.web_fetch, DEFER)
  assert.equal(lite.contexts['session-context-config:environment'], undefined, 'Lite 开启环境事实')
  assert.equal(lite.contexts['sandbox:policy'], undefined, 'Lite 保留沙箱说明')
  assert.equal(lite.contexts['approval:policy'], undefined, 'Lite 保留审批说明')
  assert.deepEqual(lite.prompt.prefix, { enabled: true, override: true, text: LITE_PROMPT })
  assert.deepEqual(lite.prompt.suffix, { enabled: false, override: false, text: '' })
  assert.equal(lite.baseline.contract, false)
  assert.equal(lite.baseline.custom, false)
  assert.equal(lite.injectDuplicateSkills, false)
  assert.equal(lite.autoBlockNewChannels, false)
  assert.equal(lite.repairToolArgumentQuotes, true, 'Lite 开启工具参数引号错位修复')
  assert.equal(lite.askUserTimeout, -1)
  assert.equal(lite.channels['skill-catalog'], ON)
})

test('默认预设：Zen 关闭环境信息与其余工具组，保留交付物链接规则', () => {
  const zen = profileById('zen')
  for (const name of ['read', 'write', 'edit', 'read_image', 'apply_patch', 'grep', 'glob']) {
    assert.equal(effectiveState(zen, name), ON, `${name} 直接可见`)
  }
  for (const name of ['pwsh', 'ask_user_question', 'present', 'get_goal']) {
    assert.equal(effectiveState(zen, name), DEFER, `${name} 延迟`)
  }
  for (const name of ['skill', 'web_search', 'web_fetch', 'create_goal', 'todo_write', 'subagent', 'exit_plan_mode', 'mcp_connector_demo', 'session_recall', 'cua', 'plugin_manager', 'working_directory']) {
    assert.equal(effectiveState(zen, name), OFF, `${name} 关闭`)
  }
  assert.equal(zen.groups.skill, OFF)
  assert.equal(zen.groups.mcp, OFF)
  assert.equal(zen.contexts['session-context-config:environment'], false, 'Zen 不注入命令行可取的环境事实')
  assert.equal(zen.contexts['sandbox:policy'], undefined, 'Zen 保留沙箱说明')
  assert.equal(zen.contexts['approval:policy'], undefined, 'Zen 保留审批说明')
  assert.equal(zen.contexts['workspace-sidebar:profiles'], false)
  assert.equal(zen.contexts['workspace-mods:subagent-identity'], false)
  assert.equal(zen.contexts['workspace-mods:subagent-profile'], false)
  assert.equal(zen.sections['ui:deliverable-file-references'], undefined, 'Zen 保留交付物链接格式段')
  assert.equal(zen.channels.workspaceInstructions, OFF)
  assert.equal(zen.channels['skill-catalog'], OFF)
  assert.equal(zen.channels['runtime-context'], ON)
  assert.equal(zen.channels['workspace-sidebar-instructions'], OFF)
  assert.equal(zen.autoBlockNewChannels, true, 'Zen 默认拦截新发现的注入类型')
  assert.deepEqual(zen.prompt.prefix, { enabled: true, override: true, text: LITE_PROMPT })
  assert.equal(zen.baseline.contract, false)
})

test('默认预设：Chat 全关（仅宿主保留名 run_code 及其引导段关不掉）', () => {
  const chat = profileById('chat')
  assert.deepEqual(chat.prompt.prefix, { enabled: false, override: false, text: '' })
  assert.deepEqual(chat.prompt.suffix, { enabled: false, override: false, text: '' })
  for (const group of ['files', 'search', 'terminal', 'interaction', 'skill', 'delegation', 'workflow', 'goal', 'schedule', 'mcp', 'platform', 'devtools', 'cua', 'other']) {
    assert.equal(chat.groups[group], OFF, `${group} 关闭`)
  }
  assert.equal(effectiveState(chat, 'run_code'), ON, '保留名关不掉')
  assert.equal(effectiveState(chat, 'read'), OFF)
  for (const name of ['sandbox:policy', 'approval:policy', 'working-directory:current', 'session-context-config:environment', 'subagent:identity', 'tool:subagent:depth', 'tool:subagent_fork:depth', 'harness:source', 'app:web-surface']) {
    assert.equal(chat.contexts[name], false, `${name} 关闭`)
  }
  assert.equal(chat.sections['ui:deliverable-file-references'], false)
  assert.equal(chat.channels.workspaceInstructions, OFF)
  assert.equal(chat.channels.timeContext, OFF)
  assert.equal(chat.channels['runtime-context'], OFF)
  assert.equal(chat.channels['skill-catalog'], OFF)
  assert.equal(chat.channels['model-selection'], OFF)
  assert.equal(chat.autoBlockNewChannels, true)
  assert.equal(chat.baseline.contract, false)
  assert.equal(chat.repairToolArgumentQuotes, false)
  assert.equal(chat.askUserTimeout, undefined)
})

test('默认预设：非 Chat 档位保留动态沙箱/审批策略说明，统一关 harness/source 与 web-surface 段', () => {
  for (const id of ['full', 'standard', 'balanced', 'lite', 'zen']) {
    const profile = profileById(id)
    assert.equal(profile.contexts['sandbox:policy'], undefined, `${id} 保留沙箱策略`)
    assert.equal(profile.contexts['approval:policy'], undefined, `${id} 保留审批策略`)
    assert.equal(profile.contexts['harness:source'], false)
    assert.equal(profile.contexts['app:web-surface'], false)
    assert.equal(profile.sections['harness:source'], false)
    assert.equal(profile.sections['app:web-surface'], false)
  }
})

test('默认预设：Lite / Zen 提示词只保留宿主提示词未覆盖的规则', () => {
  assert.ok(LITE_PROMPT.startsWith('You are a coding agent powered by the {{model}} model.\n\n<rules>\n'))
  assert.match(LITE_PROMPT, /Use the \{\{shell\}\} tool to list directories and run commands; never enumerate files or search file contents with it/)
  assert.match(LITE_PROMPT, /Be concise in your responses/)
  assert.match(LITE_PROMPT, /Run long-running commands, services, and daemons as background jobs/)
  // glob/grep/edit/write 与文件路径格式由宿主 tool:* 引导段和 ui:deliverable-file-references 覆盖,不再复述;
  // 宿主 guidance 只点名 Unix 等价物,Windows 的 shell 命令由 shell 规则兜住。
  assert.doesNotMatch(LITE_PROMPT, /glob tool|grep tool|Use edit for small changes|Give the path when/)
  // 工具用法归各自的 description / 参数说明,提示词不抄第二份;不写 <tools> 清单。
  assert.doesNotMatch(LITE_PROMPT, /old_string|replace_all|read_image|<tools>/)
  for (const id of ['lite', 'zen']) {
    assert.equal(profileById(id).prompt.prefix.text, LITE_PROMPT)
    assert.equal(profileById(id).prompt.suffix.enabled, false)
  }
})

test('默认预设：CUA 独立成组，PTC 入口保留名恒开启（档位关不掉）', () => {
  assert.equal(groupOf('run_code'), 'other')
  assert.equal(groupOf('cua_run_code'), 'cua')
  assert.equal(groupOf('cua'), 'cua')
  assert.equal(groupOf('web_search'), 'skill')
  assert.equal(groupOf('web_fetch'), 'skill')
  for (const id of ['full', 'standard', 'balanced', 'lite', 'zen', 'chat']) {
    assert.equal(effectiveState(profileById(id), 'run_code'), ON, `${id} 的 run_code 恒开启`)
  }
  // 有 MCP 的档位延迟内置 Web 搜索/抓取；Zen / Chat 的 MCP 关闭。
  for (const id of ['full', 'standard', 'balanced', 'lite']) {
    assert.equal(effectiveState(profileById(id), 'web_search'), DEFER, `${id} 的 web_search 延迟`)
    assert.equal(effectiveState(profileById(id), 'web_fetch'), DEFER, `${id} 的 web_fetch 延迟`)
  }
  for (const id of ['zen', 'chat']) {
    assert.equal(effectiveState(profileById(id), 'web_search'), OFF, `${id} 的 web_search 关闭`)
    assert.equal(effectiveState(profileById(id), 'web_fetch'), OFF, `${id} 的 web_fetch 关闭`)
  }
  // cua 族：full / standard / balanced 延迟；Lite / Zen / Chat 关闭。
  for (const id of ['full', 'standard', 'balanced']) {
    assert.equal(effectiveState(profileById(id), 'cua'), DEFER, `${id} 的 cua 延迟`)
    assert.equal(effectiveState(profileById(id), 'cua_run_code'), DEFER, `${id} 的 cua_run_code 延迟`)
  }
  for (const id of ['lite', 'zen', 'chat']) {
    assert.equal(effectiveState(profileById(id), 'cua'), OFF, `${id} 的 cua 关闭`)
    assert.equal(effectiveState(profileById(id), 'cua_run_code'), OFF, `${id} 的 cua_run_code 关闭`)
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

test('默认预设：只有 Zen / Chat 默认拦截新发现的注入类型', () => {
  for (const id of ['full', 'standard', 'balanced', 'lite']) {
    assert.equal(profileById(id).autoBlockNewChannels, false, `${id} 默认不拦截新类型`)
  }
  for (const id of ['zen', 'chat']) {
    assert.equal(profileById(id).autoBlockNewChannels, true, `${id} 默认拦截新类型`)
  }
})

test('默认预设：Windows 路径说明子开关默认开启', () => {
  for (const id of ['full', 'standard', 'balanced', 'lite', 'zen', 'chat']) {
    assert.equal(profileById(id).windowsPathNote, true, `${id} 默认追加 Windows 路径说明`)
  }
})

test('默认预设：行为改写开关按档位取值，不统一置否', () => {
  for (const id of ['lite', 'zen']) {
    const profile = profileById(id)
    assert.equal(profile.injectedFirst, true, `${id} 前置注入消息`)
    assert.equal(profile.dedupeReadInstructions, true, `${id} 跳过已读工作区指令`)
    assert.equal(profile.autoContinueOnMaxTokens, true, `${id} 截断后自动续轮`)
    assert.equal(profile.repairToolArgumentQuotes, true, `${id} 工具参数引号错位修复`)
    assert.equal(profile.askUserTimeout, -1, `${id} 不设问询超时`)
  }
  assert.equal(profileById('lite').dedupeSkillToolResults, true)
  assert.equal(profileById('zen').dedupeSkillToolResults, true)
  // Chat 全关后保持宿主默认行为。
  const chat = profileById('chat')
  assert.equal(chat.injectedFirst, false)
  assert.equal(chat.dedupeSkillToolResults, false)
  assert.equal(chat.dedupeReadInstructions, false)
  assert.equal(chat.repairToolArgumentQuotes, false)
  assert.equal(chat.askUserTimeout, undefined)
})

test('子代理继承只接受显式开启，旧配置与内置预设保持关闭', () => {
  for (const profile of DEFAULT_PROFILES) assert.equal(profile.inheritSubagents, false)
  const { profiles } = normalizeState({
    version: 6,
    profiles: [
      { id: 'old' },
      { id: 'bad', inheritSubagents: 'true' },
      { id: 'on', inheritSubagents: true },
    ],
  })
  assert.deepEqual(profiles.map((profile) => profile.inheritSubagents), [false, false, true])
})
