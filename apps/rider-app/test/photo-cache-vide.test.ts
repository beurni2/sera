import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expoPhotoSource } from '../src/net/expoPhotoSource';
import { __files, __resetFiles } from './doubles/expo-file-system';
import { armerManipulateur, journalManipulateur } from './doubles/expo-image-manipulator';
import { armerAppareil } from './doubles/expo-image-picker';

/**
 * ═══ A PROOF PHOTO LEAVES NOTHING BEHIND IN THE PHONE'S CACHE ═══
 *
 * The camera sheet hands over its full-size shot as a file in the app's cache,
 * and every save of the smaller copy is a file there too. The capture returns
 * the bytes it needs, so once it has them no file of the shot is kept: not the
 * camera's original, not any of the saves the size ladder tried — whether the
 * capture returns a photo or not. A phone handed to someone else must not hold
 * a parcel's photos.
 *
 * Driven on the real `expoPhotoSource` with the native doubles only; the
 * doubles write each file where the native module writes it (see their bounds).
 */

const cache = (): string[] => Object.keys(__files()).filter((n) => /^(shot|save)-\d+\.jpg$/.test(n));

beforeEach(() => {
  __resetFiles();
});
afterEach(() => {
  armerManipulateur(null);
  armerAppareil(null);
});

describe('a capture keeps no file of the shot', () => {
  it('a photo taken: the bytes come back and neither the original nor any save stays in the cache', async () => {
    armerAppareil({ width: 4000, height: 3000 });
    armerManipulateur({ source: { width: 4000, height: 3000 }, conteneur: 'telephone' });
    const bytes = await expoPhotoSource.capture();
    expect(bytes).not.toBeNull();
    const saves = journalManipulateur().filter((e) => e[0] === 'save').length;
    expect(saves, 'the ladder saved at least once').toBeGreaterThan(0);
    expect(cache(), 'files of the shot left on the phone').toEqual([]);
  });

  it('a save cut short that the capture refuses: it throws, and still no file stays', async () => {
    armerAppareil({ width: 1024, height: 768 });
    armerManipulateur({ source: { width: 1024, height: 768 }, conteneur: 'illisible' });
    await expect(expoPhotoSource.capture()).rejects.toThrow();
    expect(cache(), 'files of the shot left on the phone').toEqual([]);
  });

  it('the rider closes the camera: nothing was written, nothing is deleted, nothing throws', async () => {
    armerAppareil('annule');
    expect(await expoPhotoSource.capture()).toBeNull();
    expect(cache()).toEqual([]);
  });
});
