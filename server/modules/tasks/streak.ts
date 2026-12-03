export type OccurrenceDay = {
  day: string;
  parts: readonly string[];
};
/** Inputs are effective done marks; send-backs and unticks have already been folded. */
export function streakOf(occurrences: readonly OccurrenceDay[], marks: readonly {
  day: string;
  part: string;
}[], pardons: readonly {
  day: string;
}[], today: string): number {
  const done = new Set(marks.map(m => `${m.day}:${m.part}`));
  const forgiven = new Set(pardons.map(p => p.day));
  let streak = 0;
  for (const occurrence of [...occurrences].filter(o => o.day <= today).sort((a, b) => b.day.localeCompare(a.day))) {
    if (forgiven.has(occurrence.day) || occurrence.parts.every(p => done.has(`${occurrence.day}:${p}`)))
      streak++;
    else if (occurrence.day !== today)
      break;
  }
  return streak;
}
