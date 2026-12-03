#!/usr/bin/env bun
/**
 * tools/verify-custom.ts — Automated guardrail validator for AI customizations.
 *
 * Checks:
 *   1. data/family.json (and data/family.local.json when present) schema
 *      (non-empty houseName, dailyTitle, coinName, members array with unique
 *      usernames and valid roles/PINs, accepting admin/member and parent/child).
 *   2. Every room in ROOMS (server/modules/map/rooms.ts) has matching geometry
 *      in MAP_PLAN (server/modules/map/plan.ts) and an SVG file at
 *      client/public/map/plan/rooms/<id>.svg.
 *   3. All CSS files under client/src/ contain zero `transition:[^;]*background`
 *      rules and zero raw hex color literals outside design/tokens.css.
 *   4. AGENTS.md references existing file paths (including
 *      client/src/screens/Home.tsx and client/src/screens/Panel.tsx) and valid
 *      SQLite table names from the repository schema.
 *   5. TypeScript type-check (`bunx tsc --noEmit`).
 *
 * Flags:
 *   --media-clean           Verify no forbidden private paths exist and no file
 *                           under client/public/, data/, or docs/ carries camera
 *                           EXIF Make, Model, or GPS metadata.
 *   --check-room-id <id>    Verify a specific room ID exists in ROOMS, MAP_PLAN,
 *                           and client/public/map/plan/rooms/<id>.svg.
 *   --check-css-file <path> Check a specific CSS file for forbidden background
 *                           transitions or raw hex color literals.
 *   --family-file <path>    Validate a specific family.json path.
 *   --no-tsc                Skip `bunx tsc --noEmit` (for fast unit test probes).
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { ROOMS } from '../server/modules/map/rooms.ts';
import {
  HOUSE_AREAS,
  HOUSE_CAMERA_PLACEMENTS,
  HOUSE_DEN_ROOM,
  HOUSE_DOG_SENSOR_ROOMS,
  HOUSE_HA_AREA_ROOMS,
  HOUSE_KIDS_ROOMS,
  HOUSE_LABEL_HINTS,
  HOUSE_PERSON_SENSOR_ROOMS,
  HOUSE_ROOM_LABELS,
  HOUSE_SCRIBBLES,
  type HouseSpot,
} from '../server/modules/map/house.ts';
import { MAP_PLAN } from '../server/modules/map/plan.ts';
import { normalizeFamilyRole } from '../server/seed.ts';

const REPO_ROOT = resolve(import.meta.dir, '..');

export interface VerifyIssue {
  check: 'family' | 'map' | 'css' | 'media' | 'agents' | 'tsc';
  message: string;
}

const VALID_ROLES = new Set(['admin', 'member', 'parent', 'child', 'guest']);
const FORBIDDEN_BG_TRANSITION = /transition(?:-property)?\s*:[^;}]*\bbackground(?:-color)?\b/i;
const RAW_HEX_COLOR = /#[0-9a-fA-F]{3,8}\b/;

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function walkFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, out);
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function validateSingleFamilyFile(familyPath: string, labelName: string): VerifyIssue[] {
  const issues: VerifyIssue[] = [];
  if (!existsSync(familyPath)) {
    issues.push({ check: 'family', message: `Missing family configuration file: ${familyPath}` });
    return issues;
  }

  let data: any;
  try {
    data = JSON.parse(readFileSync(familyPath, 'utf8'));
  } catch (err) {
    issues.push({ check: 'family', message: `Invalid JSON in ${familyPath}: ${(err as Error).message}` });
    return issues;
  }

  for (const field of ['houseName', 'dailyTitle', 'coinName'] as const) {
    if (typeof data?.[field] !== 'string' || data[field].trim().length === 0) {
      issues.push({ check: 'family', message: `${labelName}: "${field}" must be a non-empty string` });
    }
  }

  if (!Array.isArray(data?.members) || data.members.length === 0) {
    issues.push({ check: 'family', message: `${labelName}: "members" must be a non-empty array` });
    return issues;
  }

  const seenUsernames = new Set<string>();
  data.members.forEach((member: any, idx: number) => {
    const label = `${labelName} members[${idx}]`;
    if (typeof member?.name !== 'string' || member.name.trim().length === 0) {
      issues.push({ check: 'family', message: `${label}: "name" must be a non-empty string` });
    }
    if (typeof member?.username !== 'string' || !/^[a-z0-9._-]+$/i.test(member.username.trim())) {
      issues.push({ check: 'family', message: `${label}: "username" must be a valid non-empty identifier` });
    } else {
      const normalized = member.username.trim().toLowerCase();
      if (seenUsernames.has(normalized)) {
        issues.push({ check: 'family', message: `${label}: duplicate username "${member.username}"` });
      }
      seenUsernames.add(normalized);
    }
    if (typeof member?.role !== 'string' || !VALID_ROLES.has(member.role)) {
      issues.push({
        check: 'family',
        message: `${label}: invalid role "${String(member?.role)}" (expected admin, member, parent, child, or guest)`,
      });
    } else {
      const mapped = normalizeFamilyRole(member.role);
      if (mapped !== 'admin' && mapped !== 'member' && mapped !== 'guest') {
        issues.push({
          check: 'family',
          message: `${label}: role "${member.role}" could not be normalized`,
        });
      }
    }
    if (member?.pin !== undefined && member?.pin !== null) {
      if (typeof member.pin !== 'string' || !/^\d{4}$/.test(member.pin)) {
        issues.push({ check: 'family', message: `${label}: "pin" must be a 4-digit string when provided` });
      }
    }
  });

  return issues;
}

export function verifyFamilyJson(familyPath?: string, rootDir = REPO_ROOT): VerifyIssue[] {
  if (familyPath) {
    return validateSingleFamilyFile(familyPath, relative(rootDir, familyPath) || 'data/family.json');
  }
  const issues: VerifyIssue[] = [];
  const defaultPath = join(rootDir, 'data', 'family.json');
  issues.push(...validateSingleFamilyFile(defaultPath, 'data/family.json'));

  const localPath = join(rootDir, 'data', 'family.local.json');
  if (existsSync(localPath)) {
    issues.push(...validateSingleFamilyFile(localPath, 'data/family.local.json'));
  }
  return issues;
}

export function verifyMapRooms(extraRoomIds: string[] = [], rootDir = REPO_ROOT): VerifyIssue[] {
  const issues: VerifyIssue[] = [];
  const planRooms = (MAP_PLAN as any)?.rooms ?? {};
  const roomIdsInList = new Set(ROOMS.map((r) => r.id));

  const targets = [
    ...ROOMS.map((r) => r.id),
    ...extraRoomIds,
  ];

  if (targets.length === 0) {
    issues.push({ check: 'map', message: 'ROOMS in server/modules/map/rooms.ts is empty' });
  }

  for (const id of targets) {
    if (!roomIdsInList.has(id)) {
      issues.push({ check: 'map', message: `Room "${id}" is not registered in ROOMS (server/modules/map/rooms.ts)` });
    }
    const geom = planRooms[id];
    if (!geom) {
      issues.push({ check: 'map', message: `Room "${id}" is missing geometry in MAP_PLAN.rooms (server/modules/map/plan.ts)` });
    } else {
      if (geom.floor !== 1 && geom.floor !== 2) {
        issues.push({ check: 'map', message: `Room "${id}" has invalid floor "${String(geom.floor)}" in MAP_PLAN` });
      }
      if (typeof geom.center?.x !== 'number' || typeof geom.center?.y !== 'number') {
        issues.push({ check: 'map', message: `Room "${id}" is missing numeric center.{x,y} in MAP_PLAN` });
      }
    }
    const svgPath = join(rootDir, 'client', 'public', 'map', 'plan', 'rooms', `${id}.svg`);
    if (!existsSync(svgPath)) {
      issues.push({
        check: 'map',
        message: `Room "${id}" is missing SVG file at client/public/map/plan/rooms/${id}.svg`,
      });
    } else {
      const content = readFileSync(svgPath, 'utf8');
      if (!content.includes('<svg')) {
        issues.push({
          check: 'map',
          message: `client/public/map/plan/rooms/${id}.svg does not contain a valid <svg> element`,
        });
      }
    }
  }

  return issues;
}

/** The house pack's data, as verifyHousePack reads it (server/modules/map/house.ts). */
export type HousePackData = {
  rooms: readonly (readonly [string, string])[];
  areas: readonly { id: string; label: string }[];
  haAreaRooms: Readonly<Record<string, string>>;
  dogSensorRooms: Readonly<Record<string, string | null>>;
  personSensorRooms: Readonly<Record<string, string | null>>;
  denRoom: string;
  kidsRooms: readonly string[];
  cameraPlacements: readonly { at: { room: string; floor: 1 | 2 } }[];
  labelHints: Readonly<Record<string, { at?: HouseSpot }>>;
  scribbles: Readonly<Record<1 | 2, readonly { text: string; at: HouseSpot }[]>>;
};

