export function musicIdType(id: unknown): 'track' | 'album' | 'artist' | 'playlist' | null {
  if (typeof id !== 'string') return null;
  const spotify = /^spotify:(track|album|artist|playlist):[A-Za-z0-9]{22}$/.exec(id);
  if (spotify) return spotify[1] as 'track' | 'album' | 'artist' | 'playlist';
  const library = /^library:\/\/playlist\/([1-9][0-9]{0,15})$/.exec(id);
  return library && Number.isSafeInteger(Number(library[1])) ? 'playlist' : null;
}

export function normalizeMusicId(uri: unknown, provider = process.env.BURROW_MUSIC_ASSISTANT_PROVIDER ?? 'spotify--sample'): string | null {
  if (musicIdType(uri)) return uri as string;
  if (typeof uri !== 'string') return null;
  const match = /^([^:]+):\/\/(track|album|artist|playlist)\/([A-Za-z0-9]{22})$/.exec(uri);
  return match && match[1] === provider ? `spotify:${match[2]}:${match[3]}` : null;
}

export function musicArtwork(url: unknown): string | null {
  return typeof url === 'string' && /^https:\/\/(?:(?:i|mosaic)\.scdn\.co|(?:pickasso|image-cdn-ak)\.spotifycdn\.com)\/[A-Za-z0-9/_-]+$/.test(url) ? url : null;
}
