/**
 * The parents' wall settings page (run ISA wall-kit, build
 * plan A-R2; approved mockup beats-9-parents.html): the hub lists the
 * sections that are on, and a section's address draws that section alone.
 * App.tsx routes here only while wallSettingsPage says the address is a page.
 */
import type { Person } from '../../api.ts';
import { WALL_SETTINGS_PATH, WALL_SETTINGS_SECTIONS } from './sections.ts';

export function WallSettings({ me, page, go }: { me: Person; page: string; go: (href: string) => void }) {
  const on = WALL_SETTINGS_SECTIONS.filter((section) => section.ready);
  const open = page === 'hub' ? null : on.find((section) => section.id === page);
  if (open) return <open.Section me={me} go={go} />;
  return (
    <section className="wall-settings" aria-label="The kitchen wall">
      <h1>The kitchen wall</h1>
      <ul className="wall-settings-list">
        {on.map((section) => (
          <li key={section.id}>
            <a href={`${WALL_SETTINGS_PATH}/${section.id}`} data-wall-setting={section.id}>{section.label}</a>
          </li>
        ))}
      </ul>
    </section>
  );
}