export const SHIPPED_HOUSE_PACK: HousePackData = {
  rooms: HOUSE_ROOM_LABELS,
  areas: HOUSE_AREAS,
  haAreaRooms: HOUSE_HA_AREA_ROOMS,
  dogSensorRooms: HOUSE_DOG_SENSOR_ROOMS,
  personSensorRooms: HOUSE_PERSON_SENSOR_ROOMS,
  denRoom: HOUSE_DEN_ROOM,
  kidsRooms: HOUSE_KIDS_ROOMS,
  cameraPlacements: HOUSE_CAMERA_PLACEMENTS,
  labelHints: HOUSE_LABEL_HINTS,
  scribbles: HOUSE_SCRIBBLES,
};

/**
 * Every room, piece of furniture and opening the house pack names must exist on the plan, and an
 * area must not share a room's id: a pack copied in from local/overlay is checked here before the
 * image is built (Dockerfile), so a typo fails the build instead of the wall.
 */
export function verifyHousePack(pack: HousePackData = SHIPPED_HOUSE_PACK, plan: any = MAP_PLAN): VerifyIssue[] {
  const issues: VerifyIssue[] = [];
  const at = 'server/modules/map/house.ts';
  const planRooms: Record<string, { floor?: number }> = plan?.rooms ?? {};
  const roomIds = new Set(pack.rooms.map(([id]) => id));
  const room = (id: string, where: string) => {
    if (!roomIds.has(id)) issues.push({ check: 'map', message: `${at}: ${where} names room "${id}", which is not in HOUSE_ROOM_LABELS` });
  };
  const seen = new Set<string>();
  for (const [id, label] of pack.rooms) {
    if (seen.has(id)) issues.push({ check: 'map', message: `${at}: room "${id}" is listed twice` });
    seen.add(id);
    if (!label.trim()) issues.push({ check: 'map', message: `${at}: room "${id}" has an empty label` });
  }
  for (const area of pack.areas) {
    if (roomIds.has(area.id)) issues.push({ check: 'map', message: `${at}: area "${area.id}" has the same id as a room` });
  }
  for (const [ha, id] of Object.entries(pack.haAreaRooms)) room(id, `HOUSE_HA_AREA_ROOMS.${ha}`);
  for (const [sensor, id] of Object.entries(pack.dogSensorRooms)) if (id !== null) room(id, `HOUSE_DOG_SENSOR_ROOMS.${sensor}`);
  for (const [sensor, id] of Object.entries(pack.personSensorRooms)) if (id !== null) room(id, `HOUSE_PERSON_SENSOR_ROOMS.${sensor}`);
  room(pack.denRoom, 'HOUSE_DEN_ROOM');
  for (const id of pack.kidsRooms) room(id, 'HOUSE_KIDS_ROOMS');
  pack.cameraPlacements.forEach((rule, i) => {
    room(rule.at.room, `HOUSE_CAMERA_PLACEMENTS[${i}]`);
    const floor = planRooms[rule.at.room]?.floor;
    if (floor !== undefined && floor !== rule.at.floor) {
      issues.push({ check: 'map', message: `${at}: HOUSE_CAMERA_PLACEMENTS[${i}] puts room "${rule.at.room}" on floor ${rule.at.floor}, but the plan has it on floor ${floor}` });
    }
  });
  const spot = (s: HouseSpot, where: string) => {
    if ('room' in s) return room(s.room, where);
    const list = 'furniture' in s ? plan?.furniture?.[s.floor] : plan?.openings?.[s.floor];
    const id = 'furniture' in s ? s.furniture : s.opening;
    if (!Array.isArray(list) || !list.some((item: { id?: string }) => item.id === id)) {
      issues.push({ check: 'map', message: `${at}: ${where} names ${'furniture' in s ? 'furniture' : 'opening'} "${id}", which is not on floor ${s.floor} of MAP_PLAN` });
    }
  };
  for (const [id, hint] of Object.entries(pack.labelHints)) {
    room(id, 'HOUSE_LABEL_HINTS');
    if (hint.at) spot(hint.at, `HOUSE_LABEL_HINTS.${id}`);
  }
  for (const floor of [1, 2] as const) {
    pack.scribbles[floor].forEach((scribble, i) => spot(scribble.at, `HOUSE_SCRIBBLES[${floor}][${i}] "${scribble.text}"`));
  }
  return issues;
}

