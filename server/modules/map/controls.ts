import { audit } from '../../audit.ts';
import { isAdmin } from '../../actor.ts';
import type { DB } from '../../db.ts';
import { HA_SONOS_SPEAKERS, type HomeAssistantClient } from '../../ha.ts';
import { badRequest, HttpError, notFound } from '../../lib/http.ts';
import type { BurrowModule, Ctx } from '../../module.ts';
import { houseEnvironment } from './environment.ts';
import { mediaArtwork } from './artwork.ts';
import { mayOpenDoors } from './home-devices.ts';
import { lightControlExtra, mediaControlExtra } from './capabilities.ts';
import { musicBrowse, musicCommand, musicStatus, sonosMembers, sonosTvAudio } from './music.ts';
import {
  authorizeDeviceCommand,
  claimDevices,
  DEVICE_LEASE_MS,
  deviceHolders,
  publicLease,
  releaseDevices,
  renewDevices,
} from './ownership.ts';

type Device = { entity_id: string; kind: string; room: string | null; floor: number | null; display_name: string; state: string; extra?: object };
type Dependencies = {
  homeAssistant: () => Promise<HomeAssistantClient | undefined>;
  current: () => HomeAssistantClient | undefined;
  devices: (db: DB, client: HomeAssistantClient | undefined, adults: boolean, mayOpen?: boolean) => Device[];
  spells: (db: DB, adults: boolean) => unknown[];
  person: (ctx: Ctx) => string;
  actor: (ctx: Ctx) => string;
};
export function houseControlRoutes(deps: Dependencies): BurrowModule['routes'] {
  const client = async () => { try { return await deps.homeAssistant(); } catch { return deps.current(); } };
  const required = async () => {
    const ha = await client();
    if (!ha) throw badRequest('The house is not connected.');
    return ha;
  };
  const visible = (ctx: Ctx, ha: HomeAssistantClient, id: unknown) => {
    if (typeof id !== 'string') throw badRequest('entity_id is required');
    const device = deps.devices(ctx.db, ha, isAdmin(ctx.actor)).find(d => d.entity_id === id);
    if (!device) throw notFound('No such family map device.');
    return device;
  };
  const decorate = (device: Device, ha: HomeAssistantClient | undefined) => {
    const live = ha?.getState(device.entity_id);
    const fresh = ha?.getSync().fresh && !['unknown', 'unavailable', 'idle', 'off'].includes(device.state);
    const extra = { ...device.extra } as Record<string, any>;
    if (device.kind === 'temp' && typeof live?.attributes.unit_of_measurement === 'string') extra.unit = live.attributes.unit_of_measurement.slice(0, 20);
    if (device.kind === 'media') {
      if (!fresh) { delete extra.title; delete extra.artist; if (extra.remote) extra.remote = { ...extra.remote, now_playing: null }; }
      else {
        if (typeof extra.title === 'string') extra.title = extra.title.slice(0, 300);
        if (typeof extra.artist === 'string') extra.artist = extra.artist.slice(0, 200);
      }
      extra.artwork = fresh && live?.attributes.entity_picture ? `/api/m/map/artwork/${encodeURIComponent(device.entity_id)}?v=${encodeURIComponent(live.last_updated ?? '')}` : null;
      extra.speaker = HA_SONOS_SPEAKERS.includes(device.entity_id);
      extra.tv_audio = sonosTvAudio(live);
    }
    if (device.kind === 'light') Object.assign(extra, lightControlExtra(live));
    if (device.kind === 'media') Object.assign(extra, mediaControlExtra(live));
    return Object.keys(extra).length ? { ...device, extra } : device;
  };
  const person = (ctx: Ctx) => {
    const id = deps.person(ctx);
    // guests: returns no other person's name: current control actor only
    const row = ctx.db.query<{ name: string; slug: string; role: string; disabled_at: string | null }, [string]>('SELECT name, slug, role, disabled_at FROM users WHERE id = ?').get(id);
    if (!row) throw notFound('No such family member.');
    if (row.role === 'guest' || row.disabled_at) throw badRequest('That person cannot control the family house.');
    return { id, name: row.name, playerId: row.slug };
  };
  const identity = (ctx: Ctx, body: Record<string, unknown>) => ({
    personId: deps.person(ctx),
    clientId: body.client_id,
    controlToken: body.control_token,
  });
  const objectBody = async (ctx: Ctx): Promise<Record<string, unknown>> => {
    const value = await ctx.body<unknown>();
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) {
      throw badRequest('expected a JSON object');
    }
    return value as Record<string, unknown>;
  };
  const allowKeys = (body: Record<string, unknown>, keys: readonly string[]) => {
    if (Object.keys(body).some(key => !keys.includes(key))) throw badRequest('That control field is not available.');
  };
  const claimable = (kind: unknown, devices: Device[], ha: HomeAssistantClient | undefined) => {
    const status = musicStatus(ha, devices);
    return (device: Device) => kind === 'switch'
      ? device.kind === 'light' || device.kind === 'switch'
      : kind === 'remote'
        ? device.kind === 'media' && !!(device.extra as Record<string, any> | undefined)?.remote
        : kind === 'music'
          ? status.speakers.includes(device.entity_id)
          : kind === 'book'
            ? ['light', 'switch', 'media'].includes(device.kind)
            : false;
  };
  const resultEntity = (device: Device, state: import('../../ha.ts').HAState, ha: HomeAssistantClient) =>
    decorate({
      ...device,
      state: state.state,
      extra: {
        ...device.extra,
        ...(device.kind === 'light' ? lightControlExtra(state) : {}),
        ...(device.kind === 'media' ? mediaControlExtra(state) : {}),
      },
    }, ha);
  return [
    { method: 'GET', path: '/controls', scope: 'map:read', handler: async ctx => {
      const viewer = deps.person(ctx);
      const ha = await client(); const at = new Date();
      const devices = deps.devices(ctx.db, ha, isAdmin(ctx.actor), mayOpenDoors(ctx.actor));
      const ids = new Set(devices.map(d => d.entity_id));
      const decorated = devices.map(device => {
        const out = decorate(device, ha);
        if (device.kind === 'media' && out.extra) (out.extra as Record<string, any>).group_members = (sonosMembers(ha?.getState(device.entity_id)) ?? []).filter(id => ids.has(id) && HA_SONOS_SPEAKERS.includes(id));
        return out;
      });
      return { version: 1, server_time: at.toISOString(), sync: ha?.getSync() ?? { mode: 'offline', fresh: false, last_success: null },
        devices: decorated, spells: deps.spells(ctx.db, isAdmin(ctx.actor)), environment: houseEnvironment(ha, at), music: musicStatus(ha, devices),
        interactions: { supported: true, lease_ms: DEVICE_LEASE_MS, holders: deviceHolders(ctx.db, viewer) } };
    } },
    { method: 'POST', path: '/controls/claim', scope: 'map:write', handler: async ctx => {
      const body = await objectBody(ctx);
      allowKeys(body, ['device_ids', 'client_id', 'kind', 'anchor_id', 'control_token']);
      const who = person(ctx); const ha = await client();
      const devices = deps.devices(ctx.db, ha, isAdmin(ctx.actor));
      const ids = Array.isArray(body?.device_ids) ? body.device_ids : [];
      const byId = new Map(devices.map(device => [device.entity_id, device]));
      const selected = ids.map(id => typeof id === 'string' ? byId.get(id) : undefined);
      if (selected.some(device => !device) || selected.some(device => !claimable(body?.kind, devices, ha)(device!))) {
        throw badRequest('Those devices cannot use that control.');
      }
      const lease = claimDevices(ctx.db, who, body);
      audit(ctx.db, ctx.actor, 'map.controls.claim', lease.deviceIds.join(','), {
        device_ids: lease.deviceIds, kind: lease.kind, anchor_id: lease.anchorId, expires_at: new Date(lease.expiresAt).toISOString(),
      });
      return { ok: true, lease: publicLease(lease) };
    } },
    { method: 'POST', path: '/controls/renew', scope: 'map:write', handler: async ctx => {
      const body = await objectBody(ctx);
      allowKeys(body, ['client_id', 'control_token']);
      const lease = renewDevices(ctx.db, identity(ctx, body));
      audit(ctx.db, ctx.actor, 'map.controls.renew', lease.deviceIds.join(','), {
        device_ids: lease.deviceIds, expires_at: new Date(lease.expiresAt).toISOString(),
      });
      return { ok: true, lease: publicLease(lease) };
    } },
    { method: 'POST', path: '/controls/release', scope: 'map:write', handler: async ctx => {
      const body = await objectBody(ctx);
      allowKeys(body, ['client_id', 'control_token']);
      releaseDevices(ctx.db, identity(ctx, body));
      audit(ctx.db, ctx.actor, 'map.controls.release', null, { released: true });
      return { ok: true };
    } },
    { method: 'POST', path: '/power', scope: 'map:write', handler: async ctx => {
      const body = await ctx.body<Record<string, unknown>>();
      if (body?.state !== 'on' && body?.state !== 'off') throw badRequest('state must be on or off');
      const ha = await required(); const device = visible(ctx, ha, body?.entity_id);
      if (device.kind !== 'light' && device.kind !== 'switch') throw badRequest('Only lights and switches have power controls.');
      if (!ha.getSync().fresh || ['unavailable', 'unknown'].includes(device.state)) throw new HttpError(503, 'That device is not current.', 'unavailable');
      authorizeDeviceCommand(ctx.db, identity(ctx, body), [device.entity_id]);
      let result;
      try {
        const command = await ha.callService(deps.actor(ctx), device.entity_id, device.kind, `turn_${body.state}`, { desiredState: body.state });
        result = command.ok ? { ok: true as const, outcome: command.state?.state === body.state ? 'confirmed' : 'unknown',
          ...(command.state ? { entity: { ...device, state: command.state.state } } : {}) } : command;
      } catch { result = { ok: true as const, outcome: 'unknown' }; }
      audit(ctx.db, ctx.actor, 'map.power', device.entity_id, { state: body.state, ...result });
      return result;
    } },
    { method: 'POST', path: '/light', scope: 'map:write', handler: async ctx => {
      const body = await objectBody(ctx);
      const allowed = new Set(['entity_id', 'state', 'brightness', 'rgb_color', 'color_temp_kelvin', 'client_id', 'control_token']);
      if (Object.keys(body).some(key => !allowed.has(key))) throw badRequest('That light setting is not available.');
      const ha = await required(); const device = visible(ctx, ha, body.entity_id);
      if (device.kind !== 'light') throw badRequest('That is not a light.');
      if (!ha.getSync().fresh || ['unavailable', 'unknown'].includes(device.state)) throw new HttpError(503, 'That device is not current.', 'unavailable');
      const hasBrightness = body.brightness !== undefined;
      const hasRgb = body.rgb_color !== undefined;
      const hasTemp = body.color_temp_kelvin !== undefined;
      if (body.state !== undefined && body.state !== 'on' && body.state !== 'off') throw badRequest('state must be on or off');
      if (body.state === undefined && !hasBrightness && !hasRgb && !hasTemp) throw badRequest('Choose a light setting.');
      if (body.state === 'off' && (hasBrightness || hasRgb || hasTemp)) throw badRequest('Light settings can only be combined with on.');
      if (hasRgb && hasTemp) throw badRequest('Choose RGB color or white temperature, not both.');
      const caps = lightControlExtra(ha.getState(device.entity_id)).capabilities;
      const data: Record<string, unknown> = {};
      if (hasBrightness) {
        if (!caps.brightness || !Number.isInteger(body.brightness) || Number(body.brightness) < 1 || Number(body.brightness) > 255) throw badRequest('Brightness is not supported or is out of range.');
        data.brightness = body.brightness;
      }
      if (hasRgb) {
        if (!caps.rgb_color || !Array.isArray(body.rgb_color) || body.rgb_color.length !== 3 || body.rgb_color.some(value => !Number.isInteger(value) || value < 0 || value > 255)) throw badRequest('RGB color is not supported or is out of range.');
        data.rgb_color = body.rgb_color;
      }
      if (hasTemp) {
        const value = body.color_temp_kelvin;
        if (!caps.color_temp_kelvin || !Number.isInteger(value) || Number(value) < (caps.min_color_temp_kelvin ?? 1_000) || Number(value) > (caps.max_color_temp_kelvin ?? 10_000)) throw badRequest('White temperature is not supported or is out of range.');
        data.color_temp_kelvin = value;
      }
      authorizeDeviceCommand(ctx.db, identity(ctx, body), [device.entity_id]);
      const desired = body.state === 'off' ? 'off' : 'on';
      let result;
      try {
        const command = await ha.callService(deps.actor(ctx), device.entity_id, 'light', desired === 'off' ? 'turn_off' : 'turn_on', {
          ...(Object.keys(data).length ? { data } : {}), desiredState: desired,
        });
        const confirmed = command.ok && command.state?.state === desired
          && (!hasBrightness || command.state.attributes.brightness === body.brightness)
          && (!hasRgb || JSON.stringify(command.state.attributes.rgb_color) === JSON.stringify(body.rgb_color))
          && (!hasTemp || command.state.attributes.color_temp_kelvin === body.color_temp_kelvin);
        result = command.ok ? { ok: true as const, outcome: confirmed ? 'confirmed' : 'unknown',
          ...(command.state ? { entity: resultEntity(device, command.state, ha) } : {}) } : command;
      } catch { result = { ok: true as const, outcome: 'unknown' }; }
      audit(ctx.db, ctx.actor, 'map.light', device.entity_id, { state: body.state, brightness: body.brightness,
        rgb_color: body.rgb_color, color_temp_kelvin: body.color_temp_kelvin, ...result });
      return result;
    } },
    { method: 'POST', path: '/media/settings', scope: 'map:write', handler: async ctx => {
      const body = await objectBody(ctx);
      const allowed = new Set(['entity_id', 'power', 'volume_level', 'is_volume_muted', 'client_id', 'control_token']);
      if (Object.keys(body).some(key => !allowed.has(key))) throw badRequest('That media setting is not available.');
      const settings = ['power', 'volume_level', 'is_volume_muted'].filter(key => body[key] !== undefined);
      if (settings.length !== 1) throw badRequest('Choose exactly one media setting.');
      const ha = await required(); const device = visible(ctx, ha, body.entity_id);
      if (device.kind !== 'media') throw badRequest('That is not a media player.');
      if (!ha.getSync().fresh || ['unavailable', 'unknown'].includes(device.state)) throw new HttpError(503, 'That device is not current.', 'unavailable');
      const caps = mediaControlExtra(ha.getState(device.entity_id)).capabilities;
      let service: 'turn_on' | 'turn_off' | 'volume_set' | 'volume_mute';
      let data: Record<string, unknown> | undefined;
      let desiredState: 'on' | 'off' | undefined;
      if (settings[0] === 'power') {
        if (body.power !== 'on' && body.power !== 'off') throw badRequest('power must be on or off');
        if (body.power === 'on' ? !caps.power_on : !caps.power_off) throw badRequest('That power action is not supported.');
        service = body.power === 'on' ? 'turn_on' : 'turn_off'; desiredState = body.power;
      } else if (settings[0] === 'volume_level') {
        if (!caps.volume_level || typeof body.volume_level !== 'number' || !Number.isFinite(body.volume_level) || body.volume_level < 0 || body.volume_level > 1) throw badRequest('Volume is not supported or is out of range.');
        service = 'volume_set'; data = { volume_level: body.volume_level };
      } else {
        if (!caps.is_volume_muted || typeof body.is_volume_muted !== 'boolean') throw badRequest('Mute is not supported or is invalid.');
        service = 'volume_mute'; data = { is_volume_muted: body.is_volume_muted };
      }
      authorizeDeviceCommand(ctx.db, identity(ctx, body), [device.entity_id]);
      let result;
      try {
        const command = await ha.callService(deps.actor(ctx), device.entity_id, 'media_player', service, { ...(data ? { data } : {}), ...(desiredState ? { desiredState } : {}) });
        const confirmed = command.ok && !!command.state && (settings[0] === 'power'
          ? command.state.state === body.power
          : settings[0] === 'volume_level'
            ? command.state.attributes.volume_level === body.volume_level
            : command.state.attributes.is_volume_muted === body.is_volume_muted);
        result = command.ok ? { ok: true as const, outcome: confirmed ? 'confirmed' : 'unknown',
          ...(command.state ? { entity: resultEntity(device, command.state, ha) } : {}) } : command;
      } catch { result = { ok: true as const, outcome: 'unknown' }; }
      audit(ctx.db, ctx.actor, 'map.media.settings', device.entity_id, { setting: settings[0], value: body[settings[0]!], ...result });
      return result;
    } },
    { method: 'GET', path: '/artwork/:entityId', scope: 'map:read', handler: async ctx => {
      deps.person(ctx); const ha = await required(); const device = visible(ctx, ha, ctx.params.entityId);
      if (device.kind !== 'media') throw notFound('No artwork for that device.');
      return mediaArtwork(ha, device.entity_id);
    } },
    ...(['library', 'search'] as const).map(path => ({ method: 'GET' as const, path: `/music/${path}`, scope: 'map:read', handler: async (ctx: Ctx) => {
      const actor = deps.person(ctx); return musicBrowse(await required(), actor, ctx.url, path === 'search', ctx.req.signal);
    } })),
    ...(['play', 'control'] as const).map(path => ({ method: 'POST' as const, path: `/music/${path}`, scope: 'map:write', handler: async (ctx: Ctx) => {
      // Selection belongs to the current person; the common actor key owns limits.
      const person = deps.person(ctx); const ha = await required(); const body = await ctx.body<Record<string, unknown>>();
      const result = await musicCommand(ha, person, deps.devices(ctx.db, ha, isAdmin(ctx.actor)), body, path === 'play', deps.actor(ctx), ctx.req.signal,
        targets => authorizeDeviceCommand(ctx.db, { personId: person, clientId: body.client_id, controlToken: body.control_token }, targets));
      audit(ctx.db, ctx.actor, `map.music.${path}`, String(body?.entity_id), { action: body?.action, target: body?.target, ...result });
      return result;
    } })),
  ];
}
