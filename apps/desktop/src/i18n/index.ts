import type {
  AccessClearanceTier,
  AgentEngineType,
  AgentLifecycleState,
  ModelTrustDomain,
  ReasoningEffortLevel
} from '@fugue/protocol';

export type LocalePreference = 'system' | 'zh-CN' | 'en';
export type EffectiveLocale = 'zh-CN' | 'en';

export function resolveEffectiveLocale(preference: LocalePreference): EffectiveLocale {
  if (preference === 'zh-CN' || preference === 'en') {
    return preference;
  }
  if (typeof navigator !== 'undefined' && navigator.language) {
    return navigator.language.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
  }
  return 'en';
}

export interface Messages {
  common: {
    close: string;
    cancel: string;
    save: string;
    saving: string;
    delete: string;
    rename: string;
    copy: string;
    copied: string;
    refresh: string;
    refreshing: string;
    configure: string;
    ready: string;
    unavailable: string;
    quotaExhausted: string;
    untitledChat: string;
    expand: string;
    collapse: string;
  };
  topbar: {
    toggleSidebar: string;
    selectProject: string;
    noProject: string;
    pendingApprovalCount: (count: number) => string;
    inspector: string;
    inspectorOpen: string;
    settings: string;
  };
  sidebar: {
    newChat: string;
    openProject: string;
    workspaces: string;
    noWorkspaces: string;
    teamBadge: (count: number) => string;
    leadRole: string;
    standaloneChats: string;
    emptyChats: string;
    knowledgeBase: string;
    engineReady: string;
    engineConnecting: string;
    enginePreview: string;
    renameChat: string;
    deleteChat: string;
    confirmDeleteChat: (name: string) => string;
  };
  onboarding: {
    headline: string;
    subtitle: string;
    openFolderPrimary: string;
    enterPathFallback: string;
    openSettings: string;
    codexReadyBanner: (model: string) => string;
    apiReadyBanner: string;
    noCredentialsBanner: string;
    configureNow: string;
    hintTry: string;
    samplePrompt1: string;
    samplePrompt2: string;
    samplePrompt3: string;
  };
  chat: {
    viewChat: string;
    viewTeam: (done: number, total: number) => string;
    isolatedBranch: (branch: string) => string;
    emptyThreadTitle: string;
    emptyThreadHint: string;
    you: string;
    streaming: string;
    thinkingSummary: (chars: number) => string;
    fallbackBanner: (fromLabel: string, toModel: string, detail?: string) => string;
    changesTitle: (count: number) => string;
    viewDiff: string;
  };
  composer: {
    placeholderEnter: string;
    placeholderModEnter: string;
    placeholderNoAgent: string;
    modelAndEffort: string;
    effortPrefix: string;
    worktreeToggle: string;
    worktreeActive: string;
    contextRingTitle: (pct: number, used: string, limit: string) => string;
    send: string;
    slashTeamHint: string;
    slashKbHint: string;
    slashNewHint: string;
  };
  approval: {
    title: string;
    requestedBy: (agentName: string) => string;
    viewArgs: string;
    feedbackPlaceholder: string;
    approve: string;
    reject: string;
    switchToAgent: string;
  };
  inspector: {
    title: string;
    subtitle: string;
    empty: string;
    tabMemory: string;
    tabRequest: string;
    tabTrace: string;
    contextBudget: string;
    usedOfTrigger: (used: string, trigger: string) => string;
    headroom: string;
    calibration: string;
    compactionHistory: string;
    noCompactions: string;
    compactionGen: (prev: number | null, next: number) => string;
    tokensSaved: (before: string, after: string) => string;
    cacheHit: string;
    cacheRead: string;
    cacheWrite: string;
    ttft: string;
    outputTokens: string;
    breakpoints: string;
    rawRequest: string;
    noRequestSnapshot: string;
    turnTimeline: string;
    slotNames: {
      goal: string;
      consensus: string;
      files: string;
      hypotheses: string;
      directives: string;
      focus: string;
      nextSteps: string;
    };
    preservedCount: (count: number) => string;
  };
  collab: {
    noTeamTitle: string;
    noTeamBody: string;
    teamGoal: string;
    leadLabel: string;
    membersTitle: string;
    colTodo: string;
    colDoing: string;
    colDone: string;
    blockedTag: string;
    noTasksInCol: string;
    dependsOn: string;
    boardTitle: string;
    boardHint: string;
    boardPlaceholder: string;
    post: string;
    humanLabel: string;
  };
  kb: {
    title: string;
    subtitle: string;
    backToChat: string;
    searchPlaceholder: string;
    scopeAll: string;
    scopeGlobal: string;
    scopeProject: string;
    statusAll: string;
    statusActive: string;
    statusSuperseded: string;
    collectionsTitle: string;
    timelineTitle: (count: number) => string;
    emptyResults: string;
    inspectSource: string;
    effectiveWindow: string;
    untilPresent: string;
    revisionsCount: (count: number) => string;
  };
  settings: {
    title: string;
    navGeneral: string;
    navModels: string;
    navBridges: string;
    navBudget: string;
    appearanceLabel: string;
    appearanceHint: string;
    themeSystem: string;
    themeLight: string;
    themeDark: string;
    languageLabel: string;
    languageHint: string;
    langSystem: string;
    langZh: string;
    langEn: string;
    sendKeyLabel: string;
    sendKeyHint: string;
    sendEnter: string;
    sendModEnter: string;
    credentialsTitle: string;
    credentialsHint: string;
    configured: string;
    notConfigured: string;
    apiKeyLabel: string;
    apiKeyPlaceholderNew: string;
    apiKeyPlaceholderRotate: string;
    baseUrlLabel: string;
    clearKey: string;
    saveKey: string;
    bridgesTitle: string;
    bridgesHint: string;
    noBridges: string;
    budgetTitle: string;
    budgetHint: string;
    sweetSpotLabel: string;
    triggerAt: string;
    outputReserve: string;
    maxWindow: string;
  };
  citation: {
    titleFallback: (docId: string) => string;
    sourceExcerpt: string;
    noLocalExcerpt: string;
    versionLineage: (count: number) => string;
    citedBadge: string;
  };
  dialogs: {
    openProjectTitle: string;
    openProjectSubtitle: string;
    projectNameLabel: string;
    projectNamePlaceholder: string;
    folderPathLabel: string;
    folderPathPlaceholder: string;
    folderPathHint: string;
    openProjectSubmit: string;
    openingProject: string;
    pickFromOs: string;
  };
}

