import { useState } from 'react';
import { GroupRow } from '@joepittsy/ui';
import { applyUpdate, checkForUpdate, useUpdateReady, type CheckResult } from '../pwa/updates';
import styles from './UpdateCheck.module.css';

const SAID: Record<Exclude<CheckResult, 'ready'>, string> = {
  current: 'You’re up to date.',
  failed: 'Couldn’t check. Try again when you’re online.',
  unsupported: 'This browser updates Storyshelf by itself when you reload.',
};

/** Settings > About: ask for a new release now, and move to it. */
export function UpdateCheck() {
  const ready = useUpdateReady();
  const [checking, setChecking] = useState(false);
  const [said, setSaid] = useState<string | null>(null);

  if (ready) return <GroupRow label="Update Storyshelf" value="New version ready" onClick={applyUpdate} />;
  return (
    <div>
      <GroupRow
        label={checking ? 'Checking…' : 'Check for updates'}
        disabled={checking}
        busy={checking}
        onClick={() => {
          setChecking(true);
          setSaid(null);
          void checkForUpdate().then((r) => {
            setChecking(false);
            if (r !== 'ready') setSaid(SAID[r]);
          });
        }}
      />
      <div role="status" className={styles.note}>
        {said}
      </div>
    </div>
  );
}
