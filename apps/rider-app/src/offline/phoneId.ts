import { mintCommandId } from './commandId';
import type { OutboxStore } from './outbox';

/**
 * ═══ THE PHONE'S OWN ID — for an SOS raised while no rider is signed in ═══
 *
 * Founder ruling (2026-11-30): « It leaves the phone with no name. One open
 * alert per phone… » Séra counts « one per phone » by this id, so it is minted
 * ONCE (the OS random source, through the canon mint) and kept in the document
 * dir, where it survives a kill and a reboot. It names the phone, never the
 * person, and it is sent with nothing but an SOS.
 *
 * Saving is never the gate: an id the disk refused is still used for this run
 * of the app, because an alert must not wait on a save.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One answer per store for the life of the app: two quick SOS never mint
 *  two ids. */
const held = new WeakMap<object, Promise<string>>();

export function phoneIdOf(store: OutboxStore): Promise<string> {
  let id = held.get(store);
  if (id === undefined) {
    id = (async () => {
      const saved = (await store.read().catch(() => null))?.trim() ?? '';
      if (UUID.test(saved)) return saved;
      const minted: string = mintCommandId();
      await store.write(minted).catch(() => undefined);
      return minted;
    })();
    held.set(store, id);
  }
  return id;
}