export function verifyCssFile(cssPath: string, rootDir = REPO_ROOT): VerifyIssue[] {
  const issues: VerifyIssue[] = [];
  if (!existsSync(cssPath)) {
    issues.push({ check: 'css', message: `CSS file does not exist: ${cssPath}` });
    return issues;
  }
  const rel = relative(rootDir, cssPath) || cssPath;
  const raw = readFileSync(cssPath, 'utf8');
  const stripped = stripCssComments(raw);
  const lines = stripped.split('\n');

  lines.forEach((line, idx) => {
    if (FORBIDDEN_BG_TRANSITION.test(line)) {
      issues.push({
        check: 'css',
        message: `${rel}:${idx + 1}: forbidden background transition rule (${line.trim()})`,
      });
    }
    if (!rel.endsWith('tokens.css') && RAW_HEX_COLOR.test(line)) {
      issues.push({
        check: 'css',
        message: `${rel}:${idx + 1}: raw hex color outside design/tokens.css (${line.trim()})`,
      });
    }
  });

  return issues;
}

export function verifyClientCss(extraCssFiles: string[] = [], rootDir = REPO_ROOT): VerifyIssue[] {
  const issues: VerifyIssue[] = [];
  const clientSrc = join(rootDir, 'client', 'src');
  const cssFiles = walkFiles(clientSrc).filter((f) => f.endsWith('.css'));
  for (const file of [...cssFiles, ...extraCssFiles]) {
    issues.push(...verifyCssFile(resolve(file), rootDir));
  }
  return issues;
}

