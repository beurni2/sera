/**
 * ═══ ADRESSE-30-JOURS-1 — a buyer's exact place and voice note leave a closed
 *     course's record 30 days after the course ends ═══
 *
 * Founder ruling (2026-12-03): « a buyer's phone, map pin, landmark and voice
 * note are erased everywhere 30 days after delivery or a closed refund.
 * Amounts and order history stay for the books. »
 *
 * A closed course's record (`course:v1:<orderId>`) keeps, in each task's
 * location, her pin, landmark, directions and masked relay, and in each brief
 * the reference to her voice note. Thirty days after the record's `closedAt`
 * those five leave the record: the keys are removed, never blanked. The zone,
 * every id, time, outcome, code, custody fact, proof photo ref and money fact
 * stay as they were.
 *
 * The copy of the supplier's shop place and phone a course carried since
 * 2026-12-24 (`ramassage`, in the brief) leaves with them: the course is over
 * and Boutik+ keeps the original.
 *
 * WHAT FINDS A RECORD WHEN IT IS DUE. Each record that holds any of the five
 * gets one finder key, `course-efface:v1:<due instant>:<orderId>`, written in
 * the same save as the record — every save of a record does this, and one
 * saved after its due instant is saved without the five instead (the
 * object's `persist`). The due instant is a fixed-width ISO string,
 * so the finders list in the order they fall due. Records stored before this
 * rule existed are found by a pass over every record, which writes the
 * finder (or, when already due, the erase) for each; its place is kept under
 * `course-efface-reprise:v1`, and when it ends, the instant it ended. The
 * pass runs again 30 days after it last ended, so a record an older version
 * wrote without a finder (a release rolled back, then forward) is reached
 * by its own thirtieth day; one it had already erased, leaving a shop's place
 * it did not know, is reached by the next pass.
 *
 * HOW MUCH ONE RUN DOES. Each write is held to the storage's own 128 keys
 * per write: a due erase puts the record and deletes its finder — two keys —
 * so 128 / 2 records a write, in one transaction; a pass over records writes
 * one key per record plus its place, so 128 − 1 records a write. A run that
 * erases fewer than 128 / 2 goes on with the pass in a second write of its
 * own, so the pass is never starved by records falling due. Whatever is left
 * is taken by the next run.
 */

/** The founder's 30 days. */
export const TRENTE_JOURS_MS = 30 * 24 * 60 * 60 * 1000;
export const PREFIXE_TROUVEUR = 'course-efface:v1:';
/** Where the pass over records stored before this rule has reached. */
export const CLE_REPRISE = 'course-efface-reprise:v1';
/** The instant the sweep set the alarm to, so the alarm's other work can tell it from its own. */
export const CLE_REVEIL = 'course-efface-reveil:v1';

const CHAMPS_LIEU = ['pin', 'landmark', 'directions', 'maskedRelay'] as const;
/** In a brief: her voice note, and the shop's place and phone (top of file). */
const CHAMPS_BRIEF = ['repereAudioRef', 'ramassage'] as const;

/** The part of a closed course's record that can hold her place and voice. */
export interface FicheAvecLieux {
  readonly closedAt: string;
  readonly tasks: readonly (readonly [string, { readonly task: { readonly location: object } }])[];
  readonly briefs: Readonly<Record<string, object>>;
}

type Reprise = { readonly apres: string } | { readonly fini: true; readonly le: number };

/** The finder of a record closed at `closedAt`. */
export function trouveur(closedAt: string, orderId: string): string {
  return `${PREFIXE_TROUVEUR}${new Date(Date.parse(closedAt) + TRENTE_JOURS_MS).toISOString()}:${orderId}`;
}

/** The instant a finder falls due. */
function echeance(cle: string): number {
  return Date.parse(cle.slice(PREFIXE_TROUVEUR.length, PREFIXE_TROUVEUR.length + 24));
}

/** Whether a record still holds any of the five, or the shop's place. */
export function porteSesDonnees(fiche: FicheAvecLieux): boolean {
  return (
    fiche.tasks.some(([, q]) => CHAMPS_LIEU.some((c) => Object.hasOwn(q.task.location, c))) ||
    Object.values(fiche.briefs).some((b) => CHAMPS_BRIEF.some((c) => Object.hasOwn(b, c)))
  );
}

