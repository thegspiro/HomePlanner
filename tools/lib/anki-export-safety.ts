/** One file safety boundary for staged files and the text-only Anki export. */
const countFields = ['notes', 'cards', `rev${'log'}`, 'decks', 'deck_config', 'notetypes', 'tags', 'graves', 'media'] as const;
export function assertNoAnkiRuntime(path: string, bytes?: Uint8Array): void {
  const normalized = path.replaceAll('\\', '/').toLowerCase();
  const parts = normalized.split('/');
  const filename = parts.at(-1)!;
  const privateRoot = parts.some(p =>
    ['backups', 'anki-backups', 'anki-sync', 'sync-server', 'burrow-anki-sync'].includes(p) ||
    p.endsWith('.media'));
  if (privateRoot || normalized.startsWith('collections/') || normalized.startsWith('sidecar/collections/') ||
      normalized.startsWith('uploads/') || normalized.startsWith('sidecar/uploads/') ||
      normalized.startsWith('var/') ||
      /\.(?:anki2|anki21|anki21b|colpkg|apkg|secret)(?:$|[.-])/.test(filename) ||
      /\.media\.db2/.test(filename) || /hkey.*\.json/.test(filename) ||
      filename.startsWith('.hkeys-') || filename === 'collection.lock' ||
      filename.startsWith('proxy-secret') || /secret.*\.json$/.test(filename) ||
      filename === '.env' || (filename.startsWith('.env.') && filename !== '.env.example') ||
      (normalized.includes('export/anki/') && !normalized.endsWith('export/anki/manifest.txt'))) {
    throw new Error('refusing private Anki runtime or credential file: ' + path);
  }
  if (bytes) {
    // A strict counts/checksums manifest cannot contain credential values.
    // A legitimate collection named "hkey" is a roster name, not a token.
    if (normalized === 'export/anki/manifest.txt') {
      try { assertAnkiManifest(Buffer.from(bytes).toString('utf8')); return; }
      catch { /* Invalid manifests still get the unchanged private-byte sweep. */ }
    }
    const text = Buffer.from(bytes).toString('latin1');
    if (text.startsWith('SQLite format 3\x00') ||
        (text.startsWith('PK') && /collection\.anki(?:2|21b?)/i.test(text)) ||
        ((normalized.startsWith('export/') || /\.(?:json|txt|conf)$/.test(filename)) &&
         /"hkey"\s*:|\$(?:argon2(?:id|i|d)?|pbkdf2-sha256)\$/.test(text))) {
      throw new Error('refusing private database, Anki package or credential bytes: ' + path);
    }
  }
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid Anki manifest object');
  return value as Record<string, unknown>;
}

function exact(value: Record<string, unknown>, keys: string[]): void {
  if (Object.keys(value).sort().join(',') !== keys.sort().join(',')) throw new Error('invalid Anki manifest fields');
}

function hash(value: unknown): void {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw new Error('invalid Anki checksum');
}

/** Allow counts/checksums and canonical backup names only, never arbitrary text. */
export function assertAnkiManifest(content: string): void {
  const data = object(JSON.parse(content));
  exact(data, ['format', 'collections']);
  if (data.format !== 1) throw new Error('invalid Anki manifest format');
  const collections = object(data.collections);
  if (!Object.keys(collections).length) throw new Error('empty Anki manifest corpus');
  for (const [person, raw] of Object.entries(collections)) {
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(person) || person === '.' || person === '..') throw new Error('invalid Anki person');
    const entry = object(raw);
    exact(entry, ['counts', 'custom_data_sha256', 'media_sha256', 'nightly', 'weekly']);
    const counts = object(entry.counts);
    exact(counts, [...countFields]);
    for (const count of Object.values(counts)) {
      if (!Number.isSafeInteger(count) || (count as number) < 0) throw new Error('invalid Anki count');
    }
    hash(entry.custom_data_sha256);
    hash(entry.media_sha256);
    for (const kind of ['nightly', 'weekly']) {
      const backup = object(entry[kind]);
      exact(backup, ['name', 'sha256']);
      hash(backup.sha256);
      if (typeof backup.name !== 'string' ||
          !backup.name.startsWith(person + '/' + kind + '/') ||
          !/^[a-z0-9._-]+\/(?:nightly|weekly)\/\d{8}T\d{12}Z\/collection\.colpkg$/.test(backup.name)) {
        throw new Error('invalid Anki backup name');
      }
      ankiBackupTime(backup.name);
    }
  }
  // Canonical JSON also rejects duplicate keys or hidden text in overwritten
  // values. The sidecar emits exactly this pretty-printed representation.
  if (content !== JSON.stringify(data, null, 2) + '\n') throw new Error('noncanonical Anki manifest');
}

export function ankiBackupTime(name: string): number {
  const stamp = name.split('/')[2];
  const iso = `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:${stamp.slice(13, 15)}.${stamp.slice(15, 18)}Z`;
  const time = Date.parse(iso);
  if (!Number.isFinite(time) || new Date(time).toISOString() !== iso) throw new Error('invalid Anki backup timestamp');
  return time;
}

export function staleAnkiManifest(content: string, now = Date.now()): boolean {
  const data = JSON.parse(content);
  return Object.values(data.collections).some(entry =>
    now - ankiBackupTime((entry as { nightly: { name: string } }).nightly.name) > 48 * 3600000);
}
