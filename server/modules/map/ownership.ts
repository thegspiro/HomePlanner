import { randomUUID } from 'node:crypto';
import type { DB } from '../../db.ts';
import { badRequest, HttpError } from '../../lib/http.ts';
import { nameFor } from '../../lib/guests.ts';

export const DEVICE_LEASE_MS = 30_000;
const MAX_LEASE_DEVICES = 32;
const ENTITY_ID = /^[a-z0-9_]+\.[a-z0-9_]+$/;
const CLIENT_ID = /^[A-Za-z0-9_.:-]{8,128}$/;
const ANCHOR_ID = /^[A-Za-z0-9_.:-]{1,120}$/;
const CONTROL_TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type DeviceControlKind = 'switch' | 'remote' | 'music' | 'book';
export type DeviceControlIdentity = {
  personId: string;
  clientId?: unknown;
  controlToken?: unknown;
};
export type DeviceLease = {
  token: string;
  personId: string;
  personName: string;
  playerId: string;
  clientId: string;
  deviceIds: string[];
  kind: DeviceControlKind;
  anchorId: string | null;
  expiresAt: number;
};

type LeaseState = {
  byToken: Map<string, DeviceLease>;
  byDevice: Map<string, string>;
  byClient: Map<string, string>;
};

const stores = new WeakMap<DB, LeaseState>();
const conflict = (message: string) => new HttpError(409, message, 'conflict');

function store(db: DB): LeaseState {
  let current = stores.get(db);
  if (!current) {
    current = { byToken: new Map(), byDevice: new Map(), byClient: new Map() };
    stores.set(db, current);
  }
  return current;
}

function clientKey(personId: string, clientId: string): string {
  return `${personId}\u0000${clientId}`;
}

function removeLease(state: LeaseState, lease: DeviceLease): void {
  state.byToken.delete(lease.token);
  state.byClient.delete(clientKey(lease.personId, lease.clientId));
  for (const id of lease.deviceIds) {
    if (state.byDevice.get(id) === lease.token) state.byDevice.delete(id);
  }
}

function sweep(db: DB, at = Date.now()): LeaseState {
  const state = store(db);
  for (const lease of state.byToken.values()) {
    if (lease.expiresAt <= at) removeLease(state, lease);
  }
  return state;
}

function parseClientId(value: unknown): string {
  if (typeof value !== 'string' || !CLIENT_ID.test(value)) {
    throw badRequest('client_id must be an 8 to 128 character tab id');
  }
  return value;
}

function parseToken(value: unknown): string {
  if (typeof value !== 'string' || !CONTROL_TOKEN.test(value)) {
    throw conflict('That device control has expired. Open it again.');
  }
  return value;
}

function parseDeviceIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_LEASE_DEVICES) {
    throw badRequest(`device_ids must contain 1 to ${MAX_LEASE_DEVICES} devices`);
  }
  const ids = [...new Set(value)];
  if (ids.length !== value.length || ids.some(id => typeof id !== 'string' || !ENTITY_ID.test(id))) {
    throw badRequest('device_ids must contain unique Home Assistant entity ids');
  }
  return (ids as string[]).toSorted();
}

function parseKind(value: unknown): DeviceControlKind {
  if (!['switch', 'remote', 'music', 'book'].includes(String(value))) {
    throw badRequest('kind must be switch, remote, music, or book');
  }
  return value as DeviceControlKind;
}

function parseAnchor(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !ANCHOR_ID.test(value)) {
    throw badRequest('anchor_id is invalid');
  }
  return value;
}

function boundLease(
  state: LeaseState,
  personId: string,
  clientId: unknown,
  controlToken: unknown,
): DeviceLease {
  const client = parseClientId(clientId);
  const token = parseToken(controlToken);
  const lease = state.byToken.get(token);
  if (!lease || lease.personId !== personId || lease.clientId !== client) {
    throw conflict('That device control has expired. Open it again.');
  }
  return lease;
}

