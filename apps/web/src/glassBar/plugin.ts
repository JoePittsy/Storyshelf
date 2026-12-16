// The glass bar's JavaScript side: loaded only by install.ts, so the main bundle never carries @capacitor/core.
import { registerPlugin } from '@capacitor/core';
import type { GlassBarPlugin } from './state';

export const GlassBar = registerPlugin<GlassBarPlugin>('GlassBar');
