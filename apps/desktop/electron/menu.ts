import { app, Menu, shell, type BrowserWindow, type MenuItemConstructorOptions } from 'electron';
import { resolvePersistentDataDir } from './paths';

export type MenuFrontendActionId =
  | 'check-updates'
  | 'open-settings'
  | 'new-chat'
  | 'open-project'
  | 'toggle-sidebar'
  | 'toggle-right-panel';

interface MenuLabels {
  appName: string;
  about: string;
  checkUpdates: string;
  settings: string;
  services: string;
  hide: string;
  hideOthers: string;
  showAll: string;
  quit: string;
  fileMenu: string;
  newChat: string;
  openProject: string;
  closeWindow: string;
  editMenu: string;
  undo: string;
  redo: string;
  cut: string;
  copy: string;
  paste: string;
  selectAll: string;
  viewMenu: string;
  toggleSidebar: string;
  toggleRightPanel: string;
  fullscreen: string;
  windowMenu: string;
  minimize: string;
  zoom: string;
  helpMenu: string;
  openGithub: string;
  openReleases: string;
  revealDataDir: string;
}

function isChineseLocale(locale: string): boolean {
  return locale.trim().toLowerCase().startsWith('zh');
}

function getMenuLabels(locale: string): MenuLabels {
  if (isChineseLocale(locale)) {
    return {
      appName: 'Fugue',
      about: '关于 Fugue',
      checkUpdates: '检查更新…',
      settings: '设置…',
      services: '服务',
      hide: '隐藏 Fugue',
      hideOthers: '隐藏其他',
      showAll: '全部显示',
      quit: '退出 Fugue',
      fileMenu: '文件',
      newChat: '新建对话',
      openProject: '打开本地项目…',
      closeWindow: '关闭窗口',
      editMenu: '编辑',
      undo: '撤销',
      redo: '重做',
      cut: '剪切',
      copy: '拷贝',
      paste: '粘贴',
      selectAll: '全选',
      viewMenu: '显示',
      toggleSidebar: '切换侧边栏',
      toggleRightPanel: '切换右侧面板',
      fullscreen: '进入全屏',
      windowMenu: '窗口',
      minimize: '最小化',
      zoom: '缩放',
      helpMenu: '帮助',
      openGithub: 'GitHub 仓库',
      openReleases: '版本发布说明',
      revealDataDir:
        process.platform === 'darwin'
          ? '在访达中打开数据与日志目录'
          : '打开数据与日志目录'
    };
  }

  return {
    appName: 'Fugue',
    about: 'About Fugue',
    checkUpdates: 'Check for Updates…',
    settings: 'Settings…',
    services: 'Services',
    hide: 'Hide Fugue',
    hideOthers: 'Hide Others',
    showAll: 'Show All',
    quit: 'Quit Fugue',
    fileMenu: 'File',
    newChat: 'New Chat',
    openProject: 'Open Local Project…',
    closeWindow: 'Close Window',
    editMenu: 'Edit',
    undo: 'Undo',
    redo: 'Redo',
    cut: 'Cut',
    copy: 'Copy',
    paste: 'Paste',
    selectAll: 'Select All',
    viewMenu: 'View',
    toggleSidebar: 'Toggle Sidebar',
    toggleRightPanel: 'Toggle Right Panel',
    fullscreen: 'Enter Full Screen',
    windowMenu: 'Window',
    minimize: 'Minimize',
    zoom: 'Zoom',
    helpMenu: 'Help',
    openGithub: 'Fugue on GitHub',
    openReleases: 'Release Notes',
    revealDataDir: 'Open Data & Logs Folder'
  };
}

export class ElectronAppMenuController {
  private currentLocale: string;
  private getWindow: () => BrowserWindow | null;

  constructor(getWindow: () => BrowserWindow | null) {
    this.getWindow = getWindow;
    this.currentLocale = app.getLocale() || 'en';
  }

  private emitFrontendAction(actionId: MenuFrontendActionId): void {
    const win = this.getWindow();
    if (!win || win.isDestroyed()) {
      return;
    }
    if (win.isMinimized()) {
      win.restore();
    }
    win.show();
    win.focus();
    if (!win.webContents.isDestroyed()) {
      win.webContents.send('menu:action', actionId);
    }
  }

