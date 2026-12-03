const messages = {
  rooms: 'The rooms could not be checked. Check the house connection.',
  browse: 'Favorites and saved playlists could not be loaded. Try again in a moment.',
  queue: 'Up next could not be checked. Check the house connection.',
  search: 'Spotify search could not finish. Try again after a moment.',
  collection: 'The songs in this collection could not be loaded. Try again in a moment.',
  command: 'Music could not finish that speaker command. Check the rooms before trying again.',
  heart: 'Your favorite could not be saved. Try again in a moment.',
  target: 'That room could not be selected. Check the house connection.',
  keeper: 'Home speakers could not be loaded or saved. Try again in a moment.',
};
/** Only the Music API boundary constructs these after applying its response policy. */
export class MusicRequestError extends Error {}
export function musicFailure(context: keyof typeof messages, error?: unknown) {
  return error instanceof MusicRequestError ? error.message : messages[context];
}
