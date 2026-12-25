/**
 * ═══ PURGE-ESSAI · THE COURSES ON THE REAL BOARD — pure decisions ═══
 *
 * FOUNDER RULING (2026-08-10): « products … that i used for the testing,
 * remove all of them … cause i want to use new products again », and for Séra:
 * « BOARD YES, CUSTODY NO ». So this desk shows the courses Séra actually has
 * on its dispatch board and lets him retire them one by one. The custody
 * ledger is append-only proof and appears on no console — nothing here can
 * reach it.
 *
 * It also answers the journalled debt « the Séra dispatch board does not clear
 * on course completion »: until now a finished or abandoned course sat on the
 * board for ever, with no surface anywhere that could remove it.
 *
 * RETIRING IS DESTRUCTIVE, SO IT IS NEVER A ONE-TAP ACT. Every path through
 * this model goes ASK → CONFIRM → IN FLIGHT → RESULT, and a failure is named
 * per course (« cette course n'a pas pu être retirée ») rather than silently
 * skipped. « Tout retirer » is a CLIENT-SIDE LOOP over the rows on screen —
 * there is no server route that empties a board, deliberately.
 *
 * Pure: no DOM, no fetch, no timer. Every string is a CATALOG KEY, never a
 * word (Contract §10.5).
 */

export interface CourseRow {
  readonly orderId: string;
  /** `attente` — a task is queued and nobody carries it yet.
   *  `confiee` — a rider holds a live assignment for this order. */
  readonly etat: 'attente' | 'confiee';
  /** Who carries it, for `confiee`. The rider's display name when the board
   *  gives one, else their id — never a blank where a person should be. */
  readonly riderName?: string | undefined;
  /** COLIS-2 — every article of the package this order travels in, in the
   *  package's own order, when it travels with others. */
  readonly colis?: readonly string[] | undefined;
  /** REPRENDRE-1 — the live course the founder may take back, by its
   *  assignment. Present only while its rider's manifest on the board still
   *  has the stop at the stall: the board derives that stop only when
   *  custody, as last heard, places none of the course's articles with him. */
  readonly reprise?: { readonly assignmentId: string } | undefined;
  /** How the last offer of this waiting course ended. Absent when it was
   *  never offered, or when the board does not say it whole. */
  readonly derniereOffre?: { readonly riderName: string; readonly issue: IssueOffre; readonly at: string } | undefined;
}

/** He answered « Je ne peux pas », or the offer ran out before he had the
 *  course: no answer, or an « Accepter » Séra could not take. */
export type IssueOffre = 'refusee' | 'expiree';

/**
 * The board's own JSON, read defensively: this crosses the network into the
 * founder's only real view of Séra, and one malformed row must not blank the
 * desk or, worse, hide a course he thinks he retired.
 *
 * ONE ROW PER ORDER, because the retire door is per ORDER: a course that is
 * both queued and assigned (a re-composed order mid-swap) is still one thing
 * to remove, and showing it twice would ask him to confirm the same removal
 * twice.
 *
 * COLIS-2 — a package is one row PER ARTICLE (the founder: « « Retirer » on
 * your console removes the whole package »). The board names a queued
 * package's travelling articles on its row, and a live one's in
 * `colisEnCourse`; each article's row carries the whole list, so the screen
 * can say which articles go together and what a removal will take.
 */
