import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  FLOTTE_VIDE,
  addEntry,
  bornesFenetre,
  cleCourse,
  cleCourseVue,
  cleEntree,
  cleQuart,
  cleRejeu,
  closeShift,
  declareMoto,
  ecrituresDuDeplacement,
  estAncienne,
  logCourse,
  openShift,
  scinderAncienne,
  type FlotteSnapshot,
} from '../src/flotte.js';

/**
 * The fleet book's history is stored one row per item, under keys that sort
 * the way its readers read it: entries and shifts in the order they were
 * written, courses by the instant they closed. These cases pin the key order,
 * the 14-day window's two ends, and the pure split of a book stored before the
 * history left the dispatch object's one fleet value.
 */

const sha = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');
const T = '2026-11-20T09:00:00.000Z';
const ms = Date.parse(T);
const iso = (n: number): string => new Date(n).toISOString();

describe('the keys sort as their readers read', () => {
  it('entries and shifts sort by the order they were written, past ten, a thousand and a million', () => {
    const rangs = [0, 1, 9, 10, 99, 100, 1_000, 999_999, 1_000_000, 123_456_789];
    expect(rangs.map(cleEntree).slice().sort()).toEqual(rangs.map(cleEntree));
    expect(rangs.map(cleQuart).slice().sort()).toEqual(rangs.map(cleQuart));
    expect(cleEntree(7)).toBe('flotte-entree:v1:0000000007');
    expect(cleQuart(7)).toBe('flotte-quart:v1:0000000007');
  });

  it('a course sorts by the instant it closed, whatever way the instant was written; ties keep the order written', () => {
    const ecrits = [
      [iso(ms - 3_600_000), 4],
      ['2026-11-20T09:15:00+01:00', 0],
      ['2026-11-20T08:30:00Z', 2],
      [T, 1],
      [T, 3],
      [iso(ms + 1), 5],
    ] as const;
    const cles = ecrits.map(([at, rang]) => cleCourse(at, rang));
    expect(cles.slice().sort()).toEqual(cles);
    expect(cleCourse('2026-11-20T08:30:00Z', 2)).toBe('flotte-course:v1:2026-11-20T08:30:00.000Z:0000000002');
  });

  it('the window holds a course closed exactly at its start and exactly now, and nothing a millisecond outside', () => {
    const { start, end } = bornesFenetre(T, 14);
    const debut = ms - 14 * 86_400_000;
    const dedans = (at: string, rang = 0): boolean => {
      const k = cleCourse(at, rang);
      return k >= start && k < end;
    };
    expect(dedans(iso(debut))).toBe(true);
    expect(dedans(T, 9_999_999_999)).toBe(true);
    expect(dedans(iso(debut - 1))).toBe(false);
    expect(dedans(iso(ms + 1))).toBe(false);
    // Instants past year 9999 or before year 0 are outside every window, as `utilisation` already counts them.
    expect(dedans('+010000-01-01T00:00:00.000Z')).toBe(false);
    expect(dedans('-000001-01-01T00:00:00.000Z')).toBe(false);
  });

  it('a replay and a counted course are found by one key built from the hash of their id', () => {
    expect(cleRejeu(sha('cmd-1'))).toBe(`flotte-rejeu:v1:${sha('cmd-1')}`);
    expect(cleCourseVue('livree', sha('ord-1'))).toBe(`flotte-course-vue:v1:livree:${sha('ord-1')}`);
    expect(cleCourseVue('retournee', sha('ord-1'))).not.toBe(cleCourseVue('livree', sha('ord-1')));
  });
});

/** A book in the shape stored before this change, written by the fleet law itself. */
function ancienne(): FlotteSnapshot {
  let n = 0;
  const mint = (p: string) => () => `${p}-${(n += 1)}`;
  let f: FlotteSnapshot = FLOTTE_VIDE;
  for (const [cmd, label] of [['m-a', 'Moto A'], ['m-b', 'Moto B']] as const) {
    const r = declareMoto(f, { commandId: cmd, label, fleetTranche: 1 }, T, mint('moto'));
    if (!r.ok) throw new Error(cmd);
    f = r.snap;
  }
  const [a, b] = Object.keys(f.motos) as [string, string];
  for (let i = 0; i < 5; i += 1) {
    const r = addEntry(f, { commandId: `e-${i}`, vehicleId: i % 2 === 0 ? a : b, kind: 'energie', kwh: 2, costFcfa: 300 }, iso(ms + i), mint('entree'));
    if (!r.ok) throw new Error(`e-${i}`);
    f = r.snap;
  }
  f = openShift(f, 'r-1', iso(ms), mint('shift'));
  f = closeShift(f, 'r-1', iso(ms + 10));
  f = openShift(f, 'r-2', iso(ms + 20), mint('shift'));
  f = openShift(f, 'r-1', iso(ms + 30), mint('shift'));
  f = logCourse(f, { orderId: 'o-1', riderId: 'r-1', kind: 'livree', at: iso(ms + 40) });
  f = logCourse(f, { orderId: 'o-1', riderId: 'r-1', kind: 'retournee', at: '2026-11-20T09:00:00Z' });
  f = logCourse(f, { orderId: 'o-2', riderId: 'r-2', kind: 'livree', at: iso(ms - 5) });
  return f;
}

