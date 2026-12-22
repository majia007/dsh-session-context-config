/**
 * 工具引导段（`tool:*`）与档位组的映射：section 名不一定等于工具名。
 *
 * 宿主把 `jobs` / `goal` / `schedule` 这类「一族工具」的引导注册成一个段，段名不是
 * 单个工具名，不能直接拿 `effectiveState(profile, sectionName)` 判断。Host 与
 * Client 各有一份解析（Host `host/tools.ts` 的 effectiveState、Client
 * `client/state/resolve.ts` 的 effective），但**组归属表必须共用同一份**，否则
 * 面板显示的行与真实装配会不一致。
 *
 * 表里只放别名；其余 `tool:<name>` 直接用工具名，组归属由 `groupOf` / 工具目录给出。
 */
export const TOOL_GUIDE_GROUPS: Record<string, string> = {
  jobs: 'terminal',
  goal: 'goal',
  schedule: 'schedule',
  'session-query': 'search',
  session_query: 'search',
}

/**
 * 复合工具引导段对应的真实工具名。所有成员都被隐藏时整段隐藏；只要还有一个
 * 成员开启/延迟，引导就保留（它描述的是这一族工具的共同用法）。
 */
export const TOOL_GUIDE_MEMBERS: Record<string, string[]> = {
  jobs: ['job_output', 'job_list', 'job_kill'],
  goal: ['create_goal', 'get_goal', 'update_goal'],
  schedule: ['schedule_create', 'schedule_list', 'schedule_view', 'schedule_edit'],
  'session-query': ['session_search', 'session_event_search', 'session_trace', 'session_event_trace', 'session_event_read'],
  session_query: ['session_search', 'session_event_search', 'session_trace', 'session_event_trace', 'session_event_read'],
}

/**
 * 段名不带工具名的配套段：正文只描述某一族工具，却没法靠 `tool:<name>` 反推归属。
 *
 * 判定口径与 `tool:*` 引导段一致：成员全隐藏才隐藏，`defer` 不算隐藏（延迟只改加载
 * 方式，规则仍是使用说明）。成员写成 `前缀*` 表示按名字前缀匹配（工具名由插件动态
 * 生成时用，例如 `stagehand_<method>`）。前缀成员按**可见**工具名判定：名单里一个都
 * 没匹配上 = 这族工具对当前 agent 整族不可见，按隐藏处理；只有宿主查询面不可用、拿不到
 * 名单时才保守不裁。**不要改成「没匹配上就不裁」**：被隐藏的工具不进宿主的可见名单，
 * 而这类段的正文多是静态常量（stagehand 引导就是），整族隐藏后不会自己变空。
 *
 * 收进来的都是**正文只讲工具用法**的段。反例（不要加）：
 * - `ui:deliverable-file-references`：一半是文件链接格式规则，`present` 关闭后仍然有用。
 *
 * `plan:policy` / `plan:status` 是**事先声明**不是约束本身：限制在宿主侧执行
 * （计划模式下写类工具调用会被拒），段只是提前告诉模型规则；且上游正文只在
 * 计划模式已进入/激活时非空，没进计划模式时无论绑不绑都是空文本。绑
 * `exit_plan_mode` 后工具终态关闭即撤回声明，与其它配套段同一口径。
 *
 * 新增这类段的前提是先确认上游确实按会话模式/自身状态出正文、不读工具可见性；
 * 按工具可见性出正文的段自己会变空，绑上反而会误删。
 */
export const COMPANION_SECTION_MEMBERS: Record<string, string[]> = {
  'team:policy': ['team_task_create', 'team_task_list', 'team_task_get', 'team_task_update'],
  // 计划模式的规则声明与状态行：只在计划模式进入/激活时由上游出正文，这里跟 exit_plan_mode 的终态。
  'plan:policy': ['exit_plan_mode'],
  'plan:status': ['exit_plan_mode'],
  // 正文点名三个共享资源工具；MCP 组/server 关闭后它们不可用，正文留着就是死指令。
  'mcp-resource-servers': ['list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource'],
  // workspace-mods 的会话创建类工具共享目录段：agent 预设 / 会话档位 / 具名子代理配置
  // 目录只注入一节，正文由工具侧按在场工具分支（具名目录只对 session_spawn、预设目录
  // 只对 create/spawn）；三者任一开启或延迟都保留，全关才撤回。
  'workspace-mods:session-catalog': ['session_create', 'session_spawn', 'session_update'],
  // 工具名按浏览器方法动态生成（stagehand_<method>），只能按前缀匹配。
  'browser-use:stagehand-native': ['stagehand_*'],
  // 两个 CUA 引导段分属内置 dsh-cua 与 experimental cua-driver-native；成员都落 cua 组，
  // 组级开关关闭时两套工具名同时为 OFF，任一引导段都不会残留。
  'computer-use:dsh-cua': ['cua', 'cua_run_code'],
  'computer-use:cua-driver-native': ['cua', 'cua_run_code'],
  // PTC：run_code 是程序入口；正文由「本步是否声明 PTC 根」决定，与 run_code 可见性同源。
  'tools:ptc-only': ['run_code'],
  'tools:sdk': ['run_code'],
  // 未收录：`subagent_oar`（实验包，桌面组合里没装载；它是独立变体，是否需要同样绑定未验证）。
  // 漏收的代价有限，比误删安全。
}

/** 该段是否有前缀成员（`前缀*`）。Host 只在命中时才去枚举真实工具名。 */
export function hasPrefixMembers(sectionName: string): boolean {
  const members = COMPANION_SECTION_MEMBERS[sectionName]
  return members !== undefined && members.some((member) => member.endsWith('*'))
}

/**
 * 把成员表的写法展开成实际工具名：普通成员原样保留，`前缀*` 换成工具表里匹配该前缀的
 * 名字（一个都没匹配就不产出）。面板的「因 tool 注入」明细按它逐项列终态——不展开的话
 * 明细里列的就是模式本身（`stagehand_*`），还会被当成「不在当前工具目录」误报成不注入。
 * Host 裁不裁仍走 `hiddenByMembers`（按可见工具名判定，一个都没匹配上即整族不可见）。
 */
export function expandCompanionMembers(members: readonly string[], toolNames: readonly string[]): string[] {
  const out: string[] = []
  for (const member of members) {
    if (!member.endsWith('*')) {
      out.push(member)
      continue
    }
    const prefix = member.slice(0, -1)
    for (const name of toolNames) {
      if (name.startsWith(prefix)) out.push(name)
    }
  }
  return [...new Set(out)]
}

/**
 * 配套段名字口径：这类段不进 `profile.sections`、不单独配置，出现或移除只由来源状态
 * 决定（Host 的 `hiddenCompanionSection`）；面板把它们列成**只读行**，勾选态与明细
 * 都按成员工具的终态现算，不读 `profile.sections`。
 *
 * 判定必须 Host 与 Client 共用这一份：面板把哪些行渲染成只读、装配按来源状态裁哪些段，
 * 两边漂移就会出现「面板能开关但没效果」或「只读行说会注入、装配却按别的规则删掉」。
 */
export function isCompanionSectionName(name: string): boolean {
  return name.startsWith('tool:') || name.startsWith('mcp:') || Object.hasOwn(COMPANION_SECTION_MEMBERS, name)
}
