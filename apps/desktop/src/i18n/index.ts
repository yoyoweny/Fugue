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
    enable: string;
    disable: string;
    enabled: string;
    disabled: string;
    ready: string;
    unavailable: string;
    quotaExhausted: string;
    untitledChat: string;
    expand: string;
    collapse: string;
    comingSoon: string;
  };
  topbar: {
    toggleSidebar: string;
    pendingApprovalCount: (count: number) => string;
  };
  sidebar: {
    newChat: string;
    chatsSection: string;
    projectsSection: string;
    addProject: string;
    newProjectAgent: string;
    projectSettings: string;
    noProjects: string;
    emptyChats: string;
    teamBadge: (count: number) => string;
    leadRole: string;
    settings: string;
    noModelStatus: string;
    serviceConnecting: string;
    serviceDisconnected: string;
    renameChat: string;
    deleteChat: string;
  };
  stage: {
    setupTitle: string;
    setupDesc: string;
    setupCta: string;
    idleTitle: string;
    idleNewChat: string;
    idleAddProject: string;
    needModelBanner: string;
  };
  chat: {
    viewChat: string;
    viewTeam: (done: number, total: number) => string;
    isolatedBranch: (branch: string) => string;
    inspectorBtn: string;
    inspectorBtnActive: string;
    standaloneLabel: string;
    you: string;
    streaming: string;
    thinkingSummary: (chars: number) => string;
    fallbackBanner: (fromLabel: string, toModel: string, detail?: string) => string;
    changesTitle: (count: number) => string;
  };
  composer: {
    placeholderEnter: string;
    placeholderModEnter: string;
    noModelsHint: string;
    goToSettings: string;
    modelAndEffort: string;
    noModelOption: string;
    effortPrefix: string;
    worktreeToggle: string;
    worktreeActive: string;
    contextRingTitle: (pct: number, used: string, limit: string) => string;
    send: string;
    slashTeamHint: string;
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
    leadLabel: string;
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
    globalTitle: string;
    globalSubtitle: string;
    projectTitle: string;
    projectSubtitle: string;
    searchPlaceholder: string;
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
    navProviders: string;
    navGlobalKb: string;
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
    providersGroupApi: string;
    providersGroupCli: string;
    providersGroupOauth: string;
    providerCustomName: string;
    providerOauthName: string;
    providerOauthDesc: string;
    baseUrlLabel: string;
    apiKeyLabel: string;
    apiKeyPlaceholderNew: string;
    apiKeyPlaceholderRotate: string;
    saveCredential: string;
    clearCredential: string;
    fetchModels: string;
    fetchingModels: string;
    fetchSuccess: (count: number, source: 'remote' | 'catalog') => string;
    modelsListTitle: string;
    noModelsYet: string;
    manualModelPlaceholder: string;
    addManualModel: string;
    modelSettingsTitle: (name: string) => string;
    maxContextLabel: string;
    sweetSpotLabel: string;
    maxOutputLabel: string;
    trustDomainLabel: string;
    triggerPreview: (tokens: string) => string;
    bridgeOptInDesc: string;
    detectAndEnable: string;
    detecting: string;
    recheckBridge: string;
    bridgeModelLabel: string;
    bridgeEffortLabel: string;
    bridgeFallbackLabel: string;
    bridgeFallbackNone: string;
    bridgeSaveConfig: string;
    configured: string;
    notConfigured: string;
  };
  projectSettings: {
    title: (name: string) => string;
    workspacePath: string;
    kbSectionTitle: string;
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
    refresh: '刷新',
    refreshing: '检测中…',
    enable: '启用',
    disable: '停用',
    enabled: '已启用',
    disabled: '未启用',
    ready: '已就绪',
    unavailable: '不可用',
    quotaExhausted: '本周额度已满（自动切换备用模型）',
    untitledChat: '新对话',
    expand: '展开',
    collapse: '收起',
    comingSoon: '敬请期待'
  },
  topbar: {
    toggleSidebar: '切换侧边栏',
    pendingApprovalCount: (count) => `${count} 项待确认`
  },
  sidebar: {
    newChat: '新对话',
    chatsSection: '对话',
    projectsSection: '项目',
    addProject: '添加本地项目',
    newProjectAgent: '在此项目新建 Agent',
    projectSettings: '项目设置与知识库',
    noProjects: '点击 + 导入本地项目',
    emptyChats: '暂无独立对话',
    teamBadge: (count) => `${count} 人协作`,
    leadRole: '主控',
    settings: '设置',
    noModelStatus: '未接入模型',
    serviceConnecting: '正在连接本地服务…',
    serviceDisconnected: '本地服务已断开',
    renameChat: '重命名',
    deleteChat: '删除'
  },
  stage: {
    setupTitle: '连接你的第一个模型',
    setupDesc: '配置 OpenAI、DeepSeek、Claude、Gemini 接口，或在设置中手动启用本地 Codex CLI。',
    setupCta: '配置模型提供商',
    idleTitle: '选择一个对话，或从左侧开始',
    idleNewChat: '新建对话',
    idleAddProject: '添加本地项目',
    needModelBanner: '请先在下方启用至少一个模型，随后即可发起对话。'
  },
  chat: {
    viewChat: '对话',
    viewTeam: (done, total) => `团队看板 ${done}/${total}`,
    isolatedBranch: (branch) => `独立分支 · ${branch}`,
    inspectorBtn: '透视',
    inspectorBtnActive: '透视中',
    standaloneLabel: '独立对话',
    you: '你',
    streaming: '生成中',
    thinkingSummary: (chars) => `思考过程（${chars} 字）`,
    fallbackBanner: (fromLabel, toModel, detail) =>
      `${fromLabel} 暂不可用或额度已满，已自动切换至 ${toModel} 继续${detail ? ` · ${detail}` : ''}`,
    changesTitle: (count) => `文件改动审阅（${count}）`
  },
  composer: {
    placeholderEnter: '输入消息或指令…（Enter 发送，Shift+Enter 换行）',
    placeholderModEnter: '输入消息或指令…（⌘/Ctrl+Enter 发送，Enter 换行）',
    noModelsHint: '尚未启用模型 · 前往设置添加提供商',
    goToSettings: '打开设置',
    modelAndEffort: '模型选择',
    noModelOption: '请先在设置中启用模型',
    effortPrefix: '思考',
    worktreeToggle: '分支隔离',
    worktreeActive: '已开启 Worktree 分支隔离',
    contextRingTitle: (pct, used, limit) =>
      `上下文已用 ${pct}%（${used} / 甜品区 ${limit}）· 点击查看当前 Agent 透视`,
    send: '发送',
    slashTeamHint: '/team 用自然语言组建协作组',
    slashNewHint: '/new 开启一个新的空白对话'
  },
  approval: {
    title: '需要你的确认',
    requestedBy: (agentName) => `${agentName} 请求执行：`,
    viewArgs: '查看详细参数',
    feedbackPlaceholder: '如果拒绝，可填写修正要求告诉它…',
    approve: '允许执行',
    reject: '拒绝并指正',
    switchToAgent: '切到该成员'
  },
  inspector: {
    title: 'Agent 透视',
    subtitle: '当前对话上下文、缓存与报文审计',
    empty: '当前 Agent 尚未产生调用记录，发送一条消息后即可查看实时上下文水位与缓存命中率。',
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
    noTeamBody: '对话默认彼此独立。在任意项目对话中用自然语言点名其他伙伴，即可按需结组协作。',
    leadLabel: '主控',
    colTodo: '待办',
    colDoing: '进行中',
    colDone: '已完成',
    blockedTag: '受阻',
    noTasksInCol: '暂无任务',
    dependsOn: '前置依赖',
    boardTitle: '组内协作沟通流',
    boardHint: '仅被 @点名 的成员会被精准唤醒',
    boardPlaceholder: '在协作组中插话或 @某位成员…',
    post: '发送',
    humanLabel: '你'
  },
  kb: {
    globalTitle: '全局知识库',
    globalSubtitle: '对所有项目与独立对话生效，自动区分现行文档与历史修订版本',
    projectTitle: '项目专属知识库',
    projectSubtitle: '仅对当前项目下的 Agent 生效',
    searchPlaceholder: '搜索文档标题、编号或变更摘要…',
    statusAll: '全部版本',
    statusActive: '现行有效',
    statusSuperseded: '已被修订',
    collectionsTitle: '知识集合',
    timelineTitle: (count) => `文档版本演变（${count}）`,
    emptyResults: '暂无匹配的文档。',
    inspectSource: '查看原文',
    effectiveWindow: '生效时间',
    untilPresent: '至今',
    revisionsCount: (count) => `${count} 个版本`
  },
  settings: {
    title: '设置',
    navGeneral: '通用',
    navProviders: '模型提供商',
    navGlobalKb: '全局知识库',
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
    sendKeyHint: '已内置中文输入法选词保护，不会误发送',
    sendEnter: 'Enter 发送 · Shift+Enter 换行',
    sendModEnter: '⌘/Ctrl+Enter 发送 · Enter 换行',
    providersGroupApi: 'API 接口',
    providersGroupCli: '本地 CLI 桥接',
    providersGroupOauth: '官方账号授权',
    providerCustomName: '自定义兼容接口',
    providerOauthName: '官方 OAuth 登录',
    providerOauthDesc: '即将支持直接通过官方账号 OAuth 授权登录 ChatGPT / Claude 等服务。',
    baseUrlLabel: 'Base URL',
    apiKeyLabel: 'API Key',
    apiKeyPlaceholderNew: '粘贴 API Key…',
    apiKeyPlaceholderRotate: '输入新 Key 以更新（已加密保存）…',
    saveCredential: '保存密钥',
    clearCredential: '清除',
    fetchModels: '拉取模型',
    fetchingModels: '拉取中…',
    fetchSuccess: (count, source) =>
      source === 'remote' ? `已从接口拉取 ${count} 个模型` : `已加载目录预设 ${count} 个模型`,
    modelsListTitle: '模型列表',
    noModelsYet: '点击「拉取模型」获取列表，或下方手动添加模型 ID。',
    manualModelPlaceholder: '手动输入模型 ID（如 deepseek-chat）…',
    addManualModel: '添加模型',
    modelSettingsTitle: (name) => `模型参数 · ${name}`,
    maxContextLabel: '最大上下文窗口（Tokens）',
    sweetSpotLabel: '甜品区触发上限（Effective Limit）',
    maxOutputLabel: '最大输出预留（Max Output）',
    trustDomainLabel: '信任域与知识密级策略',
    triggerPreview: (tokens) => `当输入估算达到 ${tokens} tokens 时触发无漂移增量压缩`,
    bridgeOptInDesc:
      '默认处于关闭状态，软件绝不会在后台擅自扫描您的电脑。仅当您主动点击下方按钮后，才会检测本机安装情况与可用状态。',
    detectAndEnable: '检测并启用',
    detecting: '检测中…',
    recheckBridge: '重新检测',
    bridgeModelLabel: '默认模型 ID',
    bridgeEffortLabel: '默认思考深度',
    bridgeFallbackLabel: '周额度耗尽时自动回退模型',
    bridgeFallbackNone: '不回退（仅提示）',
    bridgeSaveConfig: '保存配置',
    configured: '已配置',
    notConfigured: '未配置'
  },
  projectSettings: {
    title: (name) => `项目设置 · ${name}`,
    workspacePath: '工作区目录',
    kbSectionTitle: '项目专属知识库'
  },
  citation: {
    titleFallback: (docId) => `引用溯源 · ${docId}`,
    sourceExcerpt: '引用原文片段',
    noLocalExcerpt: '该文档片段尚未缓存在本地视图，可在连接本地引擎时实时读取完整章节。',
    versionLineage: (count) => `版本演变链（共 ${count} 版）`,
    citedBadge: '本次引用'
  },
  dialogs: {
    openProjectTitle: '添加本地项目',
    openProjectSubtitle: '每个项目拥有独立的沙箱隔离、Agent 列表与专属知识库。',
    projectNameLabel: '项目名称（可选）',
    projectNamePlaceholder: '留空则自动使用文件夹名称',
    folderPathLabel: '本地文件夹路径',
    folderPathPlaceholder: '~/Projects/my-app',
    folderPathHint: '需指向本机已存在的文件夹。',
    openProjectSubmit: '添加项目',
    openingProject: '正在添加…',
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
    enable: 'Enable',
    disable: 'Disable',
    enabled: 'Enabled',
    disabled: 'Disabled',
    ready: 'Ready',
    unavailable: 'Unavailable',
    quotaExhausted: 'Weekly quota reached (auto-fallback active)',
    untitledChat: 'New Chat',
    expand: 'Expand',
    collapse: 'Collapse',
    comingSoon: 'Coming soon'
  },
  topbar: {
    toggleSidebar: 'Toggle sidebar',
    pendingApprovalCount: (count) => `${count} pending`
  },
  sidebar: {
    newChat: 'New Chat',
    chatsSection: 'Chats',
    projectsSection: 'Projects',
    addProject: 'Add local project',
    newProjectAgent: 'New Agent in this project',
    projectSettings: 'Project settings & knowledge',
    noProjects: 'Click + to add a local project',
    emptyChats: 'No standalone chats yet',
    teamBadge: (count) => `${count} in team`,
    leadRole: 'Lead',
    settings: 'Settings',
    noModelStatus: 'No model configured',
    serviceConnecting: 'Connecting to local service…',
    serviceDisconnected: 'Local service disconnected',
    renameChat: 'Rename',
    deleteChat: 'Delete'
  },
  stage: {
    setupTitle: 'Connect your first model',
    setupDesc: 'Add OpenAI, DeepSeek, Claude, or Gemini credentials, or opt in to local Codex CLI in Settings.',
    setupCta: 'Configure Model Providers',
    idleTitle: 'Select a conversation, or start a new one',
    idleNewChat: 'New Chat',
    idleAddProject: 'Add Local Project',
    needModelBanner: 'Enable at least one model below before starting a conversation.'
  },
  chat: {
    viewChat: 'Chat',
    viewTeam: (done, total) => `Team ${done}/${total}`,
    isolatedBranch: (branch) => `Branch · ${branch}`,
    inspectorBtn: 'Inspector',
    inspectorBtnActive: 'Inspecting',
    standaloneLabel: 'Standalone',
    you: 'You',
    streaming: 'Generating',
    thinkingSummary: (chars) => `Thought process (${chars} chars)`,
    fallbackBanner: (fromLabel, toModel, detail) =>
      `${fromLabel} hit quota or is unavailable — seamlessly switched to ${toModel}${detail ? ` · ${detail}` : ''}`,
    changesTitle: (count) => `Modified Files (${count})`
  },
  composer: {
    placeholderEnter: 'Message Fugue… (Enter to send, Shift+Enter for newline)',
    placeholderModEnter: 'Message Fugue… (⌘/Ctrl+Enter to send, Enter for newline)',
    noModelsHint: 'No models enabled yet · Open Settings to add a provider',
    goToSettings: 'Open Settings',
    modelAndEffort: 'Model',
    noModelOption: 'Enable a model in Settings',
    effortPrefix: 'Effort',
    worktreeToggle: 'Worktree',
    worktreeActive: 'Git worktree isolation enabled',
    contextRingTitle: (pct, used, limit) =>
      `Context ${pct}% (${used} / ${limit} sweet-spot) · Click to open Agent Inspector`,
    send: 'Send',
    slashTeamHint: '/team Form a team using natural language',
    slashNewHint: '/new Start a clean standalone chat'
  },
  approval: {
    title: 'Confirmation needed',
    requestedBy: (agentName) => `${agentName} wants to run:`,
    viewArgs: 'Inspect parameters',
    feedbackPlaceholder: 'Optional note if you decline (guides the agent)…',
    approve: 'Allow',
    reject: 'Decline & guide',
    switchToAgent: 'Open chat'
  },
  inspector: {
    title: 'Agent Inspector',
    subtitle: 'Context budget, cache & payload audit for this Agent',
    empty: 'No turns recorded for this Agent yet. Send a message to inspect live context usage and cache hit rate.',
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
      'Chats stay independent by default. Ask any Agent in plain language to team up with peers in the same project.',
    leadLabel: 'Lead',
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
    globalTitle: 'Global Knowledge Base',
    globalSubtitle: 'Available across all workspaces and chats with automatic version history',
    projectTitle: 'Project Knowledge Base',
    projectSubtitle: 'Scoped strictly to Agents inside this workspace',
    searchPlaceholder: 'Search titles, document IDs, or summaries…',
    statusAll: 'All versions',
    statusActive: 'Active',
    statusSuperseded: 'Superseded',
    collectionsTitle: 'Collections',
    timelineTitle: (count) => `Version History (${count})`,
    emptyResults: 'No matching documents.',
    inspectSource: 'Inspect',
    effectiveWindow: 'Effective',
    untilPresent: 'present',
    revisionsCount: (count) => `${count} revisions`
  },
  settings: {
    title: 'Settings',
    navGeneral: 'General',
    navProviders: 'Model Providers',
    navGlobalKb: 'Global Knowledge',
    appearanceLabel: 'Appearance',
    appearanceHint: 'Follows your OS light or dark mode by default',
    themeSystem: 'System',
    themeLight: 'Light',
    themeDark: 'Dark',
    languageLabel: 'Language',
    languageHint: 'Matches your OS language by default',
    langSystem: 'System',
    langZh: '简体中文',
    langEn: 'English',
    sendKeyLabel: 'Send shortcut',
    sendKeyHint: 'IME composition protection prevents accidental sends while typing CJK characters',
    sendEnter: 'Enter to send · Shift+Enter for newline',
    sendModEnter: '⌘/Ctrl+Enter to send · Enter for newline',
    providersGroupApi: 'API Providers',
    providersGroupCli: 'Local CLI Bridges',
    providersGroupOauth: 'Official OAuth',
    providerCustomName: 'Custom OpenAI-Compatible',
    providerOauthName: 'Official OAuth Sign-In',
    providerOauthDesc: 'Direct OAuth sign-in for ChatGPT / Claude subscriptions is coming soon.',
    baseUrlLabel: 'Base URL',
    apiKeyLabel: 'API Key',
    apiKeyPlaceholderNew: 'Paste API key…',
    apiKeyPlaceholderRotate: 'Enter new key to replace (stored encrypted)…',
    saveCredential: 'Save Key',
    clearCredential: 'Clear',
    fetchModels: 'Fetch Models',
    fetchingModels: 'Fetching…',
    fetchSuccess: (count, source) =>
      source === 'remote'
        ? `Fetched ${count} models from endpoint`
        : `Loaded ${count} catalog models`,
    modelsListTitle: 'Models',
    noModelsYet: 'Click Fetch Models or add a model ID below.',
    manualModelPlaceholder: 'Add model ID manually (e.g. deepseek-chat)…',
    addManualModel: 'Add',
    modelSettingsTitle: (name) => `Model Tuning · ${name}`,
    maxContextLabel: 'Max Context Window (Tokens)',
    sweetSpotLabel: 'Effective Context Sweet-Spot',
    maxOutputLabel: 'Max Output Reserve',
    trustDomainLabel: 'Trust & Knowledge Clearance Policy',
    triggerPreview: (tokens) =>
      `Drift-free incremental compaction triggers at ~${tokens} input tokens`,
    bridgeOptInDesc:
      'Disabled by default — Fugue never scans your machine silently. Click Detect & Enable only when you want to connect this local CLI.',
    detectAndEnable: 'Detect & Enable',
    detecting: 'Detecting…',
    recheckBridge: 'Re-check',
    bridgeModelLabel: 'Default Model ID',
    bridgeEffortLabel: 'Default Reasoning Effort',
    bridgeFallbackLabel: 'Auto-Fallback Native Model',
    bridgeFallbackNone: 'None (notify only)',
    bridgeSaveConfig: 'Save Bridge Config',
    configured: 'Configured',
    notConfigured: 'Not configured'
  },
  projectSettings: {
    title: (name) => `Project Settings · ${name}`,
    workspacePath: 'Workspace Path',
    kbSectionTitle: 'Project Knowledge Base'
  },
  citation: {
    titleFallback: (docId) => `Source · ${docId}`,
    sourceExcerpt: 'Cited Excerpt',
    noLocalExcerpt: 'Excerpt not cached locally; full text loads when connected to the local engine.',
    versionLineage: (count) => `Revision History (${count})`,
    citedBadge: 'Cited'
  },
  dialogs: {
    openProjectTitle: 'Add Local Project',
    openProjectSubtitle: 'Each workspace keeps isolated files, Agents, and project knowledge.',
    projectNameLabel: 'Project name (optional)',
    projectNamePlaceholder: 'Defaults to folder name',
    folderPathLabel: 'Local folder path',
    folderPathPlaceholder: '~/Projects/my-app',
    folderPathHint: 'Must point to an existing local directory.',
    openProjectSubmit: 'Add Project',
    openingProject: 'Adding…',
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
  if (engine === 'bridge:codex') return 'Codex CLI';
  if (engine === 'bridge:opencode') return 'OpenCode';
  return locale === 'zh-CN' ? 'API 直连' : 'Direct API';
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
        return '本地 CLI 桥接';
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
      return 'Local CLI bridge';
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
