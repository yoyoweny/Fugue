import type { MobileStrings } from '../types';
import { EN_US_COMMON } from './common';
import { EN_US_CHAT } from './chat';
import { EN_US_SETTINGS } from './settings';
import { EN_US_SYNC } from './sync';

export const EN_US: MobileStrings = {
  ...EN_US_COMMON,
  ...EN_US_CHAT,
  ...EN_US_SETTINGS,
  ...EN_US_SYNC
};
