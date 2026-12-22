import { useNavigate } from 'react-router';
import { Tabs } from '@joepittsy/ui';
import { LIBRARY_SECTIONS, visibleSections } from '../api/bookLists';
import type { SectionKey } from '../api/bookLists';
import { withLibrary } from '../api/people';
import { haptic } from '../haptics/haptics';
import { useGlassBarInUse } from '../glassBar/state';

const PEOPLE = [
  { key: 'authors', label: 'Authors', path: '/authors' },
  { key: 'narrators', label: 'Narrators', path: '/narrators' },
];

interface Props {
  current: SectionKey | 'authors' | 'narrators';
  libraryId: string | undefined;
  counts: { collections?: number; playlists?: number };
}

/**
 * Books, Collections and Playlists: the Library tab's own sections, as History has its own. Only there when the library
 * has collections or playlists; otherwise nothing at all. With the iPhone app's native tab bar (which has no tab for
 * them) Authors and Narrators join the row, and it is always there.
 */
export function LibrarySections({ current, libraryId, counts }: Props) {
  const navigate = useNavigate();
  const glass = useGlassBarInUse();
  const lists = visibleSections(current as SectionKey, counts);
  const sections = glass ? [...(lists.length ? lists : LIBRARY_SECTIONS.slice(0, 1)), ...PEOPLE] : lists;
  if (sections.length === 0) return null;
  return (
    <Tabs
      variant="segmented"
      label="Library sections"
      current={current}
      items={sections.map((s) => ({ key: s.key, label: s.label, href: withLibrary(s.path, libraryId) }))}
      onNavigate={(href) => {
        haptic('tick');
        void navigate(href);
      }}
    />
  );
}