export function boardCourses(body: unknown): readonly CourseRow[] {
  const board = pick(pick(body, 'board'), null);
  const riders = new Map<string, string>();
  for (const entry of array(pick(board, 'riders'))) {
    const riderId = str(pick(entry, 'riderId'));
    if (riderId === '') continue;
    const name = str(pick(entry, 'displayName'));
    riders.set(riderId, name === '' ? riderId : name);
  }

  const rows = new Map<string, CourseRow>();
  for (const entry of array(pick(board, 'queued'))) {
    const orderId = str(pick(entry, 'orderId'));
    if (orderId === '') continue;
    const colis = articles(pick(pick(entry, 'colis'), 'orderIds'), orderId);
    const derniereOffre = offreDe(pick(entry, 'derniereOffre'), riders);
    for (const id of colis ?? [orderId]) {
      if (!rows.has(id)) {
        rows.set(id, { orderId: id, etat: 'attente', ...(colis === undefined ? {} : { colis }), ...(derniereOffre === undefined ? {} : { derniereOffre }) });
      }
    }
  }
  const enCourse = pick(board, 'colisEnCourse');
  const manifestes = pick(board, 'manifestes');
  // No manifest for the rider, no offer: a course is never offered back on a guess.
  const reprenable = (riderId: string, assignmentId: string): boolean =>
    riderId !== '' &&
    assignmentId !== '' &&
    array(pick(pick(manifestes, riderId), 'stops')).some(
      (stop) => str(pick(stop, 'kind')) === 'ramassage' && str(pick(stop, 'assignmentId')) === assignmentId,
    );
  // Assignments win the state: « confiée à Boss » is what he needs to read
  // before retiring, and it is the stronger fact about the same order.
  for (const entry of array(pick(board, 'assignments'))) {
    const orderId = str(pick(entry, 'orderId'));
    if (orderId === '') continue;
    const riderId = str(pick(entry, 'riderId'));
    const assignmentId = str(pick(entry, 'assignmentId'));
    const colis = articles(pick(pick(enCourse, assignmentId), 'orderIds'), orderId);
    for (const id of colis ?? [orderId]) {
      rows.set(id, {
        orderId: id,
        etat: 'confiee',
        ...(riderId === '' ? {} : { riderName: riders.get(riderId) ?? riderId }),
        ...(colis === undefined ? {} : { colis }),
        ...(reprenable(riderId, assignmentId) ? { reprise: { assignmentId } } : {}),
      });
    }
  }
  return [...rows.values()].sort((a, b) => (a.orderId < b.orderId ? -1 : 1));
}

/** The board's word on the last offer, whole or not at all: who, how, when. */
function offreDe(value: unknown, riders: ReadonlyMap<string, string>): CourseRow['derniereOffre'] {
  const riderId = str(pick(value, 'riderId'));
  const issue = pick(value, 'issue');
  const at = str(pick(value, 'at'));
  if (riderId === '' || (issue !== 'refusee' && issue !== 'expiree') || !Number.isFinite(Date.parse(at))) return undefined;
  return { riderName: riders.get(riderId) ?? riderId, issue, at };
}

function pick(value: unknown, key: string | null): unknown {
  if (value === null || typeof value !== 'object') return undefined;
  return key === null ? value : (value as Record<string, unknown>)[key];
}

function array(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** A package's articles as the board lists them — only a real package: two
 *  or more distinct ids, the row's own among them. Anything else is read as
 *  no package, so the row stays a plain course. */
function articles(value: unknown, orderId: string): readonly string[] | undefined {
  const ids = array(value).map(str);
  if (ids.length < 2 || ids.includes('') || new Set(ids).size !== ids.length || !ids.includes(orderId)) return undefined;
  return ids;
}

export type CoursesRead =
  | { readonly kind: 'loading' }
  /** The ops key was refused — the caller escalates the WHOLE desk to the one
   *  key door, exactly as the rider-code desk does. */
  | { readonly kind: 'bad_key' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'ok'; readonly courses: readonly CourseRow[] };

export type CoursesView =
  | { readonly kind: 'loading'; readonly message: string }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'empty'; readonly message: string }
  | { readonly kind: 'liste'; readonly courses: readonly CourseRow[] };

export function coursesView(read: CoursesRead): CoursesView | null {
  if (read.kind === 'bad_key') return null;
  if (read.kind === 'loading') return { kind: 'loading', message: 'courses.chargement' };
  if (read.kind === 'failed') return { kind: 'failed', message: 'courses.echec' };
  // An empty board is a GOOD state here, and it says so — never an apologetic
  // blank where « rien à retirer » is the honest, encouraging truth.
  if (read.courses.length === 0) return { kind: 'empty', message: 'courses.vide' };
  return { kind: 'liste', courses: read.courses };
}

/** The catalog key for a row's state line. */
export function etatKey(row: CourseRow): string {
  return row.etat === 'confiee' ? 'courses.etat_confiee' : 'courses.etat_attente';
}

