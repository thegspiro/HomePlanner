import type { Person } from '../../api.ts';
import { Browse } from './Browse.tsx';
import { CardEditor } from './CardEditor.tsx';
import { DeckList } from './DeckList.tsx';
import { DeckOptions } from './DeckOptions.tsx';
import { FamilyStats } from './FamilyStats.tsx';
import { MeaningApproval } from './MeaningApproval.tsx';
import { remembrallRoute } from './paths.ts';
import { PileEditor } from './PileEditor.tsx';
import { Study } from './Study.tsx';
import { VerseOrder } from './VerseOrder.tsx';
import './remembrall.css';

export { REMEMBRALL_PATHS, remembrallRoute, type RemembrallRoute } from './paths.ts';

/**
 * The new Remembrall's router (P8a): the nine paths in paths.ts to their screens.
 * Dormant: App.tsx does not mount it until P10b flips the surfaces after the switch.
 *
 * Every screen is keyed by the deck, person or card it reads, so moving to another starts it fresh:
 * no draft, order or flag of the last one can be saved to the next (review of P8b, 2026-11-15).
 */
export function RemembrallRouter({ me, path, search = '', go }: { me: Person; path: string; search?: string; go: (to: string) => void }) {
  const route = remembrallRoute(path, search) ?? { screen: 'decks' as const };
  const user = new URLSearchParams(search).get('user');
  switch (route.screen) {
    case 'decks':
      return <DeckList key={`decks:${user ?? me.id}`} go={go} user={user} />;
    case 'study':
      return <Study key={`${route.slug}:${user ?? me.id}`} slug={route.slug} user={user} go={go} />;
    case 'browse':
      return <Browse key={`browse:${user ?? me.id}`} go={go} user={user} />;
    case 'stats':
      return <FamilyStats me={me} go={go} />;
    case 'options':
      return <DeckOptions key={`options:${route.slug}`} slug={route.slug} go={go} />;
    case 'order':
      return <VerseOrder key={`order:${route.slug}`} slug={route.slug} go={go} />;
    case 'add':
      return <PileEditor key={`add:${route.slug}`} slug={route.slug} go={go} />;
    case 'waiting':
      return <MeaningApproval key={`waiting:${route.slug}`} slug={route.slug} go={go} />;
    case 'edit':
      return <CardEditor key={`edit:${route.note}:${route.deck ?? ''}`} note={route.note} deck={route.deck} go={go} />;
  }
}