const ZH_CN: Messages = {
  common: {
    close: '关闭',
    cancel: '取消',
    save: '保存',
    saving: '保存中…',
    delete: '删除',
    rename: '重命名',
    copy: '复制',
    copied: '已复制',
    refresh: '刷新检测',
    refreshing: '检测中…',
    configure: '前往配置',
    ready: '已就绪',
    unavailable: '未检测到',
    quotaExhausted: '本周额度已满（将自动切换备用模型）',
    untitledChat: '新对话',
    expand: '展开',
    collapse: '收起'
  },
  topbar: {
    toggleSidebar: '切换侧边栏',
    selectProject: '切换当前项目',
    noProject: '未打开项目',
    pendingApprovalCount: (count) => `${count} 项待确认`,
    inspector: '透视',
    inspectorOpen: '透视中',
    settings: '设置'
  },
  sidebar: {
    newChat: '新对话',
    openProject: '打开项目',
    workspaces: '项目工作区',
    noWorkspaces: '暂无项目，点击上方打开本地文件夹即可开始。',
    teamBadge: (count) => `${count} 人协作`,
    leadRole: '主控',
    standaloneChats: '独立对话',
    emptyChats: '暂无对话',
    knowledgeBase: '知识库',
    engineReady: '本地引擎已就绪',
    engineConnecting: '正在连接引擎…',
    enginePreview: '预览模式',
    renameChat: '重命名对话',
    deleteChat: '删除对话',
    confirmDeleteChat: (name) => `确定删除对话「${name}」？`
  },
  onboarding: {
    headline: 'Fugue · 赋格',
    subtitle: '安静、透明的多智能体研发工作台。选择一个项目目录，直接开始思考与编码。',
    openFolderPrimary: '选择本地项目文件夹',
    enterPathFallback: '手动输入项目路径',
    openSettings: '模型与密钥设置',
    codexReadyBanner: (model) => `已检测到本机 Codex（${model}），选好目录即可开聊`,
    apiReadyBanner: '已配置原生模型密钥，选好目录即可直接对话',
    noCredentialsBanner: '尚未配置模型接入：连接本机 Codex 或填入一个 API 密钥即可开始',
    configureNow: '立即配置',
    hintTry: '打开项目后，你可以直接这样说：',
    samplePrompt1: '帮我梳理这个仓库的目录结构和核心入口',
    samplePrompt2: '拉起两位伙伴分工排查登录态失效并补充测试',
    samplePrompt3: '根据项目知识库里的最新规范审查这段接口改动'
  },
  chat: {
    viewChat: '对话',
    viewTeam: (done, total) => `团队看板 ${done}/${total}`,
    isolatedBranch: (branch) => `独立分支 · ${branch}`,
    emptyThreadTitle: '准备就绪',
    emptyThreadHint: '在下方输入需求开始对话；也可以直接用自然语言点名项目内的其他伙伴组队协作。',
    you: '你',
    streaming: '生成中',
    thinkingSummary: (chars) => `思考过程（${chars} 字）`,
    fallbackBanner: (fromLabel, toModel, detail) =>
      `${fromLabel} 暂不可用或额度已满，已自动切换至 ${toModel} 继续${detail ? ` · ${detail}` : ''}`,
    changesTitle: (count) => `文件改动审阅（${count}）`,
    viewDiff: '查看变更'
  },
  composer: {
    placeholderEnter: '输入消息、需求或协作指令…（Enter 发送，Shift+Enter 换行，输入 / 查看快捷指令）',
    placeholderModEnter: '输入消息、需求或协作指令…（⌘/Ctrl+Enter 发送，Enter 换行，输入 / 查看快捷指令）',
    placeholderNoAgent: '请先在左侧选择或创建一个对话…',
    modelAndEffort: '模型与推理深度',
    effortPrefix: '思考',
    worktreeToggle: '独立分支隔离',
    worktreeActive: '已开启 Worktree 分支隔离',
    contextRingTitle: (pct, used, limit) =>
      `上下文已用 ${pct}%（${used} / 甜品区 ${limit}）· 点击打开透视`,
    send: '发送',
    slashTeamHint: '/team 用自然语言组建多伙伴协作组',
    slashKbHint: '/kb 检索当前项目或全局知识库',
    slashNewHint: '/new 在当前项目开启一个新对话'
  },
  approval: {
    title: '需要你的确认',
    requestedBy: (agentName) => `${agentName} 请求执行以下操作：`,
    viewArgs: '查看详细参数',
    feedbackPlaceholder: '如果拒绝，可填写修正要求直接告诉它…',
    approve: '允许执行',
    reject: '拒绝并指正',
    switchToAgent: '切到该成员'
  },
  inspector: {
    title: '运行时透视',
    subtitle: '零黑盒上下文、缓存与报文审计',
    empty: '当前对话尚未产生模型调用记录。发送一条消息后即可查看实时上下文水位与缓存命中率。',
    tabMemory: '上下文与记忆',
    tabRequest: '报文与缓存',
    tabTrace: '轮次追踪',
    contextBudget: '甜品区上下文水位',
    usedOfTrigger: (used, trigger) => `已用 ${used} / 压缩阈值 ${trigger}`,
    headroom: '剩余余量',
    calibration: '动态校准系数 α',
    compactionHistory: '七段式记忆压缩对比',
    noCompactions: '尚未触发长程记忆压缩。',
    compactionGen: (prev, next) => `第 ${prev ?? 0} → ${next} 代`,
    tokensSaved: (before, after) => `${before} → ${after} tokens`,
    cacheHit: '前缀缓存命中率',
    cacheRead: '缓存读取',
    cacheWrite: '缓存写入',
    ttft: '首字延迟',
    outputTokens: '输出 Tokens',
    breakpoints: '缓存断点',
    rawRequest: '脱敏请求快照',
    noRequestSnapshot: '本轮暂无请求报文快照。',
    turnTimeline: '最近调用轮次',
    slotNames: {
      goal: '1. 核心目标与硬约束',
      consensus: '2. 架构共识',
      files: '3. 已修改文件账本',
      hypotheses: '4. 已排除假设与修复',
      directives: '5. 关键用户指令原文',
      focus: '6. 当前焦点',
      nextSteps: '7. 待办下一步'
    },
    preservedCount: (count) => `${count} 条已原样保留`
  },
  collab: {
    noTeamTitle: '当前暂无协作组',
    noTeamBody:
      'Fugue 默认让每个对话独立运行、互不干扰。当需要多人分工时，只需在任意对话里用自然语言点将（例如：“拉上前端和后端两个伙伴一起做登录重构”）即可自动组建。',
    teamGoal: '协作目标',
    leadLabel: '负责人',
    membersTitle: '组内成员',
    colTodo: '待办',
    colDoing: '进行中',
    colDone: '已完成',
    blockedTag: '受阻',
    noTasksInCol: '暂无任务',
    dependsOn: '前置依赖',
    boardTitle: '组内协作沟通流',
    boardHint: '仅被 @点名 的成员会被精准唤醒',
    boardPlaceholder: '在协作组中插话或 @某位成员（如 @lead 先补齐单元测试）…',
    post: '发送',
    humanLabel: '你（协调者）'
  },
  kb: {
    title: '知识库',
    subtitle: '全局与当前项目隔离存储，自动区分现行有效文档与历史修订版本',
    backToChat: '返回对话',
    searchPlaceholder: '搜索文档标题、编号或变更摘要…',
    scopeAll: '全部范围',
    scopeGlobal: '全局通用',
    scopeProject: '仅当前项目',
    statusAll: '全部版本',
    statusActive: '现行有效',
    statusSuperseded: '已被修订',
    collectionsTitle: '已授权知识集合',
    timelineTitle: (count) => `文档版本演变（${count}）`,
    emptyResults: '没有符合当前筛选条件的知识文档。',
    inspectSource: '查看原文与修订链',
    effectiveWindow: '生效时间',
    untilPresent: '至今',
    revisionsCount: (count) => `${count} 个版本`
  },
  settings: {
    title: '设置',
    navGeneral: '通用',
    navModels: '模型与密钥',
    navBridges: '本地桥接',
    navBudget: '上下文甜品区',
    appearanceLabel: '外观主题',
    appearanceHint: '默认跟随系统浅色 / 深色外观自动切换',
    themeSystem: '跟随系统',
    themeLight: '浅色',
    themeDark: '深色',
    languageLabel: '界面语言',
    languageHint: '默认根据操作系统语言自动匹配',
    langSystem: '跟随系统',
    langZh: '简体中文',
    langEn: 'English',
    sendKeyLabel: '发送快捷键',
    sendKeyHint: '已内置中文输入法候选词确认保护，不会在选词时误发送',
    sendEnter: 'Enter 发送 · Shift+Enter 换行',
    sendModEnter: '⌘/Ctrl+Enter 发送 · Enter 换行',
    credentialsTitle: '大模型 API 密钥',
    credentialsHint: '密钥仅加密保存在本机应用数据目录（0o600 权限），绝不会回传或明文展示。',
    configured: '已配置',
    notConfigured: '未配置',
    apiKeyLabel: 'API Key',
    apiKeyPlaceholderNew: '粘贴 API Key…',
    apiKeyPlaceholderRotate: '输入新 Key 以覆盖更新…',
    baseUrlLabel: '自定义接口地址（可选）',
    clearKey: '清除密钥',
    saveKey: '保存密钥',
    bridgesTitle: '本地订阅桥接与额度状态',
    bridgesHint: '支持直接复用本机 Codex 订阅或 OpenCode 服务；当周额度耗尽时自动接力至备用原生模型。',
    noBridges: '暂未检测到桥接状态，连接本地引擎后可点击刷新检测。',
    budgetTitle: '模型有效上下文甜品区',
    budgetHint: '为每个模型设置最稳妥的上下文窗口上限，抵达阈值后将自动执行无漂移记忆压缩。',
    sweetSpotLabel: '有效上下文甜品区',
    triggerAt: '压缩触发阈值',
    outputReserve: '输出预留',
    maxWindow: '物理窗口上限'
  },
  citation: {
    titleFallback: (docId) => `引用溯源 · ${docId}`,
    sourceExcerpt: '引用原文片段',
    noLocalExcerpt: '该文档片段尚未缓存在本地视图，可在连接本地引擎时实时读取完整章节。',
    versionLineage: (count) => `版本演变链（共 ${count} 版）`,
    citedBadge: '本次引用'
  },
  dialogs: {
    openProjectTitle: '打开本地项目文件夹',
    openProjectSubtitle: '每个项目都拥有独立的沙箱隔离、会话记录与专属知识空间。',
    projectNameLabel: '项目名称（可选）',
    projectNamePlaceholder: '留空则自动使用文件夹名称',
    folderPathLabel: '本地文件夹绝对路径',
    folderPathPlaceholder: '/path/to/your/project',
    folderPathHint: '需指向本机已存在的目录。',
    openProjectSubmit: '打开并开始对话',
    openingProject: '正在打开…',
    pickFromOs: '从访达选择文件夹…'
  }
};