/** COLIS-2 — one call to the retire door. */
export interface Appel {
  readonly orderId: string;
  /** True only for a package a rider already carries: the door takes the
   *  whole bag, and says no to one article of it (`colis_en_course`). */
  readonly colisEntier: boolean;
  /** Every row this call removes — named on screen if it fails. */
  readonly articles: readonly string[];
}

/** What a waiting course's last rider did, after his name. */
export function offreKey(issue: IssueOffre): string {
  return issue === 'refusee' ? 'courses.offre_refusee' : 'courses.offre_expiree';
}

/** What is being asked for — one article, a package a rider carries (whole),
 *  or every row currently on screen. `orderIds` is what the confirmation
 *  NAMES; `appels` is what the door is called for, one after the other. */
export interface RetraitDemande {
  readonly kind: 'une' | 'colis' | 'toutes';
  readonly orderIds: readonly string[];
  readonly appels: readonly Appel[];
  /** One article of a package no rider carries yet: the others stay. */
  readonly articleSeul: boolean;
  /** …and it is the article its package's course is filed under: the course
   *  goes with it, and the others leave the board to wait for a new one. */
  readonly autresEnAttente: boolean;
}

function colisEnMains(row: CourseRow): row is CourseRow & { colis: readonly string[] } {
  return row.colis !== undefined && row.etat === 'confiee';
}

/** The row's own lever. A package in a rider's hands leaves whole — every
 *  article named; anything else leaves alone. */
export function demandeLigne(row: CourseRow): RetraitDemande {
  if (colisEnMains(row)) {
    return { kind: 'colis', orderIds: row.colis, appels: [{ orderId: row.orderId, colisEntier: true, articles: row.colis }], articleSeul: false, autresEnAttente: false };
  }
  return {
    kind: 'une',
    orderIds: [row.orderId],
    appels: [{ orderId: row.orderId, colisEntier: false, articles: [row.orderId] }],
    articleSeul: row.colis !== undefined,
    // The board lists a waiting package under the article its course is filed under, first.
    autresEnAttente: row.colis !== undefined && row.colis[0] === row.orderId,
  };
}

/** « Tout retirer »: every row on screen, one call each — except a package in
 *  a rider's hands, which is ONE whole-bag call for all its rows. */
export function demandeToutes(rows: readonly CourseRow[]): RetraitDemande {
  const appels: Appel[] = [];
  const couverts = new Set<string>();
  for (const row of rows) {
    if (couverts.has(row.orderId)) continue;
    if (colisEnMains(row)) {
      for (const id of row.colis) couverts.add(id);
      appels.push({ orderId: row.orderId, colisEntier: true, articles: row.colis });
    } else {
      couverts.add(row.orderId);
      appels.push({ orderId: row.orderId, colisEntier: false, articles: [row.orderId] });
    }
  }
  return { kind: 'toutes', orderIds: rows.map((row) => row.orderId), appels, articleSeul: false, autresEnAttente: false };
}

export interface RetraitUi {
  /** The confirmation currently on screen. Null = nothing is being asked. */
  readonly demande: RetraitDemande | null;
  /** The sweep in flight — `faits` of `total` done. Null = nothing in flight. */
  readonly encours: { readonly total: number; readonly faits: number } | null;
  /** Orders whose retire did NOT happen, named. Never a silent skip. */
  readonly echecs: readonly string[];
  /** REPRENDRE-1 — why each of them stayed, as the door said it ('' when it did not answer). */
  readonly raisons: Readonly<Record<string, string>>;
  /** Rows the door actually removed in this run (`retire`; an `inconnu` was already gone). */
  readonly retirees: number;
  /** The run is « Tout retirer ». */
  readonly tout: boolean;
  /** « Tout retirer » over: how many left, and which are still on the board. */
  readonly bilan: { readonly retirees: number; readonly restent: readonly string[] } | null;
}

export const RETRAIT_IDLE: RetraitUi = { demande: null, encours: null, echecs: [], raisons: {}, retirees: 0, tout: false, bilan: null };

/** The door's refusal for a paid order whose road has not ended. */
export const REFUS_PAYEE = 'commande_payee_en_cours';

/** Ask. Refused while anything is in flight — a second sweep over rows the
 *  first is still removing would double-count its own progress. */
