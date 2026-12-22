/**
 * The parents' wall settings page (run ISA wall-kit, build
 * plan A-R2; approved mockup beats-9-parents.html): the hub lists the
 * sections that are on, and a section's address draws that section alone.
 * App.tsx routes here only while wallSettingsPage says the address is a page.
 *
 * The hub (approved mockup var/mockup-wall-settings.html): the ready sections
 * in their order, as rows on two cream cards, the coin's and the wall's, each
 * row its section's name and the line its own page opens with.
 */
import type { Person } from '../../api.ts';
import { kidsOff, words as houseWords } from '../../words.ts';
import { WALL_SETTINGS_PATH, WALL_SETTINGS_SECTIONS, type WallSettingsSection } from './sections.ts';
import './wall-settings.css';

export function WallSettings({ me, page, go }: { me: Person; page: string; go: (href: string) => void }) {
  const ready = WALL_SETTINGS_SECTIONS.filter((section) => section.ready);
  // Kids off, nobody asks: everyone finishes their own on My Koin, so the hub has no Asks row.
  const on = kidsOff() ? ready.filter((section) => section.id !== 'asks') : ready;
  const open = page === 'hub' ? null : ready.find((section) => section.id === page);
  if (open) return <open.Section me={me} go={go} />;
  const groups: { id: WallSettingsSection['group']; head: string }[] = [
    { id: 'koin', head: houseWords().coinName },
    { id: 'wall', head: 'The wall' },
  ];
  return (
    <section className="wall-settings" aria-label="The kitchen wall">
      <div className="page-head">
        <h1 className="page-title">The kitchen wall</h1>
        <p className="page-subtitle">what the wall shows, and who may use it</p>
        <div className="page-rule" />
      </div>
      <div className="ws-hub">
        {groups.map((group) => {
          const rows = on.filter((section) => section.group === group.id);
          if (rows.length === 0) return null;
          return (
            <section className="ws-hub-group" key={group.id} aria-label={group.head}>
              <h2 className="ws-hub-head">{group.head}</h2>
              <ul className="ws-hub-list">
                {rows.map((section) => (
                  <li key={section.id}>
                    <a href={`${WALL_SETTINGS_PATH}/${section.id}`} data-wall-setting={section.id}>
                      <span className="ws-hub-tx">
                        <span className="ws-hub-name">{section.label}</span>
                        <span className="ws-hub-note">{section.note}</span>
                      </span>
                      <span className="ws-hub-go" aria-hidden="true" />
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </section>
  );
}
