/** Each of Home Assistant's fifteen skies in a word or two, as the wall and the printed slips say it. */
export const SKY_WORDS: Readonly<Record<string, string>> = {
  'clear-night': 'Clear',
  sunny: 'Sunny',
  partlycloudy: 'Partly cloudy',
  cloudy: 'Cloudy',
  fog: 'Fog',
  rainy: 'Rain',
  pouring: 'Pouring',
  hail: 'Hail',
  lightning: 'Storms',
  'lightning-rainy': 'Storms',
  snowy: 'Snow',
  'snowy-rainy': 'Sleet',
  windy: 'Windy',
  'windy-variant': 'Windy',
  exceptional: 'Wild weather',
};

/** The sky's word, or null for a sky Home Assistant does not name. */
export function skyWord(condition: string): string | null {
  return Object.hasOwn(SKY_WORDS, condition) ? SKY_WORDS[condition]! : null;
}