export const FORBIDDEN_PRIVATE_PATHS = [
  'export',
  'data/esv.json',
  'data/narration',
  'data/anki-export-2024-04-27.md',
  'data/remembrall',
  'sidecar',
  'briefs',
  'server/arcade.ts',
  'deploy',
] as const;

const MEDIA_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.heic',
  '.tif',
  '.tiff',
  '.mp4',
  '.mov',
  '.m4v',
]);

/**
 * Inspects binary media files for camera EXIF APP1 headers (`Exif\0\0` with
 * Make/Model/GPS tags) or QuickTime location/camera atoms.
 */
function mediaHasCameraExifOrGps(filePath: string): string | null {
  const ext = extname(filePath).toLowerCase();
  if (!MEDIA_EXTENSIONS.has(ext)) return null;

  const buf = readFileSync(filePath);
  const latin1 = buf.toString('latin1');

  // Check for standard EXIF APP1 block or XMP camera/GPS metadata markers
  const markers = [
    'GPSInfo',
    'GPSLatitude',
    'GPSLongitude',
    'GPSAltitude',
    'com.apple.quicktime.location.ISO6709',
    'com.apple.quicktime.make',
    'com.apple.quicktime.model',
    'exif:Make',
    'exif:Model',
    'tiff:Make',
    'tiff:Model',
  ];
  for (const marker of markers) {
    if (latin1.includes(marker)) {
      return `contains metadata marker "${marker}"`;
    }
  }

  // JPEG / WebP / PNG EXIF block check (`Exif\0\0` followed by TIFF header)
  const exifIdx = latin1.indexOf('Exif\0\0');
  if (exifIdx !== -1) {
    // Check if the TIFF IFD carries Make (0x010F), Model (0x0110), or GPS IFD pointer (0x8825)
    const slice = buf.subarray(exifIdx + 6, Math.min(buf.length, exifIdx + 4096));
    if (slice.length >= 8) {
      const littleEndian = slice[0] === 0x49 && slice[1] === 0x49;
      const readU16 = (offset: number) =>
        littleEndian ? slice[offset]! | (slice[offset + 1]! << 8) : (slice[offset]! << 8) | slice[offset + 1]!;
      const ifdOffset = littleEndian
        ? slice[4]! | (slice[5]! << 8) | (slice[6]! << 16) | (slice[7]! << 24)
        : (slice[4]! << 24) | (slice[5]! << 16) | (slice[6]! << 8) | slice[7]!;
      if (ifdOffset >= 8 && ifdOffset + 2 <= slice.length) {
        const count = readU16(ifdOffset);
        for (let i = 0; i < count && ifdOffset + 2 + (i + 1) * 12 <= slice.length; i++) {
          const tag = readU16(ifdOffset + 2 + i * 12);
          if (tag === 0x010f) return 'contains EXIF Make tag (0x010F)';
          if (tag === 0x0110) return 'contains EXIF Model tag (0x0110)';
          if (tag === 0x8825) return 'contains EXIF GPSInfo IFD tag (0x8825)';
        }
      }
    }
  }

  return null;
}

