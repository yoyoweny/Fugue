import type { CommonDomainMessages } from '../types';

export const ZH_CN_COMMON: CommonDomainMessages = {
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
    quotaExhausted: '本周额度已满（已自动切换模型）',
    untitledChat: '新对话',
    expand: '展开',
    collapse: '收起',
    comingSoon: '暂未开放'
  },
  topbar: {
    toggleSidebar: '切换侧边栏',
    pendingApprovalCount: (count) => `${count} 项待确认`,
    viewSwitcherLabel: '对话或协作视图'
  },
  daemon: {
    daemonErrorTitle: '本地引擎未能启动',
    daemonErrorDetail: 'Fugue 无法连接本地引擎，请检查下方诊断信息后重启本地引擎。',
    daemonRestart: '重启本地引擎',
    daemonRetrying: '正在重启本地引擎…'
  },
  sidebar: {
    newChat: '新对话',
    chatsSection: '对话',
    projectsSection: '项目',
    addProject: '添加本地项目',
    newProjectAgent: '在此项目新建对话',
    draftAgent: '新对话（草稿）',
    emptyProjectHint: '新建对话',
    projectSettings: '项目设置与知识库',
    noProjects: '添加本地项目',
    emptyChats: '暂无对话',
    teamBadge: (count) => `${count} 人协作`,
    leadRole: '主控',
    settings: '设置',
    noModelStatus: '未配置模型',
    connectionLost: '连接已中断',
    retryConnection: '重试',
    daemonOffline: '本地引擎已离线',
    restartDaemon: '重启',
    renameChat: '重命名',
    deleteChat: '删除对话',
    moreActions: '更多操作',
    pinChat: '置顶对话',
    unpinChat: '取消置顶',
    copyAgentId: '复制会话 ID',
    agentIdCopied: '已复制会话 ID',
    copyChatTitle: '复制对话标题',
    chatTitleCopied: '已复制对话标题',
    forkChat: '分叉新对话',
    filterChatsPlaceholder: '筛选对话…',
    clearFilter: '清除筛选',
    noFilteredChats: '未找到匹配的对话',
    dirtyWorktreeDeleteTitle: '检测到独立分支工作区未保存改动',
    dirtyWorktreeDeleteDesc: (branch) =>
      branch
        ? `分支 ${branch} 的独立分支工作区中存在尚未提交或尚未合并的本地代码，请选择处理方式：`
        : '该对话关联的独立分支工作区中存在尚未提交或尚未合并的本地代码，请选择处理方式：',
    dirtyWorktreeFilesSummary: (dirtyCount, untrackedCount, unmergedCount) => {
      const parts: string[] = [];
      if (dirtyCount > 0) parts.push(`${dirtyCount} 个已修改文件`);
      if (untrackedCount > 0) parts.push(`${untrackedCount} 个未跟踪文件`);
      if (unmergedCount > 0) parts.push(`${unmergedCount} 个未合并提交`);
      return parts.join(' · ');
    },
    dirtyWorktreeUninspectable: '无法检查该独立分支工作区的 Git 状态，默认按存在未保存改动保护。',
    keepWorktreeDeleteChat: '仅删除对话（保留代码）',
    discardWorktreeDeleteChat: '彻底删除并丢弃改动'
  },
  stage: {
    setupTitle: '连接模型即可开始',
    setupDesc: '扫描并连接本机智能体，或添加 API 密钥 / 登录账号后即可开始对话。',
    setupCta: '配置模型或本地引擎',
    idleTitle: '选择一个对话，或从左侧开始',
    startNewWork: '开始新的工作',
    idleNewChat: '新建对话',
    idleAddProject: '打开本地项目',
    needModelBanner: '请先启用至少一个模型，随后即可开始对话。',
    draftReadyTitle: '新对话',
    draftReadySubtitle: '可先选择归属项目与分支，发出第一条消息即创建对话。',
    projectDraftHeading: (projectName) => `在 ${projectName} 开始新任务`,
    createsAgentOnFirstMessage: '发送首条消息后创建新会话',
    localFolderTag: '非 Git 目录',
    standaloneDraftTitle: '新对话',
    standaloneDraftSubtitle: '临时问答、方案讨论或快速起草；可在下方随时关联本地项目。',
    projectDraftBreadcrumb: '新项目草稿',
    standaloneDraftBreadcrumb: '新对话草稿',
    sidebarDraftAgent: '新对话（草稿）',
    connectModelToStart: '连接本机智能体或模型',
    scanLocalAgents: '一键扫描本机智能体',
    scanningLocalAgents: '正在扫描本机智能体…',
    addApiKeyOrSignIn: '添加 API 密钥或登录账号',
    scanNoneFoundHint: '未发现已就绪的本机智能体，可先添加 API 密钥或登录账号开始使用。',
    scanAuthRequiredHint: (agents) => `检测到 ${agents} 需要登录授权，请先在终端完成登录后重试，或添加 API 密钥。`,
    configureModelOrEngine: '配置模型或本地引擎',
    signInToSyncConfig: '登录账号同步配置',
    howCanIHelp: '有什么可以帮你？',
    backToBottom: '回到底部',
    projectStarters: {
      exploreProject: {
        title: '快速熟悉项目架构',
        prompt: '请快速熟悉当前项目：梳理目录结构、核心技术栈、主要模块职责以及本地运行与测试方式。'
      },
      reviewRecentChanges: {
        title: '查看近期代码改动',
        prompt: '请检查当前仓库的 Git 状态与近期提交记录，总结最近正在进行的工作与潜在风险。'
      },
      diagnoseBug: {
        title: '排查问题或定位 Bug',
        prompt: '帮我定位并修复一个问题：'
      },
      planFeature: {
        title: '规划并实现新功能',
        prompt: '帮我规划并实现以下需求：'
      }
    },
    standaloneStarters: {
      compareArchitectures: {
        title: '架构与方案权衡',
        prompt: '帮我对比以下技术方案的利弊与选型建议：'
      },
      reviewRefactor: {
        title: '代码评审与重构建议',
        prompt: '请帮我评审以下代码的潜在问题并给出重构建议：'
      },
      explainError: {
        title: '解释一段报错或日志',
        prompt: '帮我分析以下报错或日志的根因与修复方向：'
      }
    }
  },
  citation: {
    titleFallback: (docId) => `引用溯源 · ${docId}`,
    sourceExcerpt: '引用原文',
    noLocalExcerpt: '该片段暂未缓存在本地，连接后可读取完整章节。',
    versionLineage: (count) => `历史版本（共 ${count} 版）`,
    citedBadge: '当前引用'
  },
  dialogs: {
    openProjectTitle: '添加本地项目',
    openProjectSubtitle: '关联本地代码目录，独立管理该项目的对话、文件权限与专属知识库。',
    projectNameLabel: '项目名称（可选）',
    projectNamePlaceholder: '留空则默认使用文件夹名',
    folderPathLabel: '本地目录路径',
    folderPathPlaceholder: '~/Projects/my-app',
    folderPathHint: '支持绝对路径或以 ~/ 开头的本地目录路径。',
    openProjectSubmit: '添加项目',
    openingProject: '添加中…',
    pickFromOs: '选择本地文件夹…'
  },
  updater: {
    sectionTitle: '软件更新',
    currentVersion: (version) => `当前版本 v${version}`,
    checkNow: '检查更新',
    checking: '正在检查更新…',
    upToDate: '已是最新版本',
    upToDateToast: (version) => (version ? `当前已是最新版本 v${version}` : '当前已是最新版本'),
    checkFailedToast: '检查更新失败',
    toastOk: '好',
    toastRetry: '重试',
    available: (version) => `发现新版本 v${version}`,
    downloading: (version, percent) =>
      percent !== undefined ? `正在下载 v${version} (${percent}%)` : `正在下载 v${version}…`,
    readyTitle: (version) => `v${version} 已就绪，重启即可完成更新`,
    readySidebarCta: (version) => `v${version} 已就绪 · 重启并更新`,
    availableSidebarCta: (version) => `下载新版本 v${version}`,
    updateReadyInline: (version) => `新版本 v${version} 已就绪 · 重启更新`,
    downloadNow: '下载更新',
    downloadFromGithub: '前往 GitHub 下载',
    restartToUpdate: '立即重启并更新',
    restarting: '正在安装并重启…',
    autoDownloadLabel: '后台自动下载更新',
    autoDownloadDesc: '检测到新版本时在后台静默下载，准备好后再由你决定何时重启安装',
    releaseNotes: '更新说明',
    readOnlyVolumeHint:
      '当前正在只读磁盘映像中运行。请先将 Fugue.app 拖入「应用程序」文件夹后，再使用应用内自动更新。',
    manualInstallHint:
      '当前 macOS 预览包未包含 Apple Developer ID 签名，无法使用应用内自动覆盖安装。请前往 GitHub Releases 下载新版 DMG 并拖入「应用程序」完成升级。',
    unavailableInWeb: '应用内自动更新仅在桌面客户端中可用。'
  }
};