const EN: Messages = {
  common: {
    close: 'Close',
    cancel: 'Cancel',
    save: 'Save',
    saving: 'Saving…',
    delete: 'Delete',
    rename: 'Rename',
    copy: 'Copy',
    copied: 'Copied',
    refresh: 'Refresh',
    refreshing: 'Checking…',
    configure: 'Configure',
    ready: 'Ready',
    unavailable: 'Unavailable',
    quotaExhausted: 'Weekly quota reached (auto-fallback active)',
    untitledChat: 'New Chat',
    expand: 'Expand',
    collapse: 'Collapse'
  },
  topbar: {
    toggleSidebar: 'Toggle sidebar',
    selectProject: 'Switch workspace',
    noProject: 'No workspace',
    pendingApprovalCount: (count) => `${count} pending`,
    inspector: 'Inspector',
    inspectorOpen: 'Inspecting',
    settings: 'Settings'
  },
  sidebar: {
    newChat: 'New Chat',
    openProject: 'Open Project',
    workspaces: 'Workspaces',
    noWorkspaces: 'No workspaces yet. Open a local folder to start.',
    teamBadge: (count) => `${count} in team`,
    leadRole: 'Lead',
    standaloneChats: 'Chats',
    emptyChats: 'No chats yet',
    knowledgeBase: 'Knowledge Base',
    engineReady: 'Engine ready',
    engineConnecting: 'Connecting…',
    enginePreview: 'Preview mode',
    renameChat: 'Rename chat',
    deleteChat: 'Delete chat',
    confirmDeleteChat: (name) => `Delete "${name}"?`
  },
  onboarding: {
    headline: 'Fugue',
    subtitle: 'Calm, transparent multi-agent workspace. Pick a project folder and start building.',
    openFolderPrimary: 'Open Local Project Folder',
    enterPathFallback: 'Enter folder path',
    openSettings: 'Models & API Keys',
    codexReadyBanner: (model) => `Local Codex (${model}) detected — ready as soon as you open a folder`,
    apiReadyBanner: 'Provider API key configured — open a folder to start chatting',
    noCredentialsBanner: 'Connect local Codex or add one API key to get started',
    configureNow: 'Configure',
    hintTry: 'Once inside a workspace, try asking:',
    samplePrompt1: 'Map out this repository architecture and key entry points',
    samplePrompt2: 'Team up two agents to investigate auth issues and add tests',
    samplePrompt3: 'Review these changes against our latest knowledge base policies'
  },
  chat: {
    viewChat: 'Chat',
    viewTeam: (done, total) => `Team ${done}/${total}`,
    isolatedBranch: (branch) => `Branch · ${branch}`,
    emptyThreadTitle: 'Ready when you are',
    emptyThreadHint:
      'Describe what you want to build below, or form an ad-hoc team anytime with natural language.',
    you: 'You',
    streaming: 'Generating',
    thinkingSummary: (chars) => `Thought process (${chars} chars)`,
    fallbackBanner: (fromLabel, toModel, detail) =>
      `${fromLabel} hit quota or is unavailable — seamlessly switched to ${toModel}${detail ? ` · ${detail}` : ''}`,
    changesTitle: (count) => `Modified Files (${count})`,
    viewDiff: 'Review diff'
  },
  composer: {
    placeholderEnter: 'Ask anything or coordinate teammates… (Enter to send, Shift+Enter for newline, / for commands)',
    placeholderModEnter: 'Ask anything or coordinate teammates… (⌘/Ctrl+Enter to send, / for commands)',
    placeholderNoAgent: 'Select or start a chat first…',
    modelAndEffort: 'Model & reasoning effort',
    effortPrefix: 'Effort',
    worktreeToggle: 'Isolated branch',
    worktreeActive: 'Git worktree isolation enabled',
    contextRingTitle: (pct, used, limit) =>
      `Context ${pct}% (${used} / ${limit} sweet-spot) · Click to open Inspector`,
    send: 'Send',
    slashTeamHint: '/team Form a team using natural language',
    slashKbHint: '/kb Search workspace or global knowledge',
    slashNewHint: '/new Start a fresh chat in this project'
  },
  approval: {
    title: 'Confirmation needed',
    requestedBy: (agentName) => `${agentName} wants to run:`,
    viewArgs: 'Inspect parameters',
    feedbackPlaceholder: 'Optional note if you reject (tells the agent how to adjust)…',
    approve: 'Allow',
    reject: 'Decline & guide',
    switchToAgent: 'Open chat'
  },
  inspector: {
    title: 'Runtime Inspector',
    subtitle: 'Transparent context, cache & payload audit',
    empty: 'No turns recorded yet. Send a message to inspect context budget, cache hits, and payloads.',
    tabMemory: 'Context & Memory',
    tabRequest: 'Request & Cache',
    tabTrace: 'Trace',
    contextBudget: 'Sweet-spot context budget',
    usedOfTrigger: (used, trigger) => `${used} / ${trigger} compaction threshold`,
    headroom: 'Headroom',
    calibration: 'Calibration α',
    compactionHistory: '7-slot memory compaction diff',
    noCompactions: 'No compaction events triggered yet.',
    compactionGen: (prev, next) => `Gen ${prev ?? 0} → ${next}`,
    tokensSaved: (before, after) => `${before} → ${after} tokens`,
    cacheHit: 'Prefix cache hit',
    cacheRead: 'Cache read',
    cacheWrite: 'Cache write',
    ttft: 'TTFT',
    outputTokens: 'Output tokens',
    breakpoints: 'Cache breakpoints',
    rawRequest: 'Redacted request snapshot',
    noRequestSnapshot: 'No raw payload attached to this turn.',
    turnTimeline: 'Recent turns',
    slotNames: {
      goal: '1. Goal & Hard Constraints',
      consensus: '2. Architectural Consensus',
      files: '3. Modified Files Ledger',
      hypotheses: '4. Ruled-Out Hypotheses',
      directives: '5. User Directives',
      focus: '6. Active Focus',
      nextSteps: '7. Next Steps'
    },
    preservedCount: (count) => `${count} preserved verbatim`
  },
  collab: {
    noTeamTitle: 'No active team yet',
    noTeamBody:
      'Chats stay independent by default. Whenever you need parallel help, just ask any agent in plain language to team up with other chats in the project.',
    teamGoal: 'Goal',
    leadLabel: 'Lead',
    membersTitle: 'Members',
    colTodo: 'To Do',
    colDoing: 'In Progress',
    colDone: 'Done',
    blockedTag: 'Blocked',
    noTasksInCol: 'Empty',
    dependsOn: 'Needs',
    boardTitle: 'Team Feed',
    boardHint: 'Only @mentioned teammates wake up',
    boardPlaceholder: 'Message the team or @mention a member…',
    post: 'Send',
    humanLabel: 'You'
  },
  kb: {
    title: 'Knowledge Base',
    subtitle: 'Scoped to workspace and organization, with automatic version history',
    backToChat: 'Back to Chat',
    searchPlaceholder: 'Search titles, document IDs, or summaries…',
    scopeAll: 'All scopes',
    scopeGlobal: 'Organization',
    scopeProject: 'This project',
    statusAll: 'All versions',
    statusActive: 'Active',
    statusSuperseded: 'Superseded',
    collectionsTitle: 'Authorized Collections',
    timelineTitle: (count) => `Version History (${count})`,
    emptyResults: 'No documents match your filters.',
    inspectSource: 'View source & history',
    effectiveWindow: 'Effective',
    untilPresent: 'present',
    revisionsCount: (count) => `${count} revisions`
  },
  settings: {
    title: 'Settings',
    navGeneral: 'General',
    navModels: 'Models & Keys',
    navBridges: 'Local Bridges',
    navBudget: 'Context Budget',
    appearanceLabel: 'Appearance',
    appearanceHint: 'Follows your system light or dark appearance by default',
    themeSystem: 'System',
    themeLight: 'Light',
    themeDark: 'Dark',
    languageLabel: 'Language',
    languageHint: 'Matches your system language by default',
    langSystem: 'System',
    langZh: '简体中文',
    langEn: 'English',
    sendKeyLabel: 'Send shortcut',
    sendKeyHint: 'IME composition protection prevents accidental sends while typing CJK characters',
    sendEnter: 'Enter to send · Shift+Enter for newline',
    sendModEnter: '⌘/Ctrl+Enter to send · Enter for newline',
    credentialsTitle: 'Provider API Keys',
    credentialsHint: 'Stored locally with 0o600 permissions and never echoed in plaintext.',
    configured: 'Configured',
    notConfigured: 'Not set',
    apiKeyLabel: 'API Key',
    apiKeyPlaceholderNew: 'Paste API key…',
    apiKeyPlaceholderRotate: 'Enter new key to replace…',
    baseUrlLabel: 'Custom Base URL (optional)',
    clearKey: 'Remove',
    saveKey: 'Save key',
    bridgesTitle: 'Local Bridges & Quota',
    bridgesHint: 'Reuse your Codex subscription or OpenCode server with automatic native fallback.',
    noBridges: 'No bridge telemetry yet. Refresh when connected to the local engine.',
    budgetTitle: 'Model Context Sweet-Spots',
    budgetHint: 'Set each model’s preferred context ceiling before drift-free compaction triggers.',
    sweetSpotLabel: 'Effective context sweet-spot',
    triggerAt: 'Compaction trigger',
    outputReserve: 'Output reserve',
    maxWindow: 'Max window'
  },
  citation: {
    titleFallback: (docId) => `Source · ${docId}`,
    sourceExcerpt: 'Cited Excerpt',
    noLocalExcerpt: 'Excerpt not cached locally; full text loads when connected to the local engine.',
    versionLineage: (count) => `Revision History (${count})`,
    citedBadge: 'Cited'
  },
  dialogs: {
    openProjectTitle: 'Open Local Project Folder',
    openProjectSubtitle: 'Each workspace keeps isolated files, chats, and project knowledge.',
    projectNameLabel: 'Project name (optional)',
    projectNamePlaceholder: 'Defaults to folder name',
    folderPathLabel: 'Local folder path',
    folderPathPlaceholder: '/path/to/your/project',
    folderPathHint: 'Must point to an existing local directory.',
    openProjectSubmit: 'Open Workspace',
    openingProject: 'Opening…',
    pickFromOs: 'Choose Folder…'
  }
};

