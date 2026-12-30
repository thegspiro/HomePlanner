/**
 * The Faces page's calls (run ISA wall-kit F1, ISC-11,
 * ISC-12): lane C's file. Each change answers with the whole page, so a change
 * is never followed by a second read that could land out of order. The shape
 * restates `FacesPage` in server/modules/pensieve/faces.ts; test/wall-faces-page.test.tsx
 * holds the two the same.
 */
import { call } from '../../api.ts';

export type FacesPage = {
  library_connected: boolean;
  people: {
    id: string;
    name: string;
    names: string[];
    first_name_only: boolean;
    photo: string | null;
    /** The server the chosen face is on, or null for the letter. */
    server: string | null;
    face: string | null;
    /** Every Immich person linked to them; `face` is null for a stale link (its person is not listed now). */
    links: { server: string; serverName: string; personId: string; immichName: string; face: string | null }[];
  }[];
  library: { id: string; server: string; serverName: string; name: string; immichName: string; face: string; linkedTo: { userId: string; name: string } | null }[];
  /** More than one server is configured (the `.env` one and every page server, a broken one included): server labels show. */
  multiServer: boolean;
  /** Named Immich people, on registered servers, linked to nobody. */
  unlinkedCount: number;
};

const BASE = '/api/m/pensieve/faces';

export const facesApi = {
  page: () => call<FacesPage>(BASE),
  /** A face a server's photo library knows, or null for the letter. */
  choose: (userId: string, face: { server: string; personId: string } | null) =>
    call<FacesPage>(`${BASE}/${encodeURIComponent(userId)}/photo`, { method: 'PUT', body: JSON.stringify(face ?? { personId: null }) }),
  /** The names a title may call this person; none goes back to their first name. */
  names: (userId: string, names: string[]) =>
    call<FacesPage>(`${BASE}/${encodeURIComponent(userId)}/names`, { method: 'PUT', body: JSON.stringify({ names }) }),
  /** Link an Immich person to this member; one held by someone else is a 409 (`ApiError`) unless `move` is true. */
  link: (userId: string, person: { server: string; personId: string }, move?: boolean) =>
    call<FacesPage>(`${BASE}/${encodeURIComponent(userId)}/links`, {
      method: 'PUT',
      body: JSON.stringify(move ? { server: person.server, personId: person.personId, move: true } : { server: person.server, personId: person.personId }),
    }),
  /** Unlink one of this member's Immich people, stale or not. */
  unlink: (userId: string, server: string, personId: string) =>
    call<FacesPage>(`${BASE}/${encodeURIComponent(userId)}/links/${encodeURIComponent(server)}/${encodeURIComponent(personId)}`, { method: 'DELETE' }),
};

/** A typed line of names, as the page sends it: split on commas, each trimmed, blanks dropped. */
export function namesFromLine(line: string): string[] {
  return line.split(',').map((name) => name.trim().replace(/\s+/g, ' ')).filter(Boolean);
}

/** A person's names as the page's one line shows them. */
export function lineFromNames(names: readonly string[]): string {
  return names.join(', ');
}
