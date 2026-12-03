import { agentPerson, getUser, keeperPerson } from '../../actor.ts';
import { audit } from '../../audit.ts';
import { forbidden, badRequest } from '../../lib/http.ts';
import type { BurrowModule, Ctx } from '../../module.ts';
import { migrations, musicItem, personalItems, roomId, ROOM_NAMES } from './store.ts';
import { musicWidget, roomView } from './state.ts';
import { exportMusic, restoreMusic } from './export.ts';
import { playMusic, controlMusic, groupMusic, readQueue } from './commands.ts';
import { boundedHABytes } from '../../ha.ts';
import { sharedMusicHomeAssistant as sharedHomeAssistant } from '../../demo/index.ts';
import { savedPlaylists, searchCatalogue, collectionTracks } from './catalogue.ts';
import { musicPanelApi } from './wall.ts';

export function musicPerson(ctx: Ctx): string {
  const id = ctx.actor.kind === 'user' ? ctx.actor.user.id : agentPerson(ctx.db, ctx.actor, ctx.url.searchParams.get('user'));
  const person = getUser(ctx.db, id);
  if (!person || person.disabled_at || person.role === 'guest') throw forbidden('Music is for the family.');
  return id;
}
export const music: BurrowModule = {
  id: 'music', title: 'Music', nav: { label: 'Music', glyph: '♫', href: '/music', order: 61 }, migrations,
  routes: [
    { method: 'GET', path: '/search', scope: 'music:read', handler: async ctx => {
      const { sections, message } = await searchCatalogue(musicPerson(ctx), ctx.url.searchParams.get('q') ?? '', ctx.req.signal); return { sections, message };
    } },
    { method: 'GET', path: '/collection', scope: 'music:read', handler: ctx => collectionTracks(musicPerson(ctx), ctx.url.searchParams.get('id') ?? '', ctx.url.searchParams.get('title') ?? '', ctx.req.signal) },
    { method: 'POST', path: '/control', scope: 'music:write', handler: async ctx => {
      musicPerson(ctx); const result = await controlMusic(ctx, await ctx.body<unknown>());
      audit(ctx.db, ctx.actor, 'music.control', null, { outcome: 'outcome' in result ? result.outcome : result.reason }); return result;
    } },
    { method: 'POST', path: '/group', scope: 'music:write', handler: async ctx => {
      const result = await groupMusic(ctx, musicPerson(ctx), await ctx.body<unknown>());
      audit(ctx.db, ctx.actor, 'music.group', null, { outcome: 'outcome' in result ? result.outcome : result.reason }); return result;
    } },
    { method: 'GET', path: '/queue', scope: 'music:read', handler: async ctx => {
      musicPerson(ctx); const room = roomId(ctx.url.searchParams.get('room')); const client = await sharedHomeAssistant();
      return { queue: client ? await readQueue(client, room, ctx.req.signal) : null };
    } },
    { method: 'GET', path: '/artwork', scope: 'music:read', handler: async ctx => {
      musicPerson(ctx); const room = roomId(ctx.url.searchParams.get('room')); const client = await sharedHomeAssistant(); if (!client) return new Response(null, { status: 404 });
      const response = await client.artwork(room); const type = response.headers.get('content-type') ?? '';
      if (!response.ok || !/^image\/(png|jpeg|webp)$/.test(type)) return new Response(null, { status: 404 });
      return new Response(new Uint8Array(await boundedHABytes(response, 4 * 1024 * 1024)), { headers: { 'content-type': type, 'cache-control': 'private,max-age=30' } });
    } },
    { method: 'POST', path: '/play', scope: 'music:write', handler: async ctx => {
      const result = await playMusic(ctx, musicPerson(ctx), await ctx.body<unknown>());
      audit(ctx.db, ctx.actor, 'music.play', null, { outcome: 'outcome' in result ? result.outcome : result.reason }); return result;
    } },
    { method: 'GET', path: '/browse', scope: 'music:read', handler: async ctx => {
      const user = musicPerson(ctx); return { favorites: personalItems(ctx.db, 'music_hearts', user), recents: personalItems(ctx.db, 'music_recents', user), ...await savedPlaylists(ctx.req.signal) };
    } },
    { method: 'GET', path: '/rooms', scope: 'music:read', handler: ctx => roomView(ctx.db, musicPerson(ctx)) },
    { method: 'GET', path: '/keeper', scope: 'music:read', admin: true, handler: ctx => {
      keeperPerson(ctx.db, ctx.actor);
      // guests: Keeper-only route: GET /keeper is admin-only home-speaker settings, so a parent reads real names
      return { people: ctx.db.query('SELECT u.id,u.name,h.room FROM users u LEFT JOIN music_home_speakers h ON h.user_id=u.id WHERE u.disabled_at IS NULL AND u.role IN (\'member\',\'admin\') ORDER BY u.sort').all(), rooms: ROOM_NAMES };
    } },
    { method: 'POST', path: '/home-speaker', scope: 'music:write', admin: true, handler: async ctx => {
      keeperPerson(ctx.db, ctx.actor); const body = await ctx.body<{ user_id: string; room: unknown }>(); const room = roomId(body?.room);
      const user = getUser(ctx.db, body.user_id); if (!user || user.disabled_at || user.role === 'guest') throw badRequest('Choose someone in the family.');
      ctx.db.query('INSERT INTO music_home_speakers VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET room=excluded.room').run(user.id, room);
      audit(ctx.db, ctx.actor, 'music.home-speaker', user.id, { room }); return { ok: true };
    } },
    { method: 'POST', path: '/target', scope: 'music:write', handler: async ctx => {
      const user = musicPerson(ctx); const body = await ctx.body<{ room: unknown }>(); const room = roomId(body?.room);
      const view = await roomView(ctx.db, user); if (!view.rooms.find(r => r.id === room)?.playable) throw badRequest("Can't reach that room. Check it's plugged in, or choose another room. Ask a parent if it still needs setting up.");
      ctx.db.query('INSERT INTO music_last_room VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET room=excluded.room').run(user, room);
      audit(ctx.db, ctx.actor, 'music.target', null, { room }); return { ok: true };
    } },
    { method: 'GET', path: '/favorites', scope: 'music:read', handler: ctx => ({ favorites: personalItems(ctx.db, 'music_hearts', musicPerson(ctx)) }) },
    { method: 'POST', path: '/favorites', scope: 'music:write', handler: async ctx => {
      const user = musicPerson(ctx); const body = await ctx.body<{ item: unknown; saved: unknown }>();
      const item = musicItem(body?.item); if (typeof body.saved !== 'boolean') throw badRequest('Choose Save or Unsave for this favorite.');
      ctx.db.transaction(() => {
        if (body.saved) ctx.db.query('INSERT INTO music_hearts VALUES(?,?,?,?) ON CONFLICT(user_id,spotify_id) DO UPDATE SET item=excluded.item,at=excluded.at').run(user, item.id, JSON.stringify(item), new Date().toISOString());
        else ctx.db.query('DELETE FROM music_hearts WHERE user_id=? AND spotify_id=?').run(user, item.id);
        audit(ctx.db, ctx.actor, 'music.heart', null, { saved: body.saved });
      }).immediate();
      return { favorites: personalItems(ctx.db, 'music_hearts', user) };
    } },
  ],
  widget: ctx => musicWidget(ctx.db, ctx.userId),
  panelApi: musicPanelApi,
  exportContent: exportMusic,
  restore: restoreMusic,
};