export function verifyMediaClean(rootDir = REPO_ROOT): VerifyIssue[] {
  const issues: VerifyIssue[] = [];

  for (const rel of FORBIDDEN_PRIVATE_PATHS) {
    const full = join(rootDir, rel);
    if (existsSync(full) && statSync(full)) {
      issues.push({
        check: 'media',
        message: `Forbidden path exists in repository: ${rel}`,
      });
    }
  }

  const dirsToScan = [
    join(rootDir, 'client', 'public'),
    join(rootDir, 'data'),
    join(rootDir, 'docs'),
  ];
  for (const dir of dirsToScan) {
    for (const file of walkFiles(dir)) {
      const finding = mediaHasCameraExifOrGps(file);
      if (finding) {
        issues.push({
          check: 'media',
          message: `${relative(rootDir, file)}: ${finding}`,
        });
      }
    }
  }

  return issues;
}

const NON_EXISTENT_TABLES = [
  'tasks_ledger',
  'tasks_marks',
  'music_favorites',
  'music_home_speaker',
  'owlery_wall_note',
] as const;

function extractKnownTables(rootDir = REPO_ROOT): Set<string> {
  const known = new Set<string>(['_migrations']);
  const serverDir = join(rootDir, 'server');
  const scanRoot = existsSync(serverDir) ? serverDir : join(REPO_ROOT, 'server');
  for (const file of walkFiles(scanRoot)) {
    if (!file.endsWith('.sql') && !file.endsWith('.ts')) continue;
    const sql = readFileSync(file, 'utf8');
    const regex = /CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?\s+([a-zA-Z0-9_]+)/gi;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(sql)) !== null) {
      known.add(match[1]!.toLowerCase());
    }
  }
  return known;
}

