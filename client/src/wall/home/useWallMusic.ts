import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type WallMusicResult, type WallMusicState } from '../../api.ts';
import { wallMusicProblem, wallNextRead, wallTakeoverWords } from './music-live.ts';

/** A question the wall asks before it replaces a family member's music (ISC-215). */
export type WallMusicQuestion = { words: string; replace: () => void; keep: () => void };

export type WallMusic = {
  /** The last read of the speakers, or null before the first one answers. */
  state: WallMusicState | null;
  busy: boolean;
  problem: string;
  question: WallMusicQuestion | null;
  /** Send a command; a takeover answer becomes `question`, anything else a line or nothing. */
  run: (command: (confirmation?: string) => Promise<WallMusicResult>) => void;
};

/**
 * The wall's music: reads `/api/panel/m/music/state` every 4 s while mounted
 * (ISC-61) and runs commands one at a time. A read sent before a command
 * finished is never shown after it, so a slow poll cannot put back the state
 * a tap just changed; the read after every command is sent at once.
 */
export function useWallMusic(): WallMusic {
  const [state, setState] = useState<WallMusicState | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [question, setQuestion] = useState<WallMusicQuestion | null>(null);
  // Each read and each finished command takes the next number; a read older than the last command is dropped.
  const count = useRef(0);
  const settledAt = useRef(0);
  const alive = useRef(true);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const read = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    const asked = ++count.current;
    // Reads start every 4 s, not 4 s after an answer, so a slow answer never pushes a change past 5 s (ISC-61).
    const started = Date.now();
    try {
      const next = await api.panelMusicState();
      if (alive.current && asked > settledAt.current) setState(next);
    } catch {
      // The card keeps its last read; the next one tries again.
    } finally {
      if (alive.current && asked === count.current) timer.current = setTimeout(() => { void read(); }, wallNextRead(started, Date.now()));
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    void read();
    return () => {
      alive.current = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [read]);

  const run = useCallback((command: (confirmation?: string) => Promise<WallMusicResult>) => {
    const send = async (confirmation?: string) => {
      setBusy(true);
      setProblem('');
      setQuestion(null);
      try {
        const result = await command(confirmation);
        if (!alive.current) return;
        if ('outcome' in result && result.outcome === 'takeover') {
          const token = result.confirmation;
          setQuestion({ words: wallTakeoverWords(result), replace: () => { void send(token); }, keep: () => setQuestion(null) });
        } else setProblem(wallMusicProblem(result));
      } catch (error) {
        if (alive.current) setProblem(error instanceof Error && error.message ? error.message : 'The speakers did not answer. Try again in a moment.');
      } finally {
        settledAt.current = ++count.current;
        if (alive.current) {
          setBusy(false);
          void read();
        }
      }
    };
    void send();
  }, [read]);

  return { state, busy, problem, question, run };
}
