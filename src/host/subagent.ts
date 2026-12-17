import { FORCE, type ContextProfile } from './constants.ts'

// 只保留宿主已提供的协议工具，不在子代理作用域补注册任何能力。
const protocolTools = [
  'structured_output', 'send_message', 'list_agents',
  'team_task_create', 'team_task_list', 'team_task_get', 'team_task_update',
]

/** 工具计划、动态刷新和提示词过滤共用同一个子代理视图。 */
export function childProfile(source: ContextProfile): ContextProfile {
  const tools = { ...source.tools }
  const sections = { ...source.sections }
  const contexts = { ...source.contexts }
  for (const name of protocolTools) {
    tools[name] = FORCE
    delete sections['tool:' + name]
  }
  for (const name of ['harness:identity', 'team:policy', 'subagent:identity', 'subagent:delegation']) {
    delete sections[name]
  }
  for (const name of ['subagent:identity', 'subagent:delegation', 'tool:subagent:depth',
    'tool:subagent_fork:depth', 'sandbox:policy', 'approval:policy']) {
    delete contexts[name]
  }
  // 白名单以外的运行期通知可能承载协作状态。运行时快照整体保留，在装配时逐项裁剪。
  const channels: Record<string, string> = {}
  for (const name of ['workspaceInstructions', 'timeContext', 'skill-catalog']) {
    if (source.channels[name]) channels[name] = source.channels[name]
  }
  const persona = { enabled: true, override: false, text: '' }
  return {
    ...source, tools, sections, contexts, channels,
    prompt: { prefix: persona, suffix: persona },
    autoContinueOnMaxTokens: false, autoBlockNewChannels: false, askUserTimeout: undefined,
  }
}
