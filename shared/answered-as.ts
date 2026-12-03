/**
 * Who an `/api/` answer was produced for (smooth pass round 3, ISA Decisions 2026-11-12 19:40 S1 and 19:50 A1/A2).
 *
 * The server writes one response header on every answer under `/api/`. Its value is one of three kinds:
 *
 *   - a person's or an agent's stamp: 32 lowercase hex characters, a plain unsalted digest of the identity the
 *     request was answered as (`stampOf` in `server/auth.ts`);
 *   - `ANSWERED_AS_NOBODY`: the request resolved to an anonymous caller;
 *   - `ANSWERED_AS_UNRESOLVED`: no identity was resolved for this answer at all (the refusals made before an actor
 *     exists, the sign-in answer, a crash outside the router). The client treats it as neutral.
 *
 * Shared by the server, which writes it, and the client's kept store, which reads it. Values only: no import.
 */
export const ANSWERED_AS_HEADER = 'x-burrow-as';
export const ANSWERED_AS_NOBODY = 'nobody';
export const ANSWERED_AS_UNRESOLVED = 'unresolved';
/** The shape of a person's or an agent's stamp. */
export const ANSWERED_AS_STAMP = /^[0-9a-f]{32}$/;
