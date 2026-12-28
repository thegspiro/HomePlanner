import { PENSIEVE_QUIET_SECONDS } from '../modules/pensieve/immich.ts';
import { matchPath } from './http.ts';

export const TTS_PROVIDER_TIMEOUT_MS = 60_000;
export const PROBE_DEADLINE_MS = 10_000;
/** Longer than the house's AI may take to write (WRITER_DEADLINE_MS, 180 s, in server/ai.ts), with room to send the answer. */
export const WRITER_QUIET_SECONDS = 210;

/**
 * Bun closes a request that has sent nothing for 10 seconds. Making Dad's voice
 * waits on the provider for as long as the provider is allowed to take, so that
 * request must be allowed to stay quiet for longer than the provider's own
 * deadline. Upload finish likewise waits on ffprobe's bounded deadline plus
 * process cleanup and the local commit. Other routes keep Bun's default.
 */
export function requestTimeoutSeconds(method: string, pathname: string, listener: 'burrow' | 'anki' = 'burrow'): number | null {
  if (listener === 'anki') return 75;
  if (method === 'GET' && ['/api/m/scriptorium/anki/open', '/api/m/scriptorium/anki/status'].some(path => matchPath(path, pathname))) return 75;
  // Dinner awaits HA's bounded bootstrap and then its bounded service POST
  // (up to eight seconds each); keep the reply alive until acceptance/refusal.
  if (method === 'POST' && pathname.startsWith('/api/m/map/')
    && matchPath('/dinner', pathname.slice('/api/m/map'.length))) return 20;
  // The wall's music runs the same commands (run ISA burrow-wall-command-center F5), so it keeps the same allowance.
  if (method === 'POST' && ['play', 'control', 'group'].some(action => matchPath(`/api/m/music/${action}`, pathname) || matchPath(`/api/panel/m/music/${action}`, pathname))) return 30;
  // Pensieve's reads wait on the house Immich: a search, or an asset check and then its bytes.
  if (method === 'GET' && (pathname.startsWith('/api/m/pensieve/') || pathname.startsWith('/api/panel/m/pensieve/'))) return PENSIEVE_QUIET_SECONDS;
  // The Remembrall's Add a verse Save, and a parent's Draft again, wait on the question writer for a
  // verse's meaning questions (study/meaning.ts) after the verse is saved.
  if (method === 'POST' && pathname.startsWith('/api/m/scriptorium/study/')) {
    const rest = pathname.slice('/api/m/scriptorium'.length);
    if (matchPath('/study/decks/:slug/verses', rest) || matchPath('/study/verses/:id/meaning', rest)) return WRITER_QUIET_SECONDS;
  }
  // Generate a set waits on the same writer.
  if (method === 'POST' && matchPath('/api/m/scriptorium/generate-set', pathname)) return WRITER_QUIET_SECONDS;
  // A slip and its preview wait up to 8 s for the forecast (FORECAST_WAIT_MS, server/modules/map/weather.ts).
  if (method === 'POST' && pathname === '/api/panel/print/claim') return 20;
  if (method === 'GET' && matchPath('/api/admin/printer/preview/:id', pathname)) return 20;
  // Today's summary for the slip's preview (server/printer/summary.ts) waits on it too.
  if (method === 'POST' && matchPath('/api/admin/printer/summary/:id', pathname)) return WRITER_QUIET_SECONDS;
  // The AI helper on the Connections page (server/ai-check.ts): a look of 8 s, and for Test an answer of up to 120 s.
  if (matchPath('/api/admin/connections/ai', pathname) || matchPath('/api/admin/connections/ai/:step', pathname)) return 150;
  // The wall's add waits on up to four Google calls of 6 s each (token, access proof, insert, get),
  // and a parent's check on two (wall beats F7, calendar write plan v3 section 8).
  if (method === 'POST' && (pathname === '/api/panel/m/calendar/wall/events' || pathname === '/api/m/calendar/wall/check')) return 35;
  // A change or a removal (H2): the token, the access proof, a read, the write and a get after a lost answer.
  if ((method === 'PATCH' || method === 'DELETE') && matchPath('/api/panel/m/calendar/wall/events/:id', pathname)) return 35;
  // Pat's voice add is the wall's add, and its Undo the wall's removal (H3).
  if (method === 'POST' && (pathname === '/api/m/calendar/events/voice' || matchPath('/api/panel/m/calendar/wall/events/:id/undo', pathname))) return 35;
  // The Keeper's Connections read: Home Assistant's start (5 s) and then Music Assistant's library read (5 s), beside
  // Immich's probe (5 s), with room to send the answer (server/connections.ts).
  if (method === 'GET' && pathname === '/api/admin/connections') return 25;
  // Google on the Connections page (calendar/connect.ts): up to two bounded calls of 20 s (a token, then who signed in
  // or the calendar list) and the first sync's bounded wait of 8 s, with room to send the answer.
  if (['/api/admin/connections/calendar/sign-in', '/api/admin/connections/calendar/sign-in/replace', '/api/admin/connections/calendar/calendars'].includes(pathname)) return 60;
  // Vikunja on the Connections page (tasks/vikunja/connection.ts): who signed in, the permission checks, then the
  // project list, each bounded at 8 s, with room to send the answer.
  if (pathname.startsWith('/api/admin/connections/vikunja/')) return 60;
  if (method === 'POST' && pathname === '/api/m/devotions/narration/today') {
    return Math.ceil(TTS_PROVIDER_TIMEOUT_MS / 1000) + 15;
  }
  if (method === 'POST') {
    for(const prefix of ['/api/m/tasks','/api/panel/m/tasks']) {
      if(pathname.startsWith(prefix) && matchPath('/tasks/:id/narration',pathname.slice(prefix.length))) return Math.ceil(TTS_PROVIDER_TIMEOUT_MS/1000)+15;
    }
  }
  if (method === 'POST' && pathname.startsWith('/api/m/videos/')) {
    // Use the router's decoding/slash rules, so equivalent finish URLs cannot
    // enter the same slow handler without its timeout allowance.
    const params = matchPath('/uploads/:id/finish', pathname.slice('/api/m/videos'.length));
    if (params && /^[A-Za-z0-9_-]+$/.test(params.id!)) return Math.ceil(PROBE_DEADLINE_MS / 1000) + 15;
  }
  return null;
}
