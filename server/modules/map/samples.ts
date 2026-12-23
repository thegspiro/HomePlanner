/**
 * The sample house's devices that an earlier version saved as real ones, when a Keeper chose "Ask the
 * house" with no Home Assistant connected. That can no longer happen (refreshMapping refuses), but the
 * rows it left stay on the Map until a Keeper clears them from the Home Assistant card in Connections.
 *
 * A row is a sample only when all of this holds, so a real device is never offered:
 * - its entity id and kind are the sample house's own;
 * - Home Assistant is answering now, and does not know the id;
 * - it still has the sample's name, or a name someone gave it here. A row with another name of Home
 *   Assistant's is a real device that shared the id and has since left the house.
 */
import { demoHomeAssistant } from '../../demo/index.ts';
import type { DB } from '../../db.ts';
import type { HomeAssistantClient } from '../../ha.ts';
import { deriveMapKind, houseDisplayName } from './seed.ts';

export type SavedSample = { entity_id: string; name: string };
type House = Pick<HomeAssistantClient, 'getSync' | 'getStates'>;

/** The saved sample devices, by name. None while Home Assistant is not answering: nothing can be told apart then. */
export function savedSampleDevices(db: DB, house: House | undefined): SavedSample[] {
  if (!house?.getSync().fresh) return [];
  const real = new Set(house.getStates().map((state) => state.entity_id));
  if (real.size === 0) return [];
  const samples = new Map(demoHomeAssistant().getStates().flatMap((state) => {
    const kind = deriveMapKind(state);
    return kind ? [[state.entity_id, { kind, name: houseDisplayName(state) }] as const] : [];
  }));
  return db
    .query<{ entity_id: string; kind: string; display_name: string; named_by: string | null }, []>(
      'SELECT entity_id, kind, display_name, named_by FROM map_entities ORDER BY display_name, entity_id',
    )
    .all()
    .filter((row) => {
      const sample = samples.get(row.entity_id);
      return sample !== undefined && sample.kind === row.kind && !real.has(row.entity_id)
        && (row.named_by !== null || row.display_name === sample.name);
    })
    .map((row) => ({ entity_id: row.entity_id, name: row.display_name }));
}

/** Clears the devices named, but only those that are still samples when asked. Answers with what went. */
export function clearSampleDevices(db: DB, house: House | undefined, entityIds: readonly string[]): SavedSample[] {
  const asked = new Set(entityIds);
  return db.transaction(() => {
    const going = savedSampleDevices(db, house).filter((sample) => asked.has(sample.entity_id));
    const clear = db.query('DELETE FROM map_entities WHERE entity_id = ?');
    for (const sample of going) clear.run(sample.entity_id);
    return going;
  }).immediate();
}
