/** Running as the iPhone app (Capacitor serves it from its own scheme), not in a browser. Loads nothing native. */
export const inNativeApp = (): boolean => typeof location !== 'undefined' && location.protocol === 'capacitor:';
