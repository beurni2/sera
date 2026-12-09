import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { serialize } from 'node:v8';
import { afterEach, describe, expect, it } from 'vitest';
import { T, banc, courseAcceptee, coursier, intake, ops, prisEnCharge, type Banc, type Json } from './banc-deux';

/**
 * ═══ THE FOUNDER READS EVERY ALERT EVER RAISED, A PAGE AT A TIME ═══
 *
 * `GET /ops/alertes` answers the alerts still open. Once he closes one it is
 * gone from his console, though the object keeps it. `?tout=1` answers every
 * alert it keeps — the ones custody raised (`alerte:v1:`, open or closed) and
 * the ready parcels he closed (`alerte-ack:v1:`) — in the order they are
 * stored, at most 200 a page (the size the fleet desk reads by), with `suite`
 * naming where the next page starts, `null` on the last; `&apres=<suite>`
 * reads the next. Only a cursor with neither alert prefix, or longer than
 * the door reads, is refused 400; a well-formed one reads from after it,
 * whether or not it names an alert still kept.
 * A closed alert carries who closed it and when.
 *
 * One alert is raised and closed through the real doors; the rest of the
 * history is written into the stopped object's storage (the flotte-bornee
 * precedent), so the pages are asked of what is really stored.
 */

let b: Banc | undefined;
afterEach(async () => {
  await b?.fermer();
  b = undefined;
});

const PAGE = 200;
const plusTard = new Date(Date.parse(T) + 60_000).toISOString();

/** Writes rows into the STOPPED dispatch object's storage. */
function ecrireLignes(dir: string, lignes: readonly (readonly [string, unknown])[]): number {
  let n = 0;
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.sqlite') && e.name !== 'metadata.sqlite') {
        const db = new DatabaseSync(p);
        try {
          const cles = new Set((db.prepare('SELECT key FROM _cf_KV').all() as { key: string }[]).map((r) => r.key));
          if (!cles.has('snap:projections:v1')) continue;
          for (const [key, value] of lignes) {
            db.prepare('INSERT OR REPLACE INTO _cf_KV (key, value) VALUES (?, ?)').run(key, serialize(value));
            n += 1;
          }
        } finally {
          db.close();
        }
      }
    }
  };
  walk(dir);
  return n;
}

const tout = async (b: Banc, apres?: string) =>
  ops(b, `/ops/alertes?tout=1${apres === undefined ? '' : `&apres=${encodeURIComponent(apres)}`}`);

describe("the founder's full alert history, paged — the real Worker", () => {
  it('every kept alert, open and closed, in pages of 200 with « suite »; the open list unchanged', async () => {
    b = banc();
    const O = 'ord-ah';
    const R = 'rider-ah';
    const code = await coursier(b, R, 'ah');
    await courseAcceptee(b, [O], R, code, 'ah');
    await prisEnCharge(b, [O], code);
    // Shop+ cancels after the seal: the founder is told, then closes it.
    expect((await intake(b, '/intake/funding', { orderId: O, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: plusTard })).status).toBe(200);
    const reelle = `order_cancelled_after_seal:${O}`;
    expect(((await ops(b, '/ops/alertes')).json['alertes'] as Json[]).map((a) => a['id'])).toContain(reelle);
    const fermee = await ops(b, '/ops/alertes/ack', { id: reelle, by: 'fondateur' });
    expect(fermee.status).toBe(200);

    // The rest of a long history: custody's alerts, half of them closed, and ready parcels he closed.
    const custody = Array.from({ length: 240 }, (_, i) => {
      const n = String(i).padStart(3, '0');
      const id = `drop_code_locked:ord-ah-${n}:${T}`;
      const ligne: Json = { id, scenario: 'drop_code_locked', orderId: `ord-ah-${n}`, since: T, recuAt: T };
      if (i % 2 === 0) Object.assign(ligne, { acknowledgedAt: plusTard, acknowledgedBy: 'fondateur' });
      return [`alerte:v1:${id}`, ligne] as const;
    });
    const prets = Array.from({ length: 30 }, (_, i) => {
      const n = String(i).padStart(3, '0');
      const id = `ready_package_no_task:ord-ah-pret-${n}:${T}`;
      return [`alerte-ack:v1:${id}`, { id, scenario: 'ready_package_no_task', orderId: `ord-ah-pret-${n}`, since: T, acknowledgedAt: plusTard, acknowledgedBy: 'fondateur' }] as const;
    });
    await b.redemarrer((dir) => expect(ecrireLignes(dir, [...custody, ...prets])).toBe(custody.length + prets.length));

    const ouvertes = ((await ops(b, '/ops/alertes')).json['alertes'] as Json[]).map((a) => a['id']);
    expect(ouvertes, 'the open list: custody\'s open ones only').toHaveLength(120);
    expect(ouvertes).not.toContain(reelle);

    const p1 = await tout(b);
    expect(p1.status).toBe(200);
    expect(Object.keys(p1.json).sort()).toEqual(['alertes', 'ok', 'suite']);
    const a1 = p1.json['alertes'] as Json[];
    expect(a1).toHaveLength(PAGE);
    expect(typeof p1.json['suite']).toBe('string');
    const p2 = await tout(b, p1.json['suite'] as string);
    const a2 = p2.json['alertes'] as Json[];
    expect(p2.json['suite'], 'the last page').toBeNull();

    const toutes = [...a1, ...a2];
    const attendues = [...custody.map(([, v]) => v), ...prets.map(([, v]) => v), { id: reelle }] as Json[];
    expect(toutes, 'every kept alert, each once').toHaveLength(attendues.length);
    expect(new Set(toutes.map((a) => a['id'])).size).toBe(attendues.length);
    expect(toutes.map((a) => a['id']).sort()).toEqual(attendues.map((a) => a['id']).sort());
    for (const a of toutes) expect(a, 'the stored instant is not shown').not.toHaveProperty('recuAt');
    const lue = toutes.find((a) => a['id'] === reelle)!;
    expect(lue).toMatchObject({ scenario: 'order_cancelled_after_seal', orderId: O, acknowledgedBy: 'fondateur' });
    expect(typeof lue['acknowledgedAt']).toBe('string');
    const ouverte = toutes.find((a) => a['id'] === custody[1]![1]['id'])!;
    expect(ouverte, 'an open one carries no closing').not.toHaveProperty('acknowledgedAt');
    expect(toutes.find((a) => a['id'] === prets[0]![1]['id'])).toMatchObject({ scenario: 'ready_package_no_task', acknowledgedBy: 'fondateur' });

    // A page cursor with neither alert prefix is refused by name, never read from the start.
    expect(await tout(b, 'sos:v1:quelque-chose')).toEqual({ status: 400, json: { ok: false, reason: 'malformed', field: 'apres' } });
  }, 240_000);
});
