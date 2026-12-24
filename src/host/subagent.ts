import { FORCE, type ContextProfile } from './constants.ts'

/**
 * 仅在自动继承路径保留的协议工具（不注册新能力，也不写入全局 RESERVED_TOOL_NAMES）。
 * wait_agent 供任意子代理等待协作消息/steering（TEAM_POLICY 亦显式依赖）；
 * interrupt_agent 仅用于中断自身后代，协作开时本就可用，不强行暴露给叶子子代理。
 */
const PROTOCOL_TOOLS = [
  'structured_output',
  'send_message',
  'list_agents',
  'wait_agent',
  'team_task_create',
  'team_task_list',
  'team_task_get',
  'team_task_update',
] as const

const PROTECTED_SECTIONS = [
  'harness:identity',
  'team:policy',
  'subagent:identity',
  'subagent:delegation',
] as const

const PROTECTED_CONTEXTS = [
  'subagent:identity',
  'subagent:delegation',
  'tool:subagent:depth',
  'tool:subagent_fork:depth',
  'sandbox:policy',
  'approval:policy',
  'workspace-mods:subagent-identity',
  'workspace-mods:subagent-profile',
] as const

/**
 * 仅允许继承这四类消息通道；其余运行期通知可能承载协作或状态同步。
 * skill-catalog 在 skill 工具被关后宿主仍会注入；workspace-sidebar-instructions
 * 与 agent-instructions 同属工作区 AGENTS.md 通道。
 */
const INHERITABLE_CHANNELS = [
  'workspaceInstructions',
  'timeContext',
  'skill-catalog',
  'workspace-sidebar-instructions',
] as const

const DEPTH_CONTEXT_PATTERN = /^tool:.*:depth$/

/**
 * 从根档位派生未指派子代理使用的视图：单一事实源，工具计划、动态刷新、
 * 提示词装配、通道过滤、参数引号修复与附加规则都共用同一份 effective。
 */
export function childProfile(source: ContextProfile): ContextProfile {
  const tools = { ...source.tools }
  const sections = { ...source.sections }
  const contexts = { ...source.contexts }
  for (const name of PROTOCOL_TOOLS) {
    tools[name] = FORCE
    delete sections['tool:' + name]
  }
  for (const name of PROTECTED_SECTIONS) delete sections[name]
  for (const name of PROTECTED_CONTEXTS) delete contexts[name]
  for (const name of Object.keys(contexts)) {
    if (DEPTH_CONTEXT_PATTERN.test(name)) delete contexts[name]
  }
  const channels: Record<string, string> = {}
  for (const name of INHERITABLE_CHANNELS) {
    const value = source.channels[name]
    if (value) channels[name] = value
  }
  const persona = { enabled: true, override: false, text: '' }
  return {
    ...source,
    tools,
    sections,
    contexts,
    channels,
    prompt: { prefix: persona, suffix: persona },
    autoContinueOnMaxTokens: false,
    autoBlockNewChannels: false,
    askUserTimeout: undefined,
    askUserTimeoutMode: undefined,
  }
}
