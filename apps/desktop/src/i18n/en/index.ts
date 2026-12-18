import type { Messages } from '../types';
import { EN_CHAT } from './chat';
import { EN_COMMON } from './common';
import { EN_SETTINGS } from './settings';
import { EN_SYNC } from './sync';
import { EN_WORKBENCH } from './workbench';

export const EN: Messages = {
  ...EN_COMMON,
  ...EN_CHAT,
  ...EN_WORKBENCH,
  ...EN_SETTINGS,
  ...EN_SYNC
};
