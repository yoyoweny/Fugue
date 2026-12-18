import type { Messages } from '../types';
import { ZH_CN_CHAT } from './chat';
import { ZH_CN_COMMON } from './common';
import { ZH_CN_SETTINGS } from './settings';
import { ZH_CN_SYNC } from './sync';
import { ZH_CN_WORKBENCH } from './workbench';

export const ZH_CN: Messages = {
  ...ZH_CN_COMMON,
  ...ZH_CN_CHAT,
  ...ZH_CN_WORKBENCH,
  ...ZH_CN_SETTINGS,
  ...ZH_CN_SYNC
};
