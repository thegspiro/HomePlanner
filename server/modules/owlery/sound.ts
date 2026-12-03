import { sharedHomeAssistant } from '../../ha.ts';

const SCRIPT_ENTITY = /^script\.[a-z0-9_]+$/;

/** The configured owl-flight script, or null when the house has none. */
export function owlFlightScript(): string | null {
  const entityId = process.env.BURROW_OWL_SOUND_SCRIPT?.trim();
  return entityId && SCRIPT_ENTITY.test(entityId) ? entityId : null;
}

/**
 * Ring the house: an owl has left with a letter.
 *
 * Best-effort by construction. Nothing on the letter's path awaits this, and no
 * failure — no house, no script, a hung Home Assistant, a 500 — may delay, fail
 * or roll back a letter. A letter is the family's; a sound is a nicety.
 */
export function notifyOwlFlight(sender: string): void {
  const entityId = owlFlightScript();
  if (!entityId) return;
  void (async () => {
    const house = await sharedHomeAssistant();
    if (!house) return;
    await house.callService(`owl:${sender}`, entityId, 'script', 'turn_on', { momentary: true });
  })().catch(() => {
    // One line, no detail: the URL and the token must never reach a log.
    console.error('Owl flight sound failed');
  });
}