function sans<T extends object>(objet: T, champs: readonly string[]): T {
  const copie = { ...objet } as Record<string, unknown>;
  for (const c of champs) delete copie[c];
  return copie as T;
}

/** The same record without them: every other field, in its place, as it was. */
export function sansSesDonnees<T extends FicheAvecLieux>(fiche: T): T {
  return {
    ...fiche,
    tasks: fiche.tasks.map(([id, q]) => [id, { ...q, task: { ...q.task, location: sans(q.task.location, CHAMPS_LIEU) } }]),
    briefs: Object.fromEntries(Object.entries(fiche.briefs).map(([id, b]) => [id, sans(b, CHAMPS_BRIEF)])),
  };
}

/**
 * One run's writes. Records whose finder is due are erased first, at most
 * 128 / 2 of them, each record and its finder in ONE transaction; when fewer
 * than that were due, the pass over records takes its next 128 − 1 in a write
 * of its own. What is left is for the next run (`prochainPassage`).
 */
export async function balayerAdresses(storage: DurableObjectStorage, prefixeFiche: string, nowMs: number): Promise<void> {
  const dus = await storage.list<string>({ prefix: PREFIXE_TROUVEUR, end: `${PREFIXE_TROUVEUR}${new Date(nowMs + 1).toISOString()}`, limit: 128 / 2 });
  if (dus.size > 0) {
    const fiches = await storage.get<FicheAvecLieux>([...dus.values()].map((orderId) => `${prefixeFiche}${orderId}`));
    const effacees: Record<string, FicheAvecLieux> = {};
    for (const [cle, fiche] of fiches) if (porteSesDonnees(fiche)) effacees[cle] = sansSesDonnees(fiche);
    await storage.transaction(async (txn) => {
      if (Object.keys(effacees).length > 0) await txn.put(effacees);
      await txn.delete([...dus.keys()]);
    });
    // A full batch leaves more due for the next run.
    if (dus.size === 128 / 2) return;
  }
  const reprise = await storage.get<Reprise>(CLE_REPRISE);
  if (reprise !== undefined && 'fini' in reprise && nowMs < reprise.le + TRENTE_JOURS_MS) return;
  const lot = await storage.list<FicheAvecLieux>({ prefix: prefixeFiche, ...(reprise !== undefined && 'apres' in reprise ? { startAfter: reprise.apres } : {}), limit: 128 - 1 });
  const ecrire: Record<string, unknown> = {};
  let dernier: string | undefined;
  for (const [cle, fiche] of lot) {
    dernier = cle;
    if (!porteSesDonnees(fiche)) continue;
    const t = trouveur(fiche.closedAt, cle.slice(prefixeFiche.length));
    if (echeance(t) <= nowMs) ecrire[cle] = sansSesDonnees(fiche);
    else ecrire[t] = cle.slice(prefixeFiche.length);
  }
  ecrire[CLE_REPRISE] = lot.size < 128 - 1 || dernier === undefined ? { fini: true, le: nowMs } : { apres: dernier };
  await storage.put(ecrire);
}

/**
 * When the sweep next has work: now while the pass over records has records
 * left, else the sooner of the first finder's due instant and the next pass
 * (30 days after the last one ended), else never.
 */
export async function prochainPassage(storage: DurableObjectStorage, prefixeFiche: string, nowMs: number): Promise<number | null> {
  const reprise = await storage.get<Reprise>(CLE_REPRISE);
  if (reprise === undefined || !('fini' in reprise)) {
    const suite = await storage.list({ prefix: prefixeFiche, ...(reprise === undefined ? {} : { startAfter: reprise.apres }), limit: 1 });
    if (suite.size > 0) return nowMs;
  }
  const quand: number[] = reprise !== undefined && 'fini' in reprise ? [reprise.le + TRENTE_JOURS_MS] : [];
  for (const cle of (await storage.list({ prefix: PREFIXE_TROUVEUR, limit: 1 })).keys()) quand.push(echeance(cle));
  return quand.length === 0 ? null : Math.min(...quand);
}