export function verifyAgentsDoc(
  rootDir = REPO_ROOT,
  agentsDocPath = join(rootDir, 'AGENTS.md'),
  promptsDocPath = join(rootDir, 'PROMPTS.md'),
): VerifyIssue[] {
  const issues: VerifyIssue[] = [];

  for (const screenRel of ['client/src/screens/Home.tsx', 'client/src/screens/Panel.tsx']) {
    if (!existsSync(join(rootDir, screenRel))) {
      issues.push({
        check: 'agents',
        message: `Missing required screen file in repository: ${screenRel}`,
      });
    }
  }

  if (!existsSync(agentsDocPath)) {
    issues.push({ check: 'agents', message: `Missing AGENTS.md at ${agentsDocPath}` });
    return issues;
  }

  const content = readFileSync(agentsDocPath, 'utf8');

  if (!content.includes('client/src/screens/Home.tsx') || !content.includes('client/src/screens/Panel.tsx')) {
    issues.push({
      check: 'agents',
      message: 'AGENTS.md must reference client/src/screens/Home.tsx and client/src/screens/Panel.tsx',
    });
  }

  if (content.includes('client/src/Home.tsx') || content.includes('client/src/Panel.tsx')) {
    issues.push({
      check: 'agents',
      message: 'AGENTS.md references non-existent client/src/Home.tsx or client/src/Panel.tsx (use client/src/screens/)',
    });
  }

  if (/\bpanelRoutes\b/.test(content) || content.includes('module.export()')) {
    issues.push({
      check: 'agents',
      message: 'AGENTS.md references non-existent BurrowModule property "panelRoutes" or "module.export()" (use "panelApi" and "exportContent")',
    });
  }

  for (const requiredProp of ['title', 'panelApi', 'exportContent'] as const) {
    if (!new RegExp(`\\b${requiredProp}\\b`).test(content)) {
      issues.push({
        check: 'agents',
        message: `AGENTS.md must document BurrowModule property "${requiredProp}"`,
      });
    }
  }

  if (existsSync(promptsDocPath)) {
    const promptsContent = readFileSync(promptsDocPath, 'utf8');
    if (/\bpanelRoutes\b/.test(promptsContent) || promptsContent.includes('module.export()')) {
      issues.push({
        check: 'agents',
        message: 'PROMPTS.md references non-existent BurrowModule property "panelRoutes" or "module.export()" (use "panelApi" and "exportContent")',
      });
    }
  }

  for (const forbiddenTable of NON_EXISTENT_TABLES) {
    if (new RegExp(`\\b${forbiddenTable}\\b`).test(content)) {
      issues.push({
        check: 'agents',
        message: `AGENTS.md references non-existent table "${forbiddenTable}"`,
      });
    }
  }

  const knownTables = extractKnownTables();
  const codeSpans = Array.from(content.matchAll(/`([^`\n]+)`/g), (m) => m[1]!.trim());

  for (const token of codeSpans) {
    // Check explicit repo file paths (without placeholders like <id>, *, orvar/)
    if (
      /^(client|server|tools|data|docs)\/[A-Za-z0-9._/-]+\.(ts|tsx|css|json|md|sql|svg)$/.test(token) &&
      !token.endsWith('family.local.json')
    ) {
      const targetPath = join(rootDir, token);
      if (!existsSync(targetPath)) {
        issues.push({
          check: 'agents',
          message: `AGENTS.md references file path "${token}" which does not exist in the repository`,
        });
      }
    }

    // Check snake_case SQLite table identifiers
    if (
      /^(notes|cards|verse_state|review_state|reviews|users|sessions|audit_log|agent_tokens|tasks_[a-z_]+|owlery_[a-z_]+|grocery_[a-z_]+|calendar_[a-z_]+|pensieve_[a-z_]+|map_[a-z_]+|music_[a-z_]+)$/.test(
        token,
      )
    ) {
      if (!knownTables.has(token.toLowerCase())) {
        issues.push({
          check: 'agents',
          message: `AGENTS.md references SQLite table "${token}" which does not exist in schema migrations`,
        });
      }
    }
  }

  return issues;
}

export function verifyTypecheck(rootDir = REPO_ROOT): VerifyIssue[] {
  const res = Bun.spawnSync(['bunx', '--bun', 'tsc', '--noEmit'], {
    cwd: rootDir,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (res.exitCode !== 0) {
    const out = (res.stdout.toString() + '\n' + res.stderr.toString()).trim();
    return [{ check: 'tsc', message: `bunx tsc --noEmit failed:\n${out}` }];
  }
  return [];
}

function parseArgs(argv: string[]) {
  const checkRoomIds: string[] = [];
  const checkCssFiles: string[] = [];
  let familyFile: string | undefined;
  let mediaClean = false;
  let noTsc = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--media-clean') {
      mediaClean = true;
    } else if (arg === '--no-tsc') {
      noTsc = true;
    } else if (arg === '--check-room-id' && argv[i + 1]) {
      checkRoomIds.push(argv[++i]!);
    } else if (arg.startsWith('--check-room-id=')) {
      checkRoomIds.push(arg.slice('--check-room-id='.length));
    } else if (arg === '--check-css-file' && argv[i + 1]) {
      checkCssFiles.push(argv[++i]!);
    } else if (arg.startsWith('--check-css-file=')) {
      checkCssFiles.push(arg.slice('--check-css-file='.length));
    } else if (arg === '--family-file' && argv[i + 1]) {
      familyFile = argv[++i]!;
    } else if (arg.startsWith('--family-file=')) {
      familyFile = arg.slice('--family-file='.length);
    }
  }

  return { checkRoomIds, checkCssFiles, familyFile, mediaClean, noTsc };
}

if (import.meta.main) {
  const opts = parseArgs(process.argv.slice(2));
  const issues: VerifyIssue[] = [];

  if (opts.mediaClean && opts.checkRoomIds.length === 0 && opts.checkCssFiles.length === 0 && !opts.familyFile) {
    issues.push(...verifyMediaClean(REPO_ROOT));
  } else {
    issues.push(...verifyFamilyJson(opts.familyFile ? resolve(opts.familyFile) : undefined, REPO_ROOT));
    issues.push(...verifyMapRooms(opts.checkRoomIds, REPO_ROOT));
    issues.push(...verifyHousePack());
    issues.push(...verifyClientCss(opts.checkCssFiles, REPO_ROOT));
    issues.push(...verifyAgentsDoc(REPO_ROOT));
    if (opts.mediaClean) {
      issues.push(...verifyMediaClean(REPO_ROOT));
    }
    if (!opts.noTsc && opts.checkRoomIds.length === 0 && opts.checkCssFiles.length === 0) {
      issues.push(...verifyTypecheck(REPO_ROOT));
    }
  }

  if (issues.length > 0) {
    console.error(`verify-custom FAILED (${issues.length} issue${issues.length === 1 ? '' : 's'}):`);
    for (const issue of issues) {
      console.error(`  [${issue.check}] ${issue.message}`);
    }
    process.exit(1);
  }

  console.log('verify-custom PASSED: family.json, Map rooms/SVGs, the house pack, client CSS tokens, AGENTS.md, and checks clean.');
}
