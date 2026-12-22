import { LargeTitle } from '../frame/LargeTitle';
import type { CSSProperties } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router';
import { GroupRow, RowGroup, Select, SwitchRow, UserAvatar, useMediaQuery, useToast } from '@joepittsy/ui';
import { getStatus, restoreSession } from '../api/auth';
import { pickLibrary, storeLibrary, storedLibrary, useLibraries } from '../api/libraries';
import { DownloadsCard } from '../components/DownloadsCard';
import { downloadsSupported } from '../downloads';
import { InstallCard } from '../frame/InstallCard';
import { UpdateCheck } from '../frame/UpdateCheck';
import { offersInstall, useInstall } from '../frame/install';
import { ShortcutList } from '../frame/ShortcutList';
import { useSignOut } from '../frame/useSignOut';
import { useBookSpeedCount } from '../player/bookSpeeds';
import { haptic } from '../haptics/haptics';
import { inNativeApp } from '../native';
import { usePlayer } from '../player/engine';
import { SKIP_OPTIONS } from '../player/settings';
import styles from './Settings.module.css';

const skipOptions = SKIP_OPTIONS.map((n) => ({ value: String(n), label: `${n} seconds` }));
// Every speed the player's speed control can set, 0.5× to 3.0× in tenths, so whatever was chosen there is listed here.
const speedOptions = Array.from({ length: 26 }, (_, i) => (5 + i) / 10).map((r) => ({
  value: r.toFixed(1),
  label: `${r.toFixed(1)}×`,
}));
const appVersion = __APP_COMMIT__ ? `${__APP_VERSION__} (${__APP_COMMIT__})` : __APP_VERSION__;

// No input that can hover and nothing finer than a finger: a phone, or a tablet with no trackpad or mouse. There is no
// keyboard to press shortcuts on there (an iPad with a keyboard but no trackpad can't be told apart, so it loses them).
const TOUCH_ONLY = '(any-hover: none) and (any-pointer: coarse)';

/** Settings: the account, how playback skips, the downloads, installing the app, the keyboard shortcuts, and which versions are running. A route in the frame, so it has its own tab. */
export function Settings() {
  const { data: user } = useQuery({ queryKey: ['session'], queryFn: restoreSession, staleTime: Infinity });
  const { data: server } = useQuery({ queryKey: ['status'], queryFn: getStatus, staleTime: Infinity });
  const {
    skipBack,
    skipForward,
    setSkip,
    defaultRate,
    setDefaultRate,
    resetBookSpeeds,
    rewindOnResume,
    setRewindOnResume,
  } = usePlayer();
  const bookSpeeds = useBookSpeedCount();
  const { showToast } = useToast();
  const resetSpeeds = () => {
    const undo = resetBookSpeeds();
    showToast('Every book is back on the default speed', 'info', {
      action: { label: 'Undo', shortcutKey: 'u', onClick: undo },
      durationMs: 8000,
      replaceKey: 'reset-book-speeds',
    });
  };
  const { ask, dialog } = useSignOut();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { data: libs = [] } = useLibraries();
  const current = pickLibrary(libs, params.get('library'), storedLibrary());
  const touchOnly = useMediaQuery(TOUCH_ONLY);
  const choosesLibrary = libs.length > 1 && !!current;
  const installs = offersInstall(useInstall().route);
  // Wide, Playback takes the left column and the other cards stack on the right. Playback spans their rows, and the
  // last of those rows soaks up any height Playback has over them, so the right column never opens gaps between cards.
  const sideCards = 2 + (downloadsSupported() ? 1 : 0) + (touchOnly ? 0 : 1) + (installs ? 1 : 0);
  return (
    <main className={styles.page}>
      <LargeTitle>Settings</LargeTitle>
      <div className={styles.cards} style={{ '--side-rows': sideCards - 1 } as CSSProperties}>
        <RowGroup title="Account" className={styles.side}>
          {user && (
            <GroupRow
              lead={<UserAvatar name={user.username} className={styles.avatar} />}
              label={user.username}
              value="Signed in"
            />
          )}
          {/* The top bar's picker is not on a phone, so a household with several libraries chooses here. */}
          {choosesLibrary && (
            <Select
              variant="row"
              label="Library"
              value={current}
              options={libs.map((l) => ({ value: l.id, label: l.name }))}
              onChange={(id) => {
                storeLibrary(id);
                void navigate(`/settings?library=${encodeURIComponent(id)}`, { replace: true });
              }}
            />
          )}
          <GroupRow label="Sign out" danger onClick={ask} />
        </RowGroup>

        <div className={`${styles.playback} ${styles.stack}`}>
          <RowGroup
            title="Playback"
            footer="A speed you set on the player stays with that book on this device. Other books play at the default."
          >
            <Select
              variant="row"
              label="Default speed"
              value={defaultRate.toFixed(1)}
              options={speedOptions}
              onChange={(v) => setDefaultRate(Number(v))}
            />
            {bookSpeeds > 0 && <GroupRow label="Reset all book speeds" onClick={resetSpeeds} />}
          </RowGroup>
          <RowGroup footer={touchOnly ? undefined : 'The Left and Right keys skip by the same amounts.'}>
            <Select
              variant="row"
              label="Skip back"
              value={String(skipBack)}
              options={skipOptions}
              onChange={(v) => setSkip(Number(v), skipForward)}
            />
            <Select
              variant="row"
              label="Skip forward"
              value={String(skipForward)}
              options={skipOptions}
              onChange={(v) => setSkip(skipBack, Number(v))}
            />
          </RowGroup>
          <RowGroup footer="Goes back a few seconds, up to 30 seconds after a long pause, so you can pick up the thread.">
            <SwitchRow
              label="Rewind after a pause"
              checked={rewindOnResume}
              onChange={(on) => {
                haptic('tick');
                setRewindOnResume(on);
              }}
            />
          </RowGroup>
        </div>

        <DownloadsCard className={styles.side} />

        <InstallCard className={styles.side} />

        {!touchOnly && (
          <RowGroup title="Keyboard shortcuts" className={styles.side}>
            <div className={styles.shortcuts}>
              <ShortcutList />
            </div>
          </RowGroup>
        )}

        <RowGroup title="About" className={styles.side}>
          <GroupRow label="Storyshelf" value={appVersion} />
          {server && <GroupRow label="Audiobookshelf" value={server.serverVersion} />}
          {/* The iPhone app is updated by Apple, not by itself. */}
          {!inNativeApp() && <UpdateCheck />}
          <GroupRow label="GitHub" href="https://github.com/JoePittsy/Storyshelf" />
          {/* On the phone, where the installed app has no address bar to type /debug into. */}
          <GroupRow label="Player log" href="/debug" onNavigate={(to) => void navigate(to)} />
          <GroupRow label="Storage test" href="/debug/storage" onNavigate={(to) => void navigate(to)} />
        </RowGroup>
      </div>
      {dialog}
    </main>
  );
}
