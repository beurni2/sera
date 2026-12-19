import { File } from 'expo-file-system';
import { bytesFromBase64, type PhotoSource } from './evidence-capture';
import { assertExifFree, stripJpegMetadata } from './jpeg-metadata';
import { EVIDENCE_MAX_EDGE, resizeForEvidence, saveWithinEvidenceBudget } from './photo-bounds';

/**
 * ⚠ LOADED ON FIRST USE, NEVER AT IMPORT — and this is not style, it is what
 * keeps an already-installed build alive.
 *
 * `runtimeVersion.policy` is `sdkVersion`, so adding a NATIVE module does not
 * change the runtime version: an `eas update` publishes this JS to preview
 * clients that were built BEFORE these modules existed and have no native code
 * for them. `App.tsx` imports this file at module scope, so a top-level
 * `import 'expo-image-picker'` would throw while the bundle is loading and
 * **kill the app on launch** for anyone holding the older binary.
 *
 * Required lazily, the miss lands on the « Prendre la photo » tap instead: the
 * port answers `unreachable`, the screen says the photo did not go, and every
 * other screen still works. **The real fix is a new native build** (`eas build`
 * after `expo-image-picker` + `expo-image-manipulator` were added); this is
 * what keeps the app usable until that build is installed.
 *
 * Boutik+ settled this exact question in `studio/pick-native.ts`; this is the
 * same pattern, and departing from it was my mistake.
 */
type PickerModule = typeof import('expo-image-picker');
type ManipulatorModule = typeof import('expo-image-manipulator');
declare const require: (id: string) => unknown;
let pickerModule: PickerModule | null = null;
let manipulatorModule: ManipulatorModule | null = null;
function imagePicker(): PickerModule {
  pickerModule ??= require('expo-image-picker') as PickerModule;
  return pickerModule;
}
function imageManipulator(): ManipulatorModule {
  manipulatorModule ??= require('expo-image-manipulator') as ManipulatorModule;
  return manipulatorModule;
}

/**
 * SE-LIVE-4c-vii · the DEVICE binding for the proof photo — the same thin-I/O
 * shape `expoConnectivity` uses for the network. It is the only file that
 * touches the camera and it holds no rule: the size and byte DECISIONS live in
 * `photo-bounds.ts`, which is pure and is tested. Under vitest it runs only in
 * the walks, over the camera and manipulator doubles in `test/doubles/`.
 *
 * FOUNDER RULING (2026-08-07): « build the photo capture ».
 *
 * ⚠ TWO ROUNDS OF THE SAME BUG, AND BOTH ARE WHY THIS FILE READS LIKE THIS.
 *   · Round two: this was a stub returning `null` for ever, called by nothing.
 *     The rider tapped an ENABLED send button and nothing happened, ever.
 *   · Round three: the camera worked and every upload was REFUSED.
 *     `quality` is JPEG compression, not a resize, and `expo-image-picker` has
 *     no resize option — so the capture went up at the sensor's native size,
 *     and media-service refuses anything outside a 2048 box. Every phone in
 *     this market shoots wider than that. « Cette photo n'a pas été acceptée.
 *     Reprenez-la. » — and retaking gave the same answer for ever.
 *
 * So the picture is now resized ON THE DEVICE before it is handed back, which
 * is the contract the bucket's own comment states (« the app resizes on
 * device ») and which Boutik+ has always honoured in `studio/normalization.ts`.
 *
 * ═══ WHY `expo-image-picker`, AND WHY BASE64 ═══
 *
 * The founder named the outcome, not the library, so the choice is mine and
 * reversible: `launchCameraAsync` is ONE system sheet — no screen of our own,
 * no preview surface to keep at 60 fps on a 1 GB phone, and the handset's own
 * camera app, which the rider already knows. `expo-camera` would give a framed,
 * branded proof-photo moment at the cost of its own screen and permission flow;
 * swapping is a one-file change.
 *
 * The picker is asked for a URI, not base64: the full-size original never has
 * to exist as a string in memory on a 1 GB phone. Only the RESIZED derivative
 * is encoded, and that is what becomes bytes.
 *
 * A CANCELLED SHOT RETURNS null, which the port reads as « cancelled » — the
 * rider's own decision, reported at nobody. A REFUSED PERMISSION returns
 * `'refusee'`: the camera never opens, and the screen says where to allow it.
 */
