import { useEffect, useState, type FormEvent } from 'react';
import { pluralOf } from '../../../shared/memory.ts';
import { api, isRefusal, type MemorySets } from '../api.ts';
import { plural } from '../ui.tsx';
import { openWithNewCard } from './DeckBrowser.tsx';

const ALL = 'all';

/** What a set holds, in a few words: "12 passages and 10 cards". */
export function setNote(set: MemorySets['sets'][number]): string {
  const held = [
    ...(set.pieces > 0 ? [plural(set.pieces, set.id === 'verses' ? 'passage' : 'piece')] : []),
    ...(set.cards > 0 ? [plural(set.cards, 'card')] : []),
  ];
  return held.length > 0 ? held.join(' and ') : 'Nothing in it yet';
}

/** Where a set's word turns up, so a Keeper sees what they are choosing. */
export function labelSample(one: string): string {
  const many = pluralOf(one.trim().toLowerCase() || 'line');
  return `Used in the labels: “Your ${many}”, “${many[0]!.toUpperCase()}${many.slice(1)} known”.`;
}

export function MemorySetFields({ view, disabled, adding, name, one, onChoose, onAdd, onName, onOne, onSave }: {
  view: MemorySets; disabled: boolean; adding: boolean; name: string; one: string;
  onChoose: (set: string) => void; onAdd: () => void; onName: (name: string) => void; onOne: (one: string) => void;
  onSave: (event: FormEvent) => void;
}) {
  const choices = [
    ...view.sets.map((set) => ({ id: set.id, label: set.name, note: setNote(set) })),
    { id: ALL, label: 'All sets, taking turns', note: 'A different set on the wall each week' },
  ];
  return (
    <fieldset disabled={disabled} style={{ marginTop: 20 }}>
      <legend>What we memorize</legend>
      <p style={{ margin: '4px 0' }}>
        Pick one set and the wall, practice, labels and drafted questions all change to it. Every set keeps its own progress.
      </p>
      {choices.map((choice) => (
        <label key={choice.id} style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 44, padding: '6px 0' }}>
          <input type="radio" name="house-memory" value={choice.id} checked={view.using === choice.id} onChange={() => onChoose(choice.id)} />
          <span>{choice.label}<br /><small>{choice.note}</small></span>
        </label>
      ))}
      {adding ? (
        <form className="kd-add-set" onSubmit={onSave}>
          <label>Name of the set
            <input className="field" value={name} maxLength={40} required onChange={(event) => onName(event.target.value)} />
          </label>
          <label>What one is called
            <input className="field" value={one} maxLength={20} required onChange={(event) => onOne(event.target.value)} />
          </label>
          <p><small>{labelSample(one)}</small></p>
          <button className="cta" type="submit" disabled={!name.trim() || !one.trim()}>Save, then add the first {one.trim().toLowerCase() || 'line'}</button>
        </form>
      ) : <button type="button" className="cta kd-add-set-open" onClick={onAdd}>Add a set</button>}
    </fieldset>
  );
}

/** What the house memorizes, at the Keeper's Desk. Shows nothing where sets do not apply (the new Remembrall keeps its own decks). */
export function MemorySetChoice({ go = (href) => window.location.assign(href) }: { go?: (href: string) => void }) {
  const [view, setView] = useState<MemorySets | null>(null);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [one, setOne] = useState('line');
  const said = (error: unknown) => (error instanceof Error && error.message ? error.message : 'That did not save.');

  useEffect(() => {
    api.memorySets().then(setView).catch((error: unknown) => {
      if (isRefusal(error)) setView(null);
      setNotice(said(error));
    });
  }, []);

  async function choose(set: string) {
    if (pending || view?.using === set) return;
    setPending(true);
    setNotice(null);
    try {
      await api.useMemorySet(set);
      // Every surface takes its words as it loads; reload so this one does too.
      window.location.reload();
    } catch (error) {
      setNotice(said(error));
      setPending(false);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setNotice(null);
    try {
      const made = await api.addMemorySet(name.trim(), one.trim());
      openWithNewCard(made.deck);
      go(`/decks/${made.deck}`);
    } catch (error) {
      setNotice(said(error));
      setPending(false);
    }
  }

  return (
    <>
      {notice ? <p role="alert">{notice}</p> : null}
      {view?.using ? (
        <MemorySetFields
          view={view} disabled={pending} adding={adding} name={name} one={one}
          onChoose={(set) => void choose(set)} onAdd={() => setAdding(true)}
          onName={setName} onOne={setOne} onSave={(event) => void save(event)}
        />
      ) : null}
    </>
  );
}