describe('a book stored before this change splits into its hot value and one row per item', () => {
  it('is told apart from the new shape', () => {
    expect(estAncienne(ancienne())).toBe(true);
    expect(estAncienne(FLOTTE_VIDE)).toBe(true);
    expect(estAncienne(scinderAncienne(ancienne(), sha).chaude)).toBe(false);
    expect(estAncienne(undefined)).toBe(false);
  });

  it('rows in the order they are written: entries, shifts, each course then its guard, replays; the hot value keeps no history', () => {
    const f = ancienne();
    const { chaude, lignes } = scinderAncienne(f, sha);
    const attendues: [string, unknown][] = [
      ...f.entries.map((e, i): [string, unknown] => [cleEntree(i), e]),
      ...f.shifts.map((s, i): [string, unknown] => [cleQuart(i), s]),
      ...f.courses.flatMap((c, i): [string, unknown][] => [
        [cleCourse(c.at, i), c],
        [cleCourseVue(c.kind, sha(c.orderId)), cleCourse(c.at, i)],
      ]),
      ...Object.entries(f.replays).map(([commandId, id]): [string, unknown] => {
        const rang = f.entries.findIndex((e) => e.entryId === id);
        return [cleRejeu(sha(commandId)), rang < 0 ? { commandId, id } : { commandId, id, entree: cleEntree(rang) }];
      }),
    ];
    expect(lignes).toEqual(attendues);
    expect(new Set(lignes.map(([k]) => k)).size, 'one key per row').toBe(lignes.length);
    expect(chaude).toEqual({
      motos: f.motos,
      hypotheses: f.hypotheses,
      // The first open shift per rider: the one `logCourse` and `closeShift` read.
      ouverts: { 'r-2': 1, 'r-1': 2 },
      compteurs: { entrees: 5, quarts: 3, courses: 3 },
    });
    expect(Object.keys(chaude).sort()).toEqual(['compteurs', 'hypotheses', 'motos', 'ouverts']);
  });

  it('splits the same way every time it runs, so a move that stopped half-way writes the same rows again', () => {
    const f = ancienne();
    expect(scinderAncienne(f, sha)).toEqual(scinderAncienne(structuredClone(f), sha));
  });
});

describe('the move writes the rows first and the hot value alone, last', () => {
  it('every row once and in order, at most 128 keys a write, then one write holding only the hot value', () => {
    let f = ancienne();
    const moto = Object.keys(f.motos)[0]!;
    // Enough lines for the rows to need several writes.
    for (let i = 0; i < 300; i += 1) {
      const r = addEntry(f, { commandId: `g-${i}`, vehicleId: moto, kind: 'energie', kwh: 1, costFcfa: 150 }, iso(ms + 100 + i), () => `entree-g-${i}`);
      if (!r.ok) throw new Error(`g-${i}`);
      f = r.snap;
    }
    const { chaude, lignes } = scinderAncienne(f, sha);
    expect(lignes.length).toBeGreaterThan(2 * 128);
    const ecritures = ecrituresDuDeplacement('snap:flotte:v1', chaude, lignes);
    expect(ecritures.at(-1), 'the hot value, alone, last').toEqual({ 'snap:flotte:v1': chaude });
    const rangees = ecritures.slice(0, -1);
    expect(rangees.filter((e) => 'snap:flotte:v1' in e), 'no earlier write holds it').toEqual([]);
    expect(ecritures.filter((e) => Object.keys(e).length > 128)).toEqual([]);
    expect(rangees.flatMap((e) => Object.entries(e)), 'the rows, every one once, in order').toEqual(lignes);
  });
});