export function demander(ui: RetraitUi, demande: RetraitDemande): RetraitUi {
  if (ui.encours !== null) return ui;
  if (demande.appels.length === 0) return ui;
  return { ...RETRAIT_IDLE, demande };
}

export function annuler(ui: RetraitUi): RetraitUi {
  return { ...ui, demande: null };
}

/** Confirm. Returns the door calls to make, and the in-flight state — or
 *  null when there is nothing being asked (a stray tap changes nothing). */
export function commencer(ui: RetraitUi): { ui: RetraitUi; appels: readonly Appel[] } | null {
  if (ui.demande === null || ui.encours !== null) return null;
  const appels = ui.demande.appels;
  return {
    ui: { ...RETRAIT_IDLE, encours: { total: appels.length, faits: 0 }, tout: ui.demande.kind === 'toutes' },
    appels,
  };
}

/** One call answered. A refusal is RECORDED against every row it was for, and
 *  the sweep carries on: the founder must see which ones survived, not lose
 *  the whole run to one. `reponse` is what the door said: its status when it
 *  answered yes, its reason when it answered no. */
export function avancer(ui: RetraitUi, appel: Appel, ok: boolean, reponse = ''): RetraitUi {
  if (ui.encours === null) return ui;
  return {
    ...ui,
    demande: null,
    encours: { total: ui.encours.total, faits: ui.encours.faits + 1 },
    echecs: ok ? ui.echecs : [...ui.echecs, ...appel.articles],
    raisons: ok ? ui.raisons : { ...ui.raisons, ...Object.fromEntries(appel.articles.map((id) => [id, reponse])) },
    retirees: ok && reponse === 'retire' ? ui.retirees + appel.articles.length : ui.retirees,
  };
}

/** The run is over. The failures STAY on screen — that is the whole report —
 *  and « Tout retirer » ends with its true count and the orders that stayed. */
export function terminer(ui: RetraitUi): RetraitUi {
  return {
    ...ui,
    demande: null,
    encours: null,
    bilan: ui.tout && ui.encours !== null ? { retirees: ui.retirees, restent: ui.echecs } : ui.bilan,
  };
}

/** The catalog keys of a row that did not leave: what happened, and — for a
 *  paid order — what to do instead, chosen by where the course stands now. */
export function refusLigne(ui: RetraitUi, row: CourseRow): { readonly notice: string; readonly aide: string | null } | null {
  if (!aEchoue(ui, row.orderId)) return null;
  // Custody's fresh word says the rider already holds the parcel: the course stays his, and the line names each road out.
  if (ui.raisons[row.orderId] === 'custody_begun') return { notice: 'courses.ligne_echec', aide: 'courses.reprise_commencee' };
  if (ui.raisons[row.orderId] !== REFUS_PAYEE) return { notice: 'courses.ligne_echec', aide: null };
  const aide =
    row.reprise !== undefined
      ? 'courses.refus_payee_reprendre'
      : row.etat === 'attente'
        ? 'courses.refus_payee_attente'
        : 'courses.refus_payee_en_route';
  return { notice: 'courses.refus_payee', aide };
}

/** The summary's count word, French-plural (0 and 1 take the singular). */
export function bilanKey(retirees: number): string {
  return retirees > 1 ? 'courses.bilan_retirees' : 'courses.bilan_retiree';
}

export function aEchoue(ui: RetraitUi, orderId: string): boolean {
  return ui.echecs.includes(orderId);
}

/** True while any retire is in flight — every lever on the desk is disabled. */
export function enVol(ui: RetraitUi): boolean {
  return ui.encours !== null;
}

/** The catalog key of the confirmation question. The count and the order id
 *  are composed by the screen; the sentence itself never lives in code. */
export function demandeKey(demande: RetraitDemande): string {
  if (demande.kind === 'colis') return 'courses.confirmer_colis';
  return demande.kind === 'toutes' ? 'courses.confirmer_toutes' : 'courses.confirmer_une';
}

/** The row's lever label: a package in a rider's hands says it goes whole. */
export function retirerKey(row: CourseRow): string {
  return colisEnMains(row) ? 'courses.retirer_colis' : 'courses.retirer';
}

