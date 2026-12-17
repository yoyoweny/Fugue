import React from 'react';
import { NotificationsSettingsScreen } from './NotificationsSettingsScreen';
import type { SettingsSubScreenCommonProps } from './SettingsShared';

export function VoiceHapticsScreen(props: SettingsSubScreenCommonProps) {
  return <NotificationsSettingsScreen {...props} />;
}
