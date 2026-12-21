import type { DB } from '../db.ts';
import { lexicon, type Words } from '../../shared/lexicon.ts';
import { houseSettings } from '../house-settings.ts';
import { readBranding } from '../seed.ts';

/** The house's words as the server says them: the house theme and the household's own names (shared/lexicon.ts). */
export function houseWords(db: DB): Words {
  return lexicon({ theme: houseSettings(db).theme, branding: readBranding() });
}