/**
 * ═══ REPRENDRE-1 — « Reprendre »: the founder takes a course back ═══
 *
 * Founder (2026-12-01): « Séra's board gets « Reprendre » to take a course
 * back and give it again. » Never one tap: the row ASKS whether the rider
 * already has the parcel, and only « Non, reprendre la course » sends the
 * take-back — the door's custody bound is his answer, given at that one
 * button. « Oui, il l'a pris » sends nothing: the course stays his, to deliver
 * or to bring back. The whole course comes back, every article of its package.
 */
export interface RepriseUi {
  /** The course whose question is on screen, and the orders it carries. */
  readonly demande: { readonly assignmentId: string; readonly orderIds: readonly string[] } | null;
  /** The course whose take-back is on the wire. */
  readonly enVol: string | null;
  /** The orders of the course last taken back, named on the desk. */
  readonly faite: readonly string[] | null;
  /** Courses he said the rider already has. */
  readonly gardees: readonly string[];
  /** A refused take-back's reason, per course ('' when the door did not answer). */
  readonly echecs: Readonly<Record<string, string>>;
  /** The course had already changed (ended, or no longer known): its row left
   *  with the re-read, so the desk says so once — never a silent vanish. */
  readonly deja: boolean;
}

export const REPRISE_IDLE: RepriseUi = { demande: null, enVol: null, faite: null, gardees: [], echecs: {}, deja: false };

/** Ask — only on a row the board offers back, and never while one is on the wire. */
export function demanderReprise(ui: RepriseUi, row: CourseRow): RepriseUi {
  if (ui.enVol !== null || row.reprise === undefined) return ui;
  const assignmentId = row.reprise.assignmentId;
  const { [assignmentId]: _vu, ...echecs } = ui.echecs;
  return {
    demande: { assignmentId, orderIds: row.colis ?? [row.orderId] },
    enVol: null,
    faite: null,
    gardees: ui.gardees.filter((id) => id !== assignmentId),
    echecs,
    deja: false,
  };
}

/** « Oui, il l'a pris »: nothing is sent. */
export function garderCourse(ui: RepriseUi): RepriseUi {
  if (ui.demande === null) return ui;
  return { ...ui, demande: null, gardees: [...ui.gardees, ui.demande.assignmentId] };
}

/** « Non, reprendre la course »: the one send, from an open question. */
export function commencerReprise(ui: RepriseUi): { readonly ui: RepriseUi; readonly assignmentId: string; readonly orderIds: readonly string[] } | null {
  if (ui.demande === null || ui.enVol !== null) return null;
  const { assignmentId, orderIds } = ui.demande;
  return { ui: { ...ui, demande: null, enVol: assignmentId }, assignmentId, orderIds };
}

export function repriseFaite(ui: RepriseUi, orderIds: readonly string[]): RepriseUi {
  return { ...ui, enVol: null, faite: orderIds };
}

export function repriseEchouee(ui: RepriseUi, assignmentId: string, raison: string): RepriseUi {
  if (raison === 'not_active' || raison === 'unknown_assignment') return { ...ui, enVol: null, deja: true };
  return { ...ui, enVol: null, echecs: { ...ui.echecs, [assignmentId]: raison } };
}

/** What to do after a refused take-back, or null when the sentence says enough. */
export function repriseAideKey(raison: string): string | null {
  if (raison === 'pickup_verified_not_sealed') return 'courses.reprise_verifiee';
  // Séra's parcel record says the rider took it at the stall: the course stays his, and the line names each road out.
  if (raison === 'custody_begun') return 'courses.reprise_commencee';
  // Custody did not answer the door's read: nothing moved, so he tries again.
  if (raison === 'custody_unverifiable') return 'courses.echec_aide';
  if (raison === '') return 'courses.echec_aide';
  return null;
}

/**
 * ═══ THE BUYER'S CODE LOCKED AFTER FIVE WRONG TRIES — the unlock desk ═══
 *
 * Founder ruling (2026-11-26): « drop code locks after 5 tries (console
 * unlock) ». The board lists the live courses custody says are locked, one row
 * per course with its locked articles, and whether that list may be partial
 * (a custody read failed, or the board's read cap was hit). The code itself
 * never reaches this console. Unlocking is never one tap: ASK → CONFIRM →
 * ONE SEND → RESULT, and a refusal keeps the lever with the SAME command id.
 */
