import type { Track } from '../types';

/**
 * Determines whether a track has all standard metadata fields completed:
 * title, artist, album, positive year, genre, and cover art.
 */
export function isTrackDataComplete(track: Track): boolean {
  const hasTitle = Boolean(track.title?.trim());
  const hasArtist = Boolean(track.artist?.trim() && track.artist !== 'Desconocido');
  const hasAlbum = Boolean(track.album?.trim() && track.album !== 'Desconocido');
  const hasYear = Boolean(track.year && track.year > 0);
  const hasGenre = Boolean(track.genre?.trim());
  const hasCover = Boolean(track.cover_path?.trim());

  return hasTitle && hasArtist && hasAlbum && hasYear && hasGenre && hasCover;
}
