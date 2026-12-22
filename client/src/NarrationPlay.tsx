import { byKids } from './words.ts';
import { useEffect, useRef, useState } from 'react';
import type { DevotionNarration } from './api.ts';

// Ephemeral media coordination only. No person, history or storage is involved.
let activeAudio: HTMLAudioElement | null = null;
function claimAudio(audio: HTMLAudioElement) {
  if (activeAudio && activeAudio !== audio) activeAudio.pause();
  activeAudio = audio;
}

export function NarrationPlay({ src, prepare, onPrepared }: {
  src?: string;
  prepare?: () => Promise<DevotionNarration>;
  onPrepared?: (value: DevotionNarration) => void;
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const pending = useRef(false);
  const playAfterCommit = useRef(false);
  const mounted = useRef(true);
  const [preparedSrc, setPreparedSrc] = useState<string | undefined>();
  const [making, setMaking] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    mounted.current = true;
    const audio = audioRef.current;
    return () => {
      mounted.current = false;
      playAfterCommit.current = false;
      audio?.pause();
      if (activeAudio === audio) activeAudio = null;
    };
  }, []);

  const audioSource = src ?? preparedSrc;
  function finish() {
    pending.current = false;
    if (mounted.current) setMaking(false);
  }
  async function play(audio: HTMLAudioElement, justMade = false) {
    claimAudio(audio);
    try { await audio.play(); }
    catch {
      if (!mounted.current) return;
      setPlaying(false);
      // A phone forgets the tap while the voice is being made; that is a ready clip, not a failure.
      setError(justMade ? byKids("Daddy's voice is ready. Tap Play.", 'The reading is ready. Tap Play.') : 'The audio could not play. Try Play again.');
    }
  }
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !audioSource || !playAfterCommit.current) return;
    playAfterCommit.current = false;
    // React has committed src before this effect. A second imperative assignment reloads it.
    void play(audio, true).finally(finish);
  }, [audioSource]);

  async function toggle() {
    if (pending.current) return;
    const audio = audioRef.current;
    if (!audio) return;
    if (!audio.paused) { audio.pause(); return; }
    pending.current = true;
    setError(null);
    let queued = false;
    try {
      const url = audioSource;
      if (!url && prepare) {
        setMaking(true);
        const result = await prepare();
        if (!mounted.current) return;
        onPrepared?.(result);
        if (!result.tts_live || result.state !== 'ready' || !result.audio) return;
        playAfterCommit.current = true;
        setPreparedSrc(result.audio);
        queued = true;
        return;
      }
      if (!url || !mounted.current) return;
      await play(audio);
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : 'Narration could not be made. Try later.');
    } finally {
      if (!queued) finish();
    }
  }

  return <div className="narration">
    <button className="narration-play" type="button" aria-pressed={playing} disabled={making}
      onPointerDown={event => event.stopPropagation()}
      onClick={() => toggle()}>
      {making ? byKids("making Daddy's voice…", 'making the reading…') : playing ? 'Pause' : 'Play'}
    </button>
    <audio ref={audioRef} src={audioSource} preload="none"
      onPlay={() => { const audio = audioRef.current; if (audio) claimAudio(audio); setPlaying(true); }}
      onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
      onError={() => { setPlaying(false); setError('The audio could not play. Try Play again.'); }} />
    {error ? <p className="narration-status" role="status">{error}</p> : null}
  </div>;
}