export interface CodeBloqueRow {
  readonly assignmentId: string;
  readonly riderId: string;
  /** The rider's display name when the board gives one, else their id. */
  readonly riderName: string;
  readonly orderIds: readonly string[];
  /** ISO instant the first article locked; '' when the board did not say. */
  readonly depuis: string;
  /** PORTE-TABLEAU-1 — the lock this row frees, custody's own word for it;
   *  absent on the buyer's code row, as before. */
  readonly verrou?: Verrou;
}

/** The two locks beside the buyer's code (founder's card 2026-12-02, « Lock
 *  it, you unlock »), by the name the board gives and the unlock takes. */
export type Verrou = 'pickup_check' | 'return_handover';
const VERROUS: readonly Verrou[] = ['pickup_check', 'return_handover'];

export interface CodesBloques {
  readonly rows: readonly CodeBloqueRow[];
  readonly partiel: boolean;
}

export function codesBloquesRows(body: unknown): CodesBloques {
  const board = pick(pick(body, 'board'), null);
  const riders = new Map<string, string>();
  for (const entry of array(pick(board, 'riders'))) {
    const riderId = str(pick(entry, 'riderId'));
    if (riderId === '') continue;
    const name = str(pick(entry, 'displayName'));
    riders.set(riderId, name === '' ? riderId : name);
  }
  const rows: CodeBloqueRow[] = [];
  const lire = (entry: unknown, verrou?: Verrou): void => {
    const assignmentId = str(pick(entry, 'assignmentId'));
    const orderIds = array(pick(entry, 'orderIds')).map(str).filter((id) => id !== '');
    if (assignmentId === '' || orderIds.length === 0) return;
    const riderId = str(pick(entry, 'riderId'));
    const depuis = str(pick(entry, 'depuis'));
    rows.push({
      assignmentId,
      riderId,
      riderName: riders.get(riderId) ?? riderId,
      orderIds,
      depuis: Number.isFinite(Date.parse(depuis)) ? depuis : '',
      ...(verrou !== undefined ? { verrou } : {}),
    });
  };
  for (const entry of array(pick(board, 'codesBloques'))) lire(entry);
  // A row naming any other lock, or none, is skipped: never a lever the board
  // cannot honour.
  for (const entry of array(pick(board, 'verrousBloques'))) {
    const verrou = VERROUS.find((v) => v === pick(entry, 'verrou'));
    if (verrou !== undefined) lire(entry, verrou);
  }
  return { rows, partiel: pick(board, 'codesBloquesPartiel') === true };
}

/** Each row's own key on the desk: today's assignment id for the buyer's
 *  code, the lock and the assignment for the others — so two rows of one
 *  course never share an ask, a refusal or a command id. */
export function cleRemise(row: CodeBloqueRow): string {
  return row.verrou === undefined ? row.assignmentId : `${row.verrou}:${row.assignmentId}`;
}

/** The lock a row key names, `cleRemise` read back (an assignment id is
 *  `as-…`, never one of the two lock names). */
export function verrouDeCle(cle: string): Verrou | undefined {
  return VERROUS.find((v) => cle.startsWith(`${v}:`));
}

/** Each kind's own lines, as catalog keys; the buyer's code keeps today's. */
export function remiseMots(verrou?: Verrou): {
  readonly genre: string;
  readonly intro: string;
  readonly avant: string;
  readonly debloquer: string;
  readonly question: string;
  readonly fait: string;
  readonly refus: string;
} {
  if (verrou === 'pickup_check') {
    return {
      genre: 'remise.genre_ramassage', intro: 'remise.ramassage_intro', avant: 'remise.avant_vendeur', debloquer: 'remise.debloquer_ramassage',
      question: 'remise.confirmer_ramassage', fait: 'remise.fait_ramassage', refus: 'remise.refus_ramassage',
    };
  }
  if (verrou === 'return_handover') {
    return {
      genre: 'remise.genre_retour', intro: 'remise.retour_intro', avant: 'remise.avant_vendeur', debloquer: 'remise.debloquer_retour',
      question: 'remise.confirmer_retour', fait: 'remise.fait_retour', refus: 'remise.refus_retour',
    };
  }
  return {
    genre: 'remise.genre_cliente', intro: 'remise.intro', avant: 'remise.avant', debloquer: 'remise.debloquer',
    question: 'remise.confirmer_question', fait: 'remise.fait', refus: 'remise.refus',
  };
}