export function claimDevices(
  db: DB,
  person: { id: string; name: string; playerId: string },
  input: {
    device_ids?: unknown;
    client_id?: unknown;
    kind?: unknown;
    anchor_id?: unknown;
    control_token?: unknown;
  },
): DeviceLease {
  const at = Date.now();
  const state = sweep(db, at);
  const deviceIds = parseDeviceIds(input.device_ids);
  const clientId = parseClientId(input.client_id);
  const kind = parseKind(input.kind);
  const anchorId = parseAnchor(input.anchor_id);
  const existing = input.control_token === undefined
    ? undefined
    : boundLease(state, person.id, clientId, input.control_token);

  if (!existing && state.byClient.has(clientKey(person.id, clientId))) {
    throw conflict('This tab already controls a device. Reopen its controls.');
  }
  for (const id of deviceIds) {
    const holder = state.byDevice.get(id);
    if (holder && holder !== existing?.token) {
      const lease = state.byToken.get(holder)!;
      throw conflict(`${nameFor(db, lease.personId, lease.personName, person.id)} is using that device.`);
    }
  }

  // No map is mutated until every requested device is known to be available.
  if (existing) removeLease(state, existing);
  const lease: DeviceLease = {
    token: existing?.token ?? randomUUID(),
    personId: person.id,
    personName: person.name.slice(0, 80),
    playerId: person.playerId,
    clientId,
    deviceIds,
    kind,
    anchorId,
    expiresAt: at + DEVICE_LEASE_MS,
  };
  state.byToken.set(lease.token, lease);
  state.byClient.set(clientKey(lease.personId, lease.clientId), lease.token);
  for (const id of lease.deviceIds) state.byDevice.set(id, lease.token);
  return lease;
}

export function renewDevices(db: DB, identity: DeviceControlIdentity): DeviceLease {
  const at = Date.now();
  const state = sweep(db, at);
  const lease = boundLease(state, identity.personId, identity.clientId, identity.controlToken);
  lease.expiresAt = at + DEVICE_LEASE_MS;
  return lease;
}

export function releaseDevices(db: DB, identity: DeviceControlIdentity): void {
  const state = sweep(db);
  const lease = boundLease(state, identity.personId, identity.clientId, identity.controlToken);
  removeLease(state, lease);
}

export function authorizeDeviceCommand(
  db: DB,
  identity: DeviceControlIdentity,
  rawDeviceIds: readonly string[],
): void {
  const state = sweep(db);
  const deviceIds = [...new Set(rawDeviceIds)];
  if (deviceIds.length < 1 || deviceIds.some(id => !ENTITY_ID.test(id))) {
    throw badRequest('A known device target is required.');
  }
  const suppliedClient = identity.clientId !== undefined;
  const suppliedToken = identity.controlToken !== undefined;
  if (suppliedClient !== suppliedToken) {
    throw badRequest('client_id and control_token must be provided together');
  }
  if (suppliedToken) {
    const lease = boundLease(state, identity.personId, identity.clientId, identity.controlToken);
    if (deviceIds.some(id => !lease.deviceIds.includes(id))) {
      throw conflict('Open controls for every affected device before trying again.');
    }
    return;
  }
  for (const id of deviceIds) {
    const token = state.byDevice.get(id);
    const lease = token ? state.byToken.get(token)! : null;
    if (lease) throw conflict(`${nameFor(db, lease.personId, lease.personName, identity.personId)} is using that device.`);
  }
}

/** Spells have no declared affected-entity map, so an active lease blocks them. */
export function authorizeUnknownDeviceCommand(
  db: DB,
  identity: DeviceControlIdentity,
): void {
  const state = sweep(db);
  const suppliedClient = identity.clientId !== undefined;
  const suppliedToken = identity.controlToken !== undefined;
  if (suppliedClient !== suppliedToken) {
    throw badRequest('client_id and control_token must be provided together');
  }
  if (suppliedToken) boundLease(state, identity.personId, identity.clientId, identity.controlToken);
  if (state.byToken.size > 0) {
    throw conflict('A device is in use. Wait for its controls to close before casting that spell.');
  }
}

/** Who holds each device, named in this viewer's words (the one name seam). */
export function deviceHolders(db: DB, viewerId: string | null): Array<{
  entity_id: string;
  person_id: string;
  player_id: string;
  name: string;
  kind: DeviceControlKind;
  anchor_id: string | null;
  expires_at: string;
}> {
  const state = sweep(db);
  return [...state.byToken.values()]
    .flatMap(lease => lease.deviceIds.map(entityId => ({
      entity_id: entityId,
      person_id: lease.personId,
      player_id: lease.playerId,
      name: nameFor(db, lease.personId, lease.personName, viewerId),
      kind: lease.kind,
      anchor_id: lease.anchorId,
      expires_at: new Date(lease.expiresAt).toISOString(),
    })))
    .toSorted((a, b) => a.entity_id.localeCompare(b.entity_id));
}

export function publicLease(lease: DeviceLease): {
  token: string;
  device_ids: string[];
  expires_at: string;
} {
  return {
    token: lease.token,
    device_ids: [...lease.deviceIds],
    expires_at: new Date(lease.expiresAt).toISOString(),
  };
}