  install(locale?: string): void {
    if (locale && locale.trim()) {
      this.currentLocale = locale.trim();
    }
    const labels = getMenuLabels(this.currentLocale);
    const isMac = process.platform === 'darwin';

    const template: MenuItemConstructorOptions[] = [];

    if (isMac) {
      template.push({
        label: labels.appName,
        submenu: [
          { role: 'about', label: labels.about },
          {
            label: labels.checkUpdates,
            click: () => this.emitFrontendAction('check-updates')
          },
          { type: 'separator' },
          {
            label: labels.settings,
            accelerator: 'CmdOrCtrl+,',
            click: () => this.emitFrontendAction('open-settings')
          },
          { type: 'separator' },
          { role: 'services', label: labels.services },
          { type: 'separator' },
          { role: 'hide', label: labels.hide },
          { role: 'hideOthers', label: labels.hideOthers },
          { role: 'unhide', label: labels.showAll },
          { type: 'separator' },
          { role: 'quit', label: labels.quit }
        ]
      });
    }

    template.push({
      label: labels.fileMenu,
      submenu: [
        {
          label: labels.newChat,
          accelerator: 'CmdOrCtrl+N',
          click: () => this.emitFrontendAction('new-chat')
        },
        {
          label: labels.openProject,
          accelerator: 'CmdOrCtrl+O',
          click: () => this.emitFrontendAction('open-project')
        },
        ...(!isMac
          ? ([
              { type: 'separator' },
              {
                label: labels.settings,
                accelerator: 'CmdOrCtrl+,',
                click: () => this.emitFrontendAction('open-settings')
              },
              {
                label: labels.checkUpdates,
                click: () => this.emitFrontendAction('check-updates')
              }
            ] satisfies MenuItemConstructorOptions[])
          : []),
        { type: 'separator' },
        { role: isMac ? 'close' : 'quit', label: isMac ? labels.closeWindow : labels.quit }
      ]
    });

    template.push({
      label: labels.editMenu,
      submenu: [
        { role: 'undo', label: labels.undo },
        { role: 'redo', label: labels.redo },
        { type: 'separator' },
        { role: 'cut', label: labels.cut },
        { role: 'copy', label: labels.copy },
        { role: 'paste', label: labels.paste },
        { role: 'selectAll', label: labels.selectAll }
      ]
    });

    template.push({
      label: labels.viewMenu,
      submenu: [
        {
          label: labels.toggleSidebar,
          accelerator: 'CmdOrCtrl+B',
          click: () => this.emitFrontendAction('toggle-sidebar')
        },
        {
          label: labels.toggleRightPanel,
          accelerator: 'CmdOrCtrl+I',
          click: () => this.emitFrontendAction('toggle-right-panel')
        },
        { type: 'separator' },
        { role: 'togglefullscreen', label: labels.fullscreen },
        ...(!app.isPackaged
          ? ([
              { type: 'separator' },
              { role: 'reload' },
              { role: 'toggleDevTools' }
            ] satisfies MenuItemConstructorOptions[])
          : [])
      ]
    });

    template.push({
      label: labels.windowMenu,
      submenu: [
        { role: 'minimize', label: labels.minimize },
        ...(isMac ? ([{ role: 'zoom', label: labels.zoom }] satisfies MenuItemConstructorOptions[]) : []),
        { type: 'separator' },
        { role: 'close', label: labels.closeWindow }
      ]
    });

    template.push({
      label: labels.helpMenu,
      role: 'help',
      submenu: [
        {
          label: labels.openGithub,
          click: () => {
            void shell.openExternal('https://github.com/yoyoweny/Fugue');
          }
        },
        {
          label: labels.openReleases,
          click: () => {
            void shell.openExternal('https://github.com/yoyoweny/Fugue/releases');
          }
        },
        { type: 'separator' },
        {
          label: labels.revealDataDir,
          click: () => {
            void shell.openPath(resolvePersistentDataDir());
          }
        }
      ]
    });

    const menu = Menu.buildFromTemplate(template);
    Menu.setApplicationMenu(menu);
  }

  setLocale(locale: string): void {
    const clean = locale.trim();
    if (!clean) {
      return;
    }
    this.install(clean);
  }
}