export type RemiseRead =
  | { readonly kind: 'loading' }
  | { readonly kind: 'bad_key' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'ok'; readonly value: CodesBloques };

export type RemiseView =
  | { readonly kind: 'loading'; readonly message: string }
  | { readonly kind: 'failed'; readonly message: string; readonly aide: string }
  | { readonly kind: 'empty'; readonly message: string; readonly partiel: boolean }
  | { readonly kind: 'liste'; readonly rows: readonly CodeBloqueRow[]; readonly partiel: boolean };

export function remiseView(read: RemiseRead): RemiseView | null {
  if (read.kind === 'bad_key') return null;
  if (read.kind === 'loading') return { kind: 'loading', message: 'reprog.chargement' };
  if (read.kind === 'failed') return { kind: 'failed', message: 'reprog.echec', aide: 'reprog.echec_aide' };
  if (read.value.rows.length === 0) return { kind: 'empty', message: 'remise.vide', partiel: read.value.partiel };
  return { kind: 'liste', rows: read.value.rows, partiel: read.value.partiel };
}

/** Every record below is keyed by the row's own key (`cleRemise`). */
export interface RemiseUi {
  /** The row whose confirmation is open. */
  readonly demande: string | null;
  /** The row whose unlock is on the wire. */
  readonly enVol: string | null;
  /** The rows unlocked this session, with the order ids he saw on the row. */
  readonly faits: Readonly<Record<string, readonly string[]>>;
  /** A refusal's catalog key, per row. */
  readonly echecs: Readonly<Record<string, string>>;
  /** The attempt's command id, per row, kept for a retry. */
  readonly commandes: Readonly<Record<string, string>>;
}

export const REMISE_IDLE: RemiseUi = { demande: null, enVol: null, faits: {}, echecs: {}, commandes: {} };

export function demanderRemise(ui: RemiseUi, cle: string): RemiseUi {
  return { ...ui, demande: cle };
}

export function annulerRemise(ui: RemiseUi): RemiseUi {
  return { ...ui, demande: null };
}

/** The ONE send, from an open confirmation; nothing while another is in flight. */
export function commencerRemise(ui: RemiseUi, cle: string, mint: () => string): { readonly ui: RemiseUi; readonly commandId: string } | null {
  if (ui.enVol !== null || ui.demande !== cle) return null;
  const commandId = ui.commandes[cle] ?? mint();
  const { [cle]: _gone, ...echecs } = ui.echecs;
  return { ui: { ...ui, demande: null, enVol: cle, echecs, commandes: { ...ui.commandes, [cle]: commandId } }, commandId };
}

export function remiseFaite(ui: RemiseUi, cle: string, orderIds: readonly string[]): RemiseUi {
  const { [cle]: _id, ...commandes } = ui.commandes;
  return { ...ui, enVol: null, faits: { ...ui.faits, [cle]: orderIds }, commandes };
}

/** A board read that lists a row as locked again drops its done mark, so
 *  the re-locked row never sits under a stale « Code débloqué ». Another
 *  kind's row on the same course leaves it. */
export function remiseRelue(ui: RemiseUi, rows: readonly CodeBloqueRow[]): RemiseUi {
  const relisted = new Set(rows.map(cleRemise));
  const faits = Object.fromEntries(Object.entries(ui.faits).filter(([cle]) => !relisted.has(cle)));
  return { ...ui, faits };
}

export function remiseEchouee(ui: RemiseUi, cle: string, key: string): RemiseUi {
  return { ...ui, enVol: null, echecs: { ...ui.echecs, [cle]: key } };
}

/** Every refusal of a kind reads that kind's same calm sentence; its aide
 *  says what to do. */
export function remiseRefusKey(_reason: string, verrou?: Verrou): string {
  return remiseMots(verrou).refus;
}
