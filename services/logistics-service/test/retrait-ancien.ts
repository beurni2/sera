import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deserialize, serialize } from 'node:v8';
import { expect } from 'vitest';

type Json = Record<string, unknown>;

/** Where a test's dispatch object keeps its state, so the test can restart it on the same book. */
export interface DossierLogistique {
  logisticsDir?: string;
}

/** One stored value of the dispatch object, straight off its SQLite file. */
export function lu<V>(dir: string, key: string): V | undefined {
  const walk = (d: string): V | undefined => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) {
        const v = walk(p);
        if (v !== undefined) return v;
      } else if (e.name.endsWith('.sqlite') && e.name !== 'metadata.sqlite') {
        const db = new DatabaseSync(p, { readOnly: true });
        try {
          for (const row of db.prepare('SELECT key, value FROM _cf_KV').all() as { key: string; value: Uint8Array }[]) {
            if (row.key === key) return deserialize(Buffer.from(row.value)) as V;
          }
        } finally {
          db.close();
        }
      }
    }
    return undefined;
  };
  return walk(dir);
}

/** Rewrites one stored value while no logistics runtime is up; answers how many rows it rewrote. */
export function ecrireStocke(dir: string, key: string, value: unknown): number {
  let n = 0;
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.sqlite') && e.name !== 'metadata.sqlite') {
        const db = new DatabaseSync(p);
        try {
          for (const row of db.prepare('SELECT key FROM _cf_KV').all() as { key: string }[]) {
            if (row.key !== key) continue;
            db.prepare('UPDATE _cf_KV SET value = ? WHERE key = ?').run(serialize(value), row.key);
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

/**
 * The stored book as a « Retirer » made before custody's word kept a carried
 * parcel's course left it (that door then answered `retire`): the order swept
 * from the book, the queue, the lease and its witness; its brief, stall codes,
 * package row and facts gone; its pickup row given a fresh code under the
 * ending's own id, to leave once custody holds it; and the custodian read
 * after the sweep. Written while NO logistics runtime is up — the caller stops
 * it first and restarts the same object on `dir` after, as
 * reprendre.e2e.test.ts edits a kept fact. Custody is not touched.
 */
export function commeUnRetraitAncien(dir: string, orderId: string, custodianNow: string, packageId: string | null): void {
  type Lease = { taskId: string; riderId: string; version: number; status: string };
  type Record_ = { assignmentId: string; orderId: string; taskId: string; status: string; lease: Lease };
  const book = lu<{ assignments: [string, Record_][] } & Json>(dir, 'snap:book:v1')!;
  const queue = lu<{ tasks: [string, { orderId: string }][] } & Json>(dir, 'snap:queue:v1')!;
  const lease = lu<{ leases: Lease[] } & Json>(dir, 'snap:lease:v1')!;
  const witness = lu<string[]>(dir, 'snap:witness:v1')!;
  const proj = lu<{ funding: Json; readiness: Json; colis: Json; retires: Json; retiresEntiers?: Json }>(dir, 'snap:projections:v1')!;
  const briefs = lu<Json>(dir, 'snap:briefs:v1')!;
  const ramassage = lu<Json>(dir, 'snap:ramassage:v1')!;
  const codes = lu<Json>(dir, 'snap:code-verification:v1')!;
  const outbox = lu<Record<string, Json>>(dir, 'snap:custody-outbox:v1')!;
  const colis = lu<Json>(dir, 'snap:colis-courses:v1')!;
  const faits = lu<Json>(dir, 'snap:custody-facts:v1')!;

  const parties = book.assignments.filter(([, r]) => r.orderId === orderId).map(([, r]) => r);
  const taches = new Set([
    ...queue.tasks.filter(([, q]) => q.orderId === orderId).map(([id]) => id),
    ...parties.flatMap((r) => [r.taskId, r.lease.taskId]),
  ]);
  const liberes: Lease[] = [];
  const leases = lease.leases.map((l) => {
    if (l.status !== 'active' || !taches.has(l.taskId)) return l;
    const released = { ...l, status: 'released', releaseCause: 'retire' };
    liberes.push(released);
    return released;
  });
  const cle = (l: Lease): string => `${l.taskId}|${l.riderId}|${l.version}`;
  const revoquees = new Set([...parties.map((r) => cle(r.lease)), ...liberes.map(cle)]);
  for (const id of taches) delete briefs[id];
  for (const r of parties) {
    delete ramassage[r.assignmentId];
    delete codes[r.assignmentId];
    delete colis[r.assignmentId];
  }
  const ligne = outbox[orderId];
  if (ligne !== undefined && parties.some((r) => r.assignmentId === ligne['assignmentId'] && ['active_unacknowledged', 'ack_pending_offline', 'acknowledged'].includes(r.status))) {
    if (ligne['phase'] !== 'open') {
      const alphabet = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
      const frais = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => alphabet[b % alphabet.length]).join('');
      outbox[orderId] = { ...ligne, phase: 'arm', attempts: 0, code: `${frais.slice(0, 3)}-${frais.slice(3)}`, armId: `arm-pickup-fin-${ligne['assignmentId'] as string}`, retire: true };
    } else {
      delete outbox[orderId];
    }
  } else if (ligne !== undefined) {
    delete outbox[orderId];
  }
  delete proj.funding[orderId];
  delete proj.readiness[orderId];
  delete proj.colis[orderId];
  delete proj.retires[orderId];
  (proj.retiresEntiers ??= {})[orderId] = true;
  faits[orderId] = { custodian: custodianNow, packageId, asOf: new Date().toISOString() };

  const ecrits = [
    ecrireStocke(dir, 'snap:book:v1', { ...book, assignments: book.assignments.filter(([, r]) => r.orderId !== orderId) }),
    ecrireStocke(dir, 'snap:queue:v1', { ...queue, tasks: queue.tasks.filter(([, q]) => q.orderId !== orderId) }),
    ecrireStocke(dir, 'snap:lease:v1', { ...lease, leases }),
    ecrireStocke(dir, 'snap:witness:v1', witness.filter((k) => !revoquees.has(k))),
    ecrireStocke(dir, 'snap:projections:v1', proj),
    ecrireStocke(dir, 'snap:briefs:v1', briefs),
    ecrireStocke(dir, 'snap:ramassage:v1', ramassage),
    ecrireStocke(dir, 'snap:code-verification:v1', codes),
    ecrireStocke(dir, 'snap:custody-outbox:v1', outbox),
    ecrireStocke(dir, 'snap:colis-courses:v1', colis),
    ecrireStocke(dir, 'snap:custody-facts:v1', faits),
  ];
  expect(ecrits, 'every stored value was there to rewrite').toEqual(ecrits.map(() => 1));
  expect(parties.length, 'the book carried the course').toBe(1);
}