/** A file the native module already lost (the system cleared its cache) is
 *  gone already, and the native delete throws on it: it never costs the rider
 *  the photo he just took. */
function effacer(uri: string): void {
  try {
    new File(uri).delete();
  } catch {
    // Already gone.
  }
}

export const expoPhotoSource: PhotoSource = {
  async capture(): Promise<Uint8Array | null | 'refusee'> {
    const permission = await imagePicker().requestCameraPermissionsAsync();
    if (!permission.granted) return 'refusee';

    const result = await imagePicker().launchCameraAsync({
      mediaTypes: ['images'],
      // No EXIF: it carries GPS, and the rider's location is not this act's to
      // record. The custody ledger binds the photo by its own chain ids.
      exif: false,
      allowsEditing: false,
    });
    if (result.canceled) return null;

    const asset = result.assets?.[0];
    if (asset === undefined) return null;

    // The camera's own shot and every save the size ladder writes are files
    // in the app's cache. The capture keeps only the bytes it returns, so each
    // of those files leaves the phone once the capture ends, whatever its end.
    const fichiers: string[] = [asset.uri];
    try {
      // ⚠ DOWNSCALE FIRST — see the header. `manipulate()` decodes once and the
      // decoded image is handed straight to the encode step (the Boutik+
      // precedent), which matters while a low-end phone is holding the bitmap.
      const { ImageManipulator, SaveFormat } = imageManipulator();
      // A context keeps what it opened and what it rendered (on Android and iOS
      // alike), so releasing only the images would let go of nothing: every
      // context is released once it has rendered, or failed to. Release only
      // drops the app's hold; the platform frees a bitmap when nothing holds it.
      const context = ImageManipulator.manipulate(asset.uri);
      let rendered: Awaited<ReturnType<typeof context.renderAsync>>;
      try {
        const resize = resizeForEvidence(asset.width, asset.height);
        if (resize !== null) context.resize(resize);
        rendered = await context.renderAsync();
      } finally {
        context.release();
      }

      // Evidence, not photography: it has to leave the stall on a bad network,
      // so it is saved lighter, then smaller, until it fits its budget — and at
      // the legibility floor it leaves anyway (`saveWithinEvidenceBudget`).
      let current = rendered;
      try {
        const bytes = await saveWithinEvidenceBudget(
          rendered,
          async (image, compress) => {
            const saved = await image.saveAsync({
              compress,
              // The manipulator decodes to a platform bitmap and re-encodes, so whatever
              // the camera wrote — HEIC included — the bucket only ever sees JPEG.
              format: SaveFormat.JPEG,
              base64: true,
            });
            fichiers.push(saved.uri);

            // A derivative that came back outside the bound is not proof we may send;
            // the bucket would refuse it and the rider would be told to retake a photo
            // that can never be accepted. Refusing here says something true instead.
            if (saved.width > EVIDENCE_MAX_EDGE || saved.height > EVIDENCE_MAX_EDGE) return null;

            const encoded = saved.base64;
            if (typeof encoded !== 'string' || encoded === '') return null;
            const decoded = bytesFromBase64(encoded);
            // Only the picture leaves the phone: what the encoder wrote around
            // it (Exif and its GPS, XMP, IPTC, ICC, comments, bytes after the
            // end) is dropped here, before the budget, the upload and the hash
            // see it (`jpeg-metadata.ts`). A save it cannot read throws.
            return decoded === null ? null : stripJpegMetadata(decoded);
          },
          async (image, step) => {
            // From the image already rendered, never the camera's original again.
            const pas = ImageManipulator.manipulate(image);
            let smaller: typeof image;
            try {
              smaller = await pas.resize(step).renderAsync();
            } finally {
              pas.release();
            }
            // Only once the step has landed: a step that fails leaves `current`
            // as it was, and the ladder sends that image's last save.
            current = smaller;
            image.release();
            return smaller;
          },
        );
        // Checked on the very bytes this returns, whichever save the ladder kept.
        if (bytes !== null) assertExifFree(bytes);
        return bytes;
      } finally {
        current.release();
      }
    } finally {
      for (const uri of fichiers) effacer(uri);
    }
  },
};
