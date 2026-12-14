import { describe, it, expect } from 'vitest';
import { isTrackDataComplete } from '../src/utils/trackStatus';
import type { Track } from '../src/types';

describe('isTrackDataComplete', () => {
  it('returns true when all metadata fields and cover are present', () => {
    const completeTrack: Track = {
      id: 1,
      path: '/music/complete.mp3',
      title: 'Ghost',
      artist: 'Motorama',
      album: 'Alps',
      year: 2010,
      genre: 'Post-Punk',
      duration: 210,
      lyrics: null,
      cover_path: '/covers/alps.jpg',
      synced: false,
    };
    expect(isTrackDataComplete(completeTrack)).toBe(true);
  });

  it('returns false when cover is missing', () => {
    const noCover: Track = {
      id: 2,
      path: '/music/nocover.mp3',
      title: 'Ghost',
      artist: 'Motorama',
      album: 'Alps',
      year: 2010,
      genre: 'Post-Punk',
      duration: 210,
      lyrics: null,
      cover_path: null,
      synced: false,
    };
    expect(isTrackDataComplete(noCover)).toBe(false);
  });

  it('returns false when artist is Desconocido or empty', () => {
    const unknownArtist: Track = {
      id: 3,
      path: '/music/unknown.mp3',
      title: 'Song',
      artist: 'Desconocido',
      album: 'Album',
      year: 2020,
      genre: 'Rock',
      duration: 180,
      lyrics: null,
      cover_path: '/covers/art.jpg',
      synced: false,
    };
    expect(isTrackDataComplete(unknownArtist)).toBe(false);
  });

  it('returns false when year is missing or zero', () => {
    const noYear: Track = {
      id: 4,
      path: '/music/noyear.mp3',
      title: 'Song',
      artist: 'Artist',
      album: 'Album',
      year: null,
      genre: 'Rock',
      duration: 180,
      lyrics: null,
      cover_path: '/covers/art.jpg',
      synced: false,
    };
    expect(isTrackDataComplete(noYear)).toBe(false);
  });
});
