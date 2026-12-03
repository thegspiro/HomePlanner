import type { DB } from '../../server/db.ts';

/**
 * A populated prayer folder, written by direct inserts (prayer batch P5a).
 *
 * The folder routes arrive in a later piece (P5b), so the tests of the walls
 * and the migration rehearsal's rollback probe build folders straight into the
 * tables. Every piece of text carries `sentinel`, so a test can search any
 * response, export file or table for it and know a folder leaked.
 *
 * What one call writes: a folder with two names, a share list, one active
 * request with an update and a note, one answered request with its story, one
 * set-down request, a daily number, a name tally, a name gap and a name note, and the maker's
 * request tally, gap and last-prayed day. Test data never uses a
 * real employee's name: the names are invented.
 */
export type FolderFixture = {
  folder: string;
  names: [string, string];
  requests: { active: string; answered: string; retired: string };
  update: string;
  note: string;
  nameNote: string;
  /** Every id the fixture wrote, for leak searches. */
  ids: string[];
  /** Every text the fixture wrote, each containing the sentinel. */
  texts: string[];
};

export function insertFolder(db: DB, f: { id: string; maker: string; name: string; shares?: string[]; at?: string }): void {
  const at = f.at ?? new Date().toISOString();
  db.query('INSERT INTO prayer_folders(id,maker,name,created_at,updated_at) VALUES(?,?,?,?,?)').run(f.id, f.maker, f.name, at, at);
  for (const user of f.shares ?? []) {
    db.query('INSERT INTO prayer_folder_shares(folder_id,user_id,added_at) VALUES(?,?,?)').run(f.id, user, at);
  }
}

export function insertFolderName(db: DB, n: { id: string; folder: string; name: string; addedBy?: string | null; at?: string }): void {
  db.query('INSERT INTO prayer_folder_names(id,folder_id,name,added_by,created_at) VALUES(?,?,?,?,?)')
    .run(n.id, n.folder, n.name, n.addedBy ?? null, n.at ?? new Date().toISOString());
}

/** A folder request: private tier, about its name's text, in one folder and under one name. */
export function insertFolderRequest(db: DB, r: {
  id: string; folder: string; name: string; subject: string; need: string; asker: string;
  state?: 'active' | 'answered' | 'retired'; answer?: string; day?: string; at?: string;
}): void {
  const at = r.at ?? new Date().toISOString();
  const state = r.state ?? 'active';
  db.query(
    `INSERT INTO prayer_requests(id,subject_user_id,subject_name,need,asked_by,visibility,list,subject_can_see,state,
       answer,answered_by,answered_on,created_at,updated_at,folder_id,name_id)
     VALUES(?,NULL,?,?,?,'private','family',0,?,?,?,?,?,?,?,?)`,
  ).run(r.id, r.subject, r.need, r.asker, state, state === 'answered' ? r.answer ?? `story ${r.id}` : null,
    state === 'answered' ? r.asker : null, state === 'answered' ? r.day ?? at.slice(0, 10) : null, at, at, r.folder, r.name);
}

export function seedFolder(db: DB, opts: {
  key: string;
  maker: string;
  shares?: string[];
  sentinel?: string;
  /** Who asked the requests; the maker by default. */
  asker?: string;
  day?: string;
  at?: string;
}): FolderFixture {
  const at = opts.at ?? new Date().toISOString();
  const day = opts.day ?? at.slice(0, 10);
  const s = opts.sentinel ?? `FOLDERSENTINEL${opts.key.toUpperCase()}`;
  const asker = opts.asker ?? opts.maker;
  const id = (part: string) => `fixture-folder-${opts.key}-${part}`;
  const folder = id('folder');
  const names: [string, string] = [id('name-a'), id('name-b')];
  const requests = { active: id('request-active'), answered: id('request-answered'), retired: id('request-retired') };
  const texts = {
    folder: `${s} folder`, nameA: `${s} Ferris Quill family`, nameB: `${s} the shop`,
    active: `${s} active need`, answered: `${s} answered need`, retired: `${s} set down need`, story: `${s} what God did`,
    update: `${s} update body`, note: `${s} note body`, nameNote: `${s} name note body`,
  };
  db.transaction(() => {
    insertFolder(db, { id: folder, maker: opts.maker, name: texts.folder, shares: opts.shares, at });
    insertFolderName(db, { id: names[0], folder, name: texts.nameA, addedBy: opts.maker, at });
    insertFolderName(db, { id: names[1], folder, name: texts.nameB, addedBy: opts.maker, at });
    const request = (rid: string, name: string, need: string, state: 'active' | 'answered' | 'retired') =>
      insertFolderRequest(db, { id: rid, folder, name, subject: name === names[0] ? texts.nameA : texts.nameB, need, asker, state,
        answer: state === 'answered' ? texts.story : undefined, day, at });
    request(requests.active, names[0], texts.active, 'active');
    request(requests.answered, names[1], texts.answered, 'answered');
    request(requests.retired, names[1], texts.retired, 'retired');
    db.query('INSERT INTO prayer_updates(id,request_id,author,body,created_at) VALUES(?,?,?,?,?)')
      .run(id('update'), requests.active, asker, texts.update, at);
    db.query('INSERT INTO prayer_notes(id,request_id,author,body,created_at) VALUES(?,?,?,?,?)')
      .run(id('note'), requests.active, asker, texts.note, at);
    db.query('INSERT INTO prayer_folder_numbers(folder_id,user_id,daily,set_by,updated_at) VALUES(?,?,2,?,?)')
      .run(folder, opts.maker, opts.maker, at);
    db.query('INSERT INTO prayer_folder_name_tally(name_id,user_id,times) VALUES(?,?,3)').run(names[0], opts.maker);
    db.query('INSERT INTO prayer_folder_name_rhythm(name_id,user_id,stage,next_due) VALUES(?,?,4,?)').run(names[0], opts.maker, day);
    db.query('INSERT INTO prayer_folder_name_notes(id,name_id,author,body,created_at) VALUES(?,?,?,?,?)')
      .run(id('name-note'), names[0], opts.maker, texts.nameNote, at);
    // The maker's own prayer records on the folder request, in the shared request tables.
    db.query('INSERT INTO prayer_tally(request_id,user_id,times) VALUES(?,?,2)').run(requests.active, opts.maker);
    db.query("INSERT INTO prayer_rhythm(kind,ref,user_id,stage,next_due) VALUES('request',?,?,2,?)").run(requests.active, opts.maker, day);
    db.query('INSERT INTO prayer_last(request_id,user_id,day) VALUES(?,?,?)').run(requests.active, opts.maker, day);
  })();
  return {
    folder, names, requests, update: id('update'), note: id('note'), nameNote: id('name-note'),
    ids: [folder, ...names, requests.active, requests.answered, requests.retired, id('update'), id('note'), id('name-note')],
    texts: Object.values(texts),
  };
}