export function getMessages(locale: EffectiveLocale): Messages {
  return locale === 'zh-CN' ? ZH_CN : EN;
}

export function formatLifecycleState(state: AgentLifecycleState, locale: EffectiveLocale): string {
  if (locale === 'zh-CN') {
    switch (state) {
      case 'WORKING':
        return '执行中';
      case 'AWAITING_APPROVAL':
        return '待确认';
      case 'PAUSED':
        return '已暂停';
      case 'WAITING':
      default:
        return '待命';
    }
  }
  switch (state) {
    case 'WORKING':
      return 'Working';
    case 'AWAITING_APPROVAL':
      return 'Needs approval';
    case 'PAUSED':
      return 'Paused';
    case 'WAITING':
    default:
      return 'Idle';
  }
}

export function formatEngineLabel(engine: AgentEngineType, locale: EffectiveLocale): string {
  if (engine === 'bridge:codex') return 'Codex';
  if (engine === 'bridge:opencode') return 'OpenCode';
  return locale === 'zh-CN' ? '直连模型' : 'Direct API';
}

export function formatEffortLabel(effort: ReasoningEffortLevel, locale: EffectiveLocale): string {
  if (locale === 'zh-CN') {
    switch (effort) {
      case 'auto':
        return '自动';
      case 'low':
        return '低';
      case 'medium':
        return '中';
      case 'high':
        return '高';
      case 'max':
        return '极深';
    }
  }
  switch (effort) {
    case 'auto':
      return 'Auto';
    case 'low':
      return 'Low';
    case 'medium':
      return 'Medium';
    case 'high':
      return 'High';
    case 'max':
      return 'Max';
  }
}

