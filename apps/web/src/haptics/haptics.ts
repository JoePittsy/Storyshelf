// Taps you can feel, in the iPhone app only. The web has no haptics on iPhone (Safari has no vibration API), so until the
// app installs its native driver (install.ts) every call here does nothing. Each kind is Apple's meaning for it:
//   tap       a light impact: a button that acts at once (Play, a skip, a chapter jump)
//   thud      a medium impact: something settles into place (the player sheet let go and closing)
//   tick      a selection change: moving through a set of values (a chapter mark under a scrubbing finger, a mode)

/** tap and thud: a light or firmer press; tick: a picker's detent; success and error: how something you started ended. */
export type HapticKind = 'tap' | 'thud' | 'tick' | 'success' | 'error';
export type HapticDriver = (kind: HapticKind) => void;

let driver: HapticDriver | null = null;

/** The app's native driver, set once at start-up. */
export function setHaptics(d: HapticDriver | null): void {
  driver = d;
}

/** Plays a haptic where the device has them; never throws. */
export function haptic(kind: HapticKind): void {
  try {
    driver?.(kind);
  } catch {
    // A haptic is a nicety: never let one break the control that asked for it.
  }
}
