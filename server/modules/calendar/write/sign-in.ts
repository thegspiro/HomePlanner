/**
 * What the Connections page (`../connect.ts`) needs of the wall's writer, so
 * that only this folder imports `writer.ts`: whether the wall can add, proving
 * the key a second sign-in brought, and asking again after the house calendar
 * changed. Nothing here stores, logs or shows a key.
 */

import type { DB } from '../../../db.ts';
import type { OAuthClient } from '../google.ts';
import { addsAllowed } from './store.ts';
import { LostAnswer, WALL_SCOPE, WallRefusal, exchangeWallCode, wallToken, writerStatus } from './writer.ts';

export { setAddsAllowed } from './store.ts';
/** What the second sign-in asks Google for, and nothing more. */
export const WALL_SIGN_IN_SCOPE = WALL_SCOPE;

/**
 * Adding events at the wall. `off`: no parent has allowed it. `paused`: allowed, but the parents' switch in Wall
 * settings is off.
 */
export type PageWall = { state: 'off' | 'on' | 'paused' | 'trouble'; problem: string | null };

export function pageWall(db: DB): PageWall {
  const writer = writerStatus(db);
  if (writer.state === 'not_set_up') return { state: 'off', problem: null };
  if (writer.state === 'refused') return { state: 'trouble', problem: writer.reason && `${writer.reason[0]!.toUpperCase()}${writer.reason.slice(1)}.` };
  return { state: addsAllowed(db) ? 'on' : 'paused', problem: null };
}

/** The lasting key a one-time code is worth, proved against the house calendar; or why not, in words for a parent. */
export async function proveWallCode(
  db: DB, client: OAuthClient, account: string, sent: { code: string; verifier: string; redirectUri: string },
): Promise<{ refreshToken: string } | { title: string; problem: string }> {
  try {
    return { refreshToken: await exchangeWallCode(db, client, account, sent) };
  } catch (error) {
    if (error instanceof LostAnswer || (error instanceof WallRefusal && error.state === 'busy')) {
      return { title: 'Google did not answer', problem: 'Check the server\'s internet connection, then start again.' };
    }
    if (!(error instanceof WallRefusal)) throw error;
    if (error.about === 'scope') return { title: 'That is not the permission The Burrow asked for', problem: 'It asks only to see and change events. Start again, and leave that one box ticked.' };
    if (error.about === 'account') return { title: 'That is not the house account', problem: `Start again and sign in as ${account}.` };
    if (error.about === 'role') {
      return {
        title: 'That account can\'t add to the house calendar',
        problem: 'Start again and sign in as the house account. If you did, share the calendar with it again in Google with "Make changes and see event details".',
      };
    }
    return error.live ? { title: 'The wall can\'t add to that calendar', problem: `Nothing was changed: ${error.message}.` }
      : { title: 'Google refused the sign-in', problem: 'Start again to get a new link.' };
  }
}

/** The key was proved against another house calendar: ask now, so the card says whether it reaches this one. */
export async function recheckWall(db: DB): Promise<void> {
  try {
    await wallToken(db, true);
  } catch (error) {
    if (!(error instanceof WallRefusal)) throw error;
  }
}