export function formatTrustDomain(domain: ModelTrustDomain | undefined, locale: EffectiveLocale): string {
  if (locale === 'zh-CN') {
    switch (domain) {
      case 'private_local':
        return '仅本地运行（可访问机密文档）';
      case 'enterprise_lan':
        return '内网部署（可访问内部与公开文档）';
      case 'external_bridge':
        return '本地订阅桥接';
      case 'public_cloud':
      default:
        return '公有云接口（自动屏蔽机密文档）';
    }
  }
  switch (domain) {
    case 'private_local':
      return 'Private local (confidential allowed)';
    case 'enterprise_lan':
      return 'Private LAN (internal & public)';
    case 'external_bridge':
      return 'External local bridge';
    case 'public_cloud':
    default:
      return 'Public cloud (confidential blocked)';
  }
}

export function formatAccessTier(tier: AccessClearanceTier, locale: EffectiveLocale): string {
  if (locale === 'zh-CN') {
    switch (tier) {
      case 'confidential':
        return '机密 · 仅本地模型';
      case 'internal':
        return '内部';
      case 'public':
      default:
        return '公开';
    }
  }
  switch (tier) {
    case 'confidential':
      return 'Confidential (local only)';
    case 'internal':
      return 'Internal';
    case 'public':
    default:
      return 'Public';
  }
}
