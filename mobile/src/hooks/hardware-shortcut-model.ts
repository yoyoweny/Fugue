export type HardwareShortcutAction =
  | 'new_chat'
  | 'open_command_palette'
  | 'toggle_left_sidebar'
  | 'toggle_right_workbench'
  | 'open_settings'
  | 'dismiss_top_modal'
  | 'send_message'
  | 'steer_message';

export interface HardwareShortcutHandlers {
  onNewChat?: () => void;
  onOpenCommandPalette?: () => void;
  onToggleLeftSidebar?: () => void;
  onToggleRightWorkbench?: () => void;
  onOpenSettings?: () => void;
  onDismissTopModal?: () => void;
  onSendMessage?: () => void;
  onSteerMessage?: () => void;
}

const SHORTCUT_HANDLER_KEY: Readonly<Record<HardwareShortcutAction, keyof HardwareShortcutHandlers>> = {
  new_chat: 'onNewChat',
  open_command_palette: 'onOpenCommandPalette',
  toggle_left_sidebar: 'onToggleLeftSidebar',
  toggle_right_workbench: 'onToggleRightWorkbench',
  open_settings: 'onOpenSettings',
  dismiss_top_modal: 'onDismissTopModal',
  send_message: 'onSendMessage',
  steer_message: 'onSteerMessage'
};

/**
 * Pure dispatcher translating iOS `UIKeyCommand` action identifiers into React handlers.
 * Returns `false` for unrecognized actions (safely ignores bare `Enter` / unrelated keys).
 */
export function dispatchHardwareShortcutAction(
  action: string | undefined,
  handlers: HardwareShortcutHandlers
): boolean {
  if (!action) return false;
  const handlerKey = SHORTCUT_HANDLER_KEY[action as HardwareShortcutAction];
  if (!handlerKey) return false;
  handlers[handlerKey]?.();
  return true;
}
