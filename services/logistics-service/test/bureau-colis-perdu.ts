/**
 * ═══ BOUTIK+'S « COLIS PERDU » DESK RULE — a certified stand-in ═══
 *
 * Which live courses the founder's Boutik+ console offers to declare lost, read
 * off Séra's `GET /ops/board`. Copied line for line from Boutik+'s own
 * `colisEnMain` (boutik-plus, apps/supplier-app/src/colis-perdu/service.ts, read
 * at commit 8ff815c). Boutik+ is another repository, so these suites cannot
 * import it: this copy stands in for it and is NEVER KINDER than it.
 *
 * Its bounds, as Boutik+ wrote them: a live assignment is offered only when its
 * rider's manifest carries custody readings, every article of the course reads
 * `coursier`, reads `ailleurs`, or has a settled end on the board (`reglement`:
 * livree, retournee, perdue), and at least one article reads `coursier`. A
 * missing or `inconnue` reading with no settled end holds the whole course back;
 * a settled end wins over any reading. Séra still decides at its own door.
 *
 * `PLANCHES` are boards for each branch with the answer Boutik+'s function gives
 * them. A change on Boutik+'s side is copied here, never the other way.
 */

export type Fin = 'livree' | 'retournee' | 'perdue' | 'ailleurs';

export interface ColisEnMain {
  readonly orderId: string;
  readonly commandes: readonly string[];
  readonly riderId: string;
  readonly nom: string;
  readonly finies?: readonly { readonly orderId: string; readonly fin: Fin }[];
}

const texte = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
const objet = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

const FINS: ReadonlySet<string> = new Set(['livree', 'retournee', 'perdue']);

export function colisEnMainBoutik(body: unknown): readonly ColisEnMain[] | null {
  const board = objet(objet(body)?.['board']);
  if (board === null || !Array.isArray(board['assignments'])) return null;
  const noms = new Map<string, string>();
  if (Array.isArray(board['riders'])) {
    for (const brut of board['riders']) {
      const r = objet(brut);
      const id = texte(r?.['riderId']);
      const nom = texte(r?.['displayName']);
      if (id !== null && nom !== null) noms.set(id, nom);
    }
  }
  const manifestes = objet(board['manifestes']) ?? {};
  const colis = objet(board['colisEnCourse']) ?? {};
  const out: ColisEnMain[] = [];
  for (const brut of board['assignments']) {
    const a = objet(brut);
    const orderId = texte(a?.['orderId']);
    const riderId = texte(a?.['riderId']);
    if (a === null || orderId === null || riderId === null) continue;
    const assignmentId = texte(a['assignmentId']);
    const enCourse = assignmentId === null ? null : objet(colis[assignmentId]);
    const ids = enCourse?.['orderIds'];
    const autres = Array.isArray(ids) ? ids.filter((x): x is string => texte(x) !== null) : [];
    const articles = autres.includes(orderId) ? autres : [orderId, ...autres];
    const reglement = objet(enCourse?.['reglement']) ?? {};
    const lectures = objet(manifestes[riderId])?.['custodyReadings'];
    if (!Array.isArray(lectures)) continue;
    const lecture = new Map<string, unknown>();
    for (const l of lectures) {
      const o = objet(l);
      const id = texte(o?.['orderId']);
      if (id !== null) lecture.set(id, o!['reading']);
    }
    const commandes: string[] = [];
    const finies: { orderId: string; fin: Fin }[] = [];
    let illisible = false;
    for (const id of articles) {
      const regle = reglement[id];
      if (typeof regle === 'string' && FINS.has(regle)) finies.push({ orderId: id, fin: regle as Fin });
      else if (lecture.get(id) === 'coursier') commandes.push(id);
      else if (lecture.get(id) === 'ailleurs') finies.push({ orderId: id, fin: 'ailleurs' });
      else illisible = true;
    }
    if (illisible || commandes.length === 0) continue;
    out.push({ orderId, commandes, riderId, nom: noms.get(riderId) ?? riderId, ...(finies.length > 0 ? { finies } : {}) });
  }
  return out.sort((x, y) => (x.orderId < y.orderId ? -1 : 1));
}

type Lecture = 'coursier' | 'ailleurs' | 'inconnue';

/** A board of one live course on `r1`: its articles' readings, and the settled ends its package carries. */
function planche(lectures: Record<string, Lecture>, opts: { reglement?: Record<string, string>; nom?: string; sansManifeste?: boolean } = {}): unknown {
  const ids = Object.keys(lectures);
  return {
    ok: true,
    board: {
      assignments: [{ assignmentId: 'asg-1', orderId: ids[0], riderId: 'r1', status: 'acknowledged' }],
      riders: [{ riderId: 'r1', ...(opts.nom !== undefined ? { displayName: opts.nom } : {}) }],
      manifestes: opts.sansManifeste === true
        ? {}
        : { r1: { custodyReadings: ids.map((orderId) => ({ orderId, reading: lectures[orderId], asOf: lectures[orderId] === 'inconnue' ? null : '2026-12-01T09:00:00.000Z' })) } },
      colisEnCourse: ids.length > 1 ? { 'asg-1': { orderIds: ids, ...(opts.reglement !== undefined ? { reglement: opts.reglement } : {}) } } : {},
    },
  };
}

export const PLANCHES: readonly { readonly nom: string; readonly board: unknown; readonly attendu: readonly ColisEnMain[] | null }[] = [
  { nom: 'one article with the rider', board: planche({ o1: 'coursier' }, { nom: 'Boss' }), attendu: [{ orderId: 'o1', commandes: ['o1'], riderId: 'r1', nom: 'Boss' }] },
  { nom: 'one article elsewhere', board: planche({ o1: 'ailleurs' }, { nom: 'Boss' }), attendu: [] },
  { nom: 'one article never heard', board: planche({ o1: 'inconnue' }, { nom: 'Boss' }), attendu: [] },
  { nom: 'a package, one with the rider and one elsewhere', board: planche({ o1: 'coursier', o2: 'ailleurs' }, { nom: 'Boss' }), attendu: [{ orderId: 'o1', commandes: ['o1'], riderId: 'r1', nom: 'Boss', finies: [{ orderId: 'o2', fin: 'ailleurs' }] }] },
  { nom: 'a package, one with the rider and one never heard', board: planche({ o1: 'coursier', o2: 'inconnue' }, { nom: 'Boss' }), attendu: [] },
  { nom: 'a settled end wins over the reading', board: planche({ o1: 'coursier', o2: 'coursier' }, { nom: 'Boss', reglement: { o2: 'perdue' } }), attendu: [{ orderId: 'o1', commandes: ['o1'], riderId: 'r1', nom: 'Boss', finies: [{ orderId: 'o2', fin: 'perdue' }] }] },
  { nom: 'no manifest for the rider', board: planche({ o1: 'coursier' }, { nom: 'Boss', sansManifeste: true }), attendu: [] },
  { nom: 'no name typed: the rider id', board: planche({ o1: 'coursier' }), attendu: [{ orderId: 'o1', commandes: ['o1'], riderId: 'r1', nom: 'r1' }] },
  { nom: 'not a board', board: { ok: true }, attendu: null },
];
