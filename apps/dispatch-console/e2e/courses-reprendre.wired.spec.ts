import { expect, test } from '@playwright/test';

/**
 * ═══ REPRENDRE-1 — a paid course stays, and « Reprendre » moves it, DRIVEN in a real browser ═══
 *
 * « Retirer » clears a course from the board; an order Shop+ says is paid is
 * not cleared while its road has not ended, and the desk says why in its own
 * words and what to do instead. Where the course can still change hands (its
 * rider's manifest still has the stop at the stall), the row offers
 * « Reprendre »: it asks whether the rider already has the parcel, and only
 * « Non, reprendre la course » sends the take-back.
 *
 * The REAL built page (logistics base a same-origin path); only the wire is
 * answered here, certified to the doors as the Worker answers them:
 *   · retire — 409 `commande_payee_en_cours` naming the order while it is paid
 *     and its road has not ended, 200 `retire` otherwise, 200 `inconnu` once
 *     the board no longer holds it;
 *   · take-back — 428 `custody_bound_not_asserted` without the founder's
 *     sentence, 409 `not_active` once the course has already changed, 503
 *     `custody_unverifiable` when custody's word on the goods cannot be read,
 *     409 `pickup_verified_not_sealed` naming the order while the goods sit
 *     checked and unsealed, 409 `custody_begun` naming the order once its
 *     parcel is with the rider (custody's word, read fresh at the tap — the
 *     board shows it only after his app next reads, and the refusal writes
 *     nothing the board would show), 200 `taken_back_by_dispatch` (the course
 *     then off the board and off its rider's manifest), 404 for an unknown one;
 *   · the board — the Worker's own shape, manifests included.
 *
 * The four questions: did the tree survive the tap · is each lever present
 * AND pressable AND wired — and does NOTHING leave the desk before he answers
 * · does a refused act leave a way out · can he reach the next step.
 *
 * While « Non, reprendre la course » is on the wire the desk holds still: the
 * window coming back does not read the board under it, its « Relire » waits,
 * and the take-back's own read follows it. The window's return is the
 * browser's own two events, dispatched on the page; the clock is the page's,
 * moved by the test.
 *
 * The Worker half is proven where it lives:
 * `services/logistics-service/test/reprendre.e2e.test.ts` drives this
 * console's own port against the REAL Workers.
 *
 * ⚠ BOUND: nothing here claims anything about appearance.
 */

const BASE = '/sera-logistique';
const KEY = 'la-cle-du-fondateur';

type Json = Record<string, unknown>;

interface Course {
  orderId: string;
  taskId: string;
  /** Live course, when a rider holds it. */
  assignmentId?: string;
  riderId?: string;
  payee: boolean;
  /** The parcel is already with the rider (custody's word): no stop at the stall on his manifest. */
  tenu?: boolean;
  /** Checked at the stall, not sealed. */
  verifie?: boolean;
  /** Custody's word on the goods cannot be read at the tap: the door fails closed. */
  muet?: boolean;
  /** Its rider lets it go between the board read and the tap: back to waiting, no longer his. */
  change?: boolean;
  /** Sealed at the stall since his app last read: custody says the parcel is his, the board's last word still has the stop at the stall. */
  commencee?: boolean;
  /** Waiting again: how its last offer ended, as the Worker's board says it. */
  derniereOffre?: { riderId: string; issue: 'refusee' | 'expiree'; at: string };
}

/**
 * The board: a paid course Boss has accepted and not yet picked up, a paid
 * course whose parcel Awa already carries, a paid course waiting for a rider,
 * and an unpaid waiting course.
 */
function monde() {
  const courses: Course[] = [
    { orderId: 'ord-libre', taskId: 'task-libre', payee: false },
    { orderId: 'ord-paye', taskId: 'task-paye', assignmentId: 'as-paye', riderId: 'rider-boss', payee: true },
    { orderId: 'ord-tenu', taskId: 'task-tenu', assignmentId: 'as-tenu', riderId: 'rider-awa', payee: true, tenu: true },
    { orderId: 'ord-veut', taskId: 'task-veut', payee: true },
  ];
  const retraits: Json[] = [];
  const reprises: Json[] = [];
  const stop = (kind: string, c: Course): Json => ({
    stopId: `${kind}-${c.assignmentId}`, kind, assignmentId: c.assignmentId, taskId: c.taskId, orderId: c.orderId,
  });
  const board = (): Json => {
    const enCourse = courses.filter((c) => c.assignmentId !== undefined);
    const manifestes: Record<string, Json> = {};
    for (const c of enCourse) {
      const stops = c.tenu === true ? [stop('livraison', c)] : [stop('ramassage', c), stop('livraison', c)];
      manifestes[c.riderId!] = {
        id: `man-${c.riderId}`, riderId: c.riderId, version: c.tenu === true ? 2 : 1,
        orderedStops: stops.map((s) => s['stopId']), custodyInventory: c.tenu === true ? [`pkg-${c.orderId}`] : [],
        status: 'active', stops, currentStop: stops[0],
        custodyReadings: [{ orderId: c.orderId, reading: c.tenu === true ? 'coursier' : 'ailleurs', asOf: '2026-11-30T09:00:00.000Z' }],
      };
    }
    return {
      queued: courses.filter((c) => c.assignmentId === undefined).map((c) => ({
        taskId: c.taskId, orderId: c.orderId, ...(c.derniereOffre === undefined ? {} : { derniereOffre: c.derniereOffre }),
      })),
      riders: [
        { riderId: 'rider-boss', displayName: 'Boss', certified: true, assignable: !enCourse.some((c) => c.riderId === 'rider-boss') },
        { riderId: 'rider-awa', displayName: 'Awa', certified: true, assignable: !enCourse.some((c) => c.riderId === 'rider-awa') },
      ],
      assignments: enCourse.map((c) => ({ assignmentId: c.assignmentId, taskId: c.taskId, orderId: c.orderId, riderId: c.riderId, status: 'acknowledged' })),
      aReprogrammer: [],
      enDeuxiemePassage: [],
      manifestes,
      finDeService: [],
      colisEnCourse: {},
    };
  };
  const retirer = (body: Json): { status: number; json: Json } => {
    retraits.push(body);
    const c = courses.find((x) => x.orderId === body['orderId']);
    if (c === undefined) return { status: 200, json: { ok: true, status: 'inconnu' } };
    if (c.payee) return { status: 409, json: { ok: false, reason: 'commande_payee_en_cours', orderIds: [c.orderId] } };
    courses.splice(courses.indexOf(c), 1);
    return { status: 200, json: { ok: true, status: 'retire', removed: {} } };
  };
  const reprendre = (body: Json): { status: number; json: Json } => {
    reprises.push(body);
    if (body['custodyNotBegun'] !== true) return { status: 428, json: { ok: false, reason: 'custody_bound_not_asserted' } };
    const c = courses.find((x) => x.assignmentId !== undefined && x.assignmentId === body['assignmentId']);
    if (c === undefined) return { status: 404, json: { ok: false, reason: 'unknown_assignment' } };
    if (c.change === true) {
      delete c.assignmentId;
      delete c.riderId;
      return { status: 409, json: { ok: false, reason: 'not_active' } };
    }
    if (c.muet === true) return { status: 503, json: { ok: false, reason: 'custody_unverifiable' } };
    if (c.verifie === true) return { status: 409, json: { ok: false, reason: 'pickup_verified_not_sealed', orderIds: [c.orderId] } };
    if (c.commencee === true) return { status: 409, json: { ok: false, reason: 'custody_begun', orderIds: [c.orderId] } };
    const assignment = {
      assignmentId: c.assignmentId, taskId: c.taskId, orderId: c.orderId, riderId: c.riderId,
      status: 'taken_back_by_dispatch', takenBackAt: '2026-11-30T10:00:00.000Z', takenBackBy: 'fondateur',
    };
    // Back in « à préparer »: off the board until it is composed again.
    courses.splice(courses.indexOf(c), 1);
    return { status: 200, json: { ok: true, duplicate: false, leaseReleased: true, assignment } };
  };
  return {
    courses, board, retirer, reprendre, retraits, reprises,
    /** Board reads that reached the wire. */
    lectures: 0,
    /** Take-backs that reached the wire; while `tenir`, each waits there for `relacher()` before the door acts. */
    reprisesRecues: 0,
    tenir: false,
    relacher: () => {},
  };
}

async function brancher(
  page: import('@playwright/test').Page,
  m: ReturnType<typeof monde>,
  /** Runs once the page is up, before the key opens the desks. */
  avantCle?: () => Promise<void>,
): Promise<void> {
  await page.route(`**${BASE}/**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.slice(BASE.length);
    if (request.headers()['authorization'] !== `Bearer ${KEY}`) {
      await route.fulfill({ status: 401, json: { error: 'unauthorized' } });
      return;
    }
    if (path === '/ops/riders') {
      return route.fulfill({ json: { ok: true, riders: [{ riderId: 'rider-boss', displayName: 'Boss', certified: true }, { riderId: 'rider-awa', displayName: 'Awa', certified: true }] } });
    }
    if (path === '/ops/rider-codes') return route.fulfill({ json: { ok: true, codes: [] } });
    if (path === '/ops/board') {
      m.lectures += 1;
      return route.fulfill({ json: { ok: true, board: m.board() } });
    }
    if (path === '/ops/order/retirer' && request.method() === 'POST') {
      const answer = m.retirer(request.postDataJSON() as Json);
      return route.fulfill({ status: answer.status, json: answer.json });
    }
    if (path === '/ops/assignment/take-back' && request.method() === 'POST') {
      m.reprisesRecues += 1;
      if (m.tenir) await new Promise<void>((resolve) => { m.relacher = resolve; });
      const answer = m.reprendre(request.postDataJSON() as Json);
      return route.fulfill({ status: answer.status, json: answer.json });
    }
    return route.fulfill({ status: 404, json: { ok: false, reason: 'not_found' } });
  });
  await page.goto('/');
  await avantCle?.();
  await page.locator('.codes-key').fill(KEY);
  await page.locator('button.codes-key-open').click();
}

function ligne(page: import('@playwright/test').Page, orderId: string) {
  return page.locator('.courses-desk .courses-row').filter({ has: page.locator('.courses-row-order', { hasText: orderId }) });
}

const PAYEE = "Cette commande est payée. Elle reste sur le tableau jusqu'à la fin de sa route.";

test('« Retirer » on a paid course Boss has not picked up yet: refused, the row stays and says why and what to do instead — « Reprendre » — and the desk survives', async ({ page }) => {
  const m = monde();
  await brancher(page, m);
  const desk = page.locator('.courses-desk');
  await expect(desk.locator('.courses-row')).toHaveCount(4);

  const row = ligne(page, 'ord-paye');
  await expect(row.locator('button.courses-reprendre')).toHaveText('Reprendre');
  await row.locator('button.courses-retirer').click();
  await desk.locator('button.courses-confirmer').click();

  await expect.poll(() => m.retraits.map((a) => a['orderId'])).toEqual(['ord-paye']);
  await expect(row).toHaveCount(1);
  await expect(row.locator('.courses-notice')).toHaveText(PAYEE);
  await expect(row.locator('.courses-notice-aide')).toHaveText('Pour la donner à un autre coursier, touchez « Reprendre ».');
  await expect(row.locator('button.courses-reprendre')).toBeEnabled();
  await expect(desk.locator('.courses-row')).toHaveCount(4);
  await expect(page.getByRole('heading', { name: 'Courses du tableau' })).toBeVisible();
});

test('a course back in the queue says who had it last, how it ended and when; one never offered says nothing, and its levers stay', async ({ page }) => {
  const m = monde();
  const at = new Date();
  at.setHours(14, 5, 0, 0);
  const jour = await page.evaluate((iso) => new Date(iso).toLocaleDateString([], { day: 'numeric', month: 'short' }), at.toISOString());
  m.courses.find((c) => c.orderId === 'ord-veut')!.derniereOffre = { riderId: 'rider-boss', issue: 'refusee', at: at.toISOString() };
  await brancher(page, m);
  const desk = page.locator('.courses-desk');
  await expect(desk.locator('.courses-row')).toHaveCount(4);

  const row = ligne(page, 'ord-veut');
  await expect(row.locator('.courses-row-offre')).toHaveText(`Boss a répondu « Je ne peux pas » · ${jour} 14:05`);
  await expect(ligne(page, 'ord-libre').locator('.courses-row-offre')).toHaveCount(0);
  await expect(ligne(page, 'ord-paye').locator('.courses-row-offre')).toHaveCount(0);
  await expect(row.locator('button.courses-retirer')).toBeEnabled();

  // Given to Awa meanwhile, who did not take it: the next read says the last one only.
  m.courses.find((c) => c.orderId === 'ord-veut')!.derniereOffre = { riderId: 'rider-awa', issue: 'expiree', at: at.toISOString() };
  await desk.locator('button.courses-relire').click();
  await expect(row.locator('.courses-row-offre')).toHaveText(`Awa n'a pas pris la course à temps · ${jour} 14:05`);
});

test('« Reprendre » asks first, sends nothing before the answer, and « Non, reprendre la course » takes it back: the desk says where it went and the row leaves on the board\'s own re-read', async ({ page }) => {
  const m = monde();
  await brancher(page, m);
  const desk = page.locator('.courses-desk');

  await ligne(page, 'ord-paye').locator('button.courses-reprendre').click();
  const card = desk.locator('.courses-reprise');
  await expect(card.locator('.courses-reprise-titre')).toHaveText('Reprendre cette course ?');
  await expect(card).toContainText('ord-paye');
  await expect(card).toContainText('La course revient dans « à préparer ». Vous pourrez la donner à un autre coursier.');
  await expect(card).toContainText('Le coursier a-t-il déjà pris le colis chez le vendeur ?');
  await expect(card.locator('button.courses-reprise-non')).toHaveText('Non, reprendre la course');
  await expect(card.locator('button.courses-reprise-oui')).toHaveText("Oui, il l'a pris");
  expect(m.reprises).toHaveLength(0);
  expect(m.retraits).toHaveLength(0);

  await card.locator('button.courses-reprise-non').click();

  await expect(ligne(page, 'ord-paye')).toHaveCount(0);
  expect(m.reprises).toEqual([expect.objectContaining({ assignmentId: 'as-paye', custodyNotBegun: true })]);
  expect(typeof m.reprises[0]!['command_id']).toBe('string');
  const annonce = desk.locator('.courses-reprise-faite');
  await expect(annonce).toContainText('ord-paye');
  await expect(annonce).toContainText('Course reprise. Elle est de retour dans « à préparer » : confiez-la à un autre coursier depuis Boutik+.');
  expect(m.retraits).toHaveLength(0);
  await expect(desk.locator('.courses-row')).toHaveCount(3);
});

test('« Oui, il l\'a pris »: nothing is sent, the course stays his, and the desk says what happens next', async ({ page }) => {
  const m = monde();
  await brancher(page, m);
  const desk = page.locator('.courses-desk');

  await ligne(page, 'ord-paye').locator('button.courses-reprendre').click();
  await desk.locator('.courses-reprise button.courses-reprise-oui').click();

  await expect(desk.locator('.courses-reprise')).toHaveCount(0);
  await expect(ligne(page, 'ord-paye')).toContainText('Alors la course reste à lui. Il doit livrer le colis ou le rapporter au vendeur.');
  expect(m.reprises).toHaveLength(0);
  await expect(ligne(page, 'ord-paye').locator('button.courses-reprendre')).toBeEnabled();
});

test('the take-back refused because the goods sit checked and unsealed, then because custody cannot be read: the row says each in plain words with what to do, stays, and « Reprendre » stays usable', async ({ page }) => {
  const m = monde();
  m.courses.find((c) => c.orderId === 'ord-paye')!.verifie = true;
  await brancher(page, m);
  const desk = page.locator('.courses-desk');

  await ligne(page, 'ord-paye').locator('button.courses-reprendre').click();
  await desk.locator('.courses-reprise button.courses-reprise-non').click();

  await expect.poll(() => m.reprises).toHaveLength(1);
  const row = ligne(page, 'ord-paye');
  await expect(row.locator('.courses-notice')).toHaveText("La course n'a pas pu être reprise.");
  await expect(row.locator('.courses-notice-aide')).toHaveText("Le coursier a déjà vérifié le colis chez le vendeur. Il doit d'abord le sceller.");
  await expect(row.locator('button.courses-reprendre')).toBeEnabled();
  await expect(desk.locator('.courses-row')).toHaveCount(4);

  // Custody does not answer the door's read this time: nothing moved, and he is told to check the connection and try again.
  m.courses.find((c) => c.orderId === 'ord-paye')!.muet = true;
  await row.locator('button.courses-reprendre').click();
  await desk.locator('.courses-reprise button.courses-reprise-non').click();
  await expect(row.locator('.courses-notice-aide')).toHaveText('Vérifiez la connexion, puis réessayez.');
  expect(m.reprises).toHaveLength(2);
  await expect(row.locator('.courses-notice')).toHaveText("La course n'a pas pu être reprise.");
  await expect(desk.locator('.courses-row')).toHaveCount(4);
  await expect(row.locator('button.courses-reprendre')).toBeEnabled();
  await row.locator('button.courses-reprendre').click();
  await expect(desk.locator('.courses-reprise .courses-reprise-titre')).toHaveText('Reprendre cette course ?');
});

const COMMENCEE =
  'Le coursier a déjà pris le colis chez le vendeur, la course reste donc avec lui. Si la cliente refuse le colis, il le ramène au vendeur. ' +
  'Si la livraison est manquée, elle revient ici, dans « Prochain passage à fixer ». Si le colis est perdu, déclarez-le dans Boutik+, Opérations, « Colis perdu en route ».';

test('« Reprendre » on a course whose parcel the rider already holds, before the board shows it: refused, the row stays, and it says the course stays his and where each ending goes', async ({ page }) => {
  const m = monde();
  m.courses.find((c) => c.orderId === 'ord-paye')!.commencee = true;
  await brancher(page, m);
  const desk = page.locator('.courses-desk');

  await ligne(page, 'ord-paye').locator('button.courses-reprendre').click();
  await desk.locator('.courses-reprise button.courses-reprise-non').click();

  const row = ligne(page, 'ord-paye');
  await expect(row.locator('.courses-notice')).toHaveText("La course n'a pas pu être reprise.");
  await expect(row.locator('.courses-notice + .courses-notice-aide')).toHaveText(COMMENCEE);
  expect(m.reprises).toEqual([expect.objectContaining({ assignmentId: 'as-paye', custodyNotBegun: true })]);
  await expect(row).toHaveCount(1);
  await expect(row.locator('.courses-row-etat')).toContainText('Boss');
  await expect(desk.locator('.courses-reprise-faite')).toHaveCount(0);
  await expect(desk.locator('.courses-reprise-deja')).toHaveCount(0);
  await expect(desk.locator('.courses-row')).toHaveCount(4);
  expect(m.retraits).toHaveLength(0);
  await expect(page.getByRole('heading', { name: 'Courses du tableau' })).toBeVisible();
});

test('« Reprendre » on a course that had already changed: the door says so, the row reads as the board now has it, and the desk says it once — never a silent vanish', async ({ page }) => {
  const m = monde();
  m.courses.find((c) => c.orderId === 'ord-paye')!.change = true;
  await brancher(page, m);
  const desk = page.locator('.courses-desk');

  await ligne(page, 'ord-paye').locator('button.courses-reprendre').click();
  await desk.locator('.courses-reprise button.courses-reprise-non').click();

  const deja = desk.locator('.courses-reprise-deja');
  await expect(deja).toHaveText('Cette course avait déjà changé. Voici le tableau à jour.');
  await expect(deja).toHaveCount(1);
  expect(m.reprises).toHaveLength(1);
  const row = ligne(page, 'ord-paye');
  await expect(row.locator('.courses-row-etat')).toHaveText("En attente d'un coursier");
  await expect(row.locator('button.courses-reprendre')).toHaveCount(0);
  await expect(row.locator('.courses-notice')).toHaveCount(0);
  await expect(desk.locator('.courses-row')).toHaveCount(4);
  // His next act takes the desk on from there.
  await row.locator('button.courses-retirer').click();
  await expect(deja).toHaveCount(0);
  await expect(desk.locator('button.courses-confirmer')).toBeVisible();
});

test('no « Reprendre » where the parcel is already with the rider, nor on a course nobody carries', async ({ page }) => {
  const m = monde();
  await brancher(page, m);
  // The same board offers it where the course can still change hands, so its absence below is a decision, not a missing lever.
  await expect(ligne(page, 'ord-paye').locator('button.courses-reprendre')).toHaveCount(1);
  await expect(ligne(page, 'ord-tenu').locator('.courses-row-etat')).toContainText('Awa');
  await expect(ligne(page, 'ord-tenu').locator('button.courses-reprendre')).toHaveCount(0);
  await expect(ligne(page, 'ord-tenu').locator('button.courses-retirer')).toBeEnabled();
  await expect(ligne(page, 'ord-veut').locator('button.courses-reprendre')).toHaveCount(0);
  await expect(ligne(page, 'ord-libre').locator('button.courses-reprendre')).toHaveCount(0);
});

test('« Tout retirer » over paid and unpaid courses: one call per order, the unpaid one leaves, the summary counts it and names every course still on the board, and each says why', async ({ page }) => {
  const m = monde();
  await brancher(page, m);
  const desk = page.locator('.courses-desk');

  await desk.locator('button.courses-tout').click();
  await desk.locator('button.courses-confirmer').click();

  await expect(ligne(page, 'ord-libre')).toHaveCount(0);
  await expect.poll(() => m.retraits.map((a) => a['orderId'])).toEqual(['ord-libre', 'ord-paye', 'ord-tenu', 'ord-veut']);
  const bilan = desk.locator('.courses-bilan');
  await expect(bilan).toContainText('1 retirée');
  await expect(bilan).toContainText('Toujours sur le tableau : ord-paye · ord-tenu · ord-veut');
  await expect(desk.locator('.courses-row')).toHaveCount(3);
  await expect(ligne(page, 'ord-paye').locator('.courses-notice')).toHaveText(PAYEE);
  await expect(ligne(page, 'ord-paye').locator('.courses-notice-aide')).toHaveText('Pour la donner à un autre coursier, touchez « Reprendre ».');
  await expect(ligne(page, 'ord-tenu').locator('.courses-notice')).toHaveText(PAYEE);
  await expect(ligne(page, 'ord-tenu').locator('.courses-notice-aide')).toHaveText('Le coursier a le colis : il doit le livrer ou le rapporter au vendeur.');
  await expect(ligne(page, 'ord-veut').locator('.courses-notice')).toHaveText(PAYEE);
  await expect(ligne(page, 'ord-veut').locator('.courses-notice-aide')).toHaveText('Elle attend un coursier : confiez-la depuis Boutik+.');
});

/** The window comes back to the front, as the browser says it: a real return fires both events. */
async function retour(page: import('@playwright/test').Page): Promise<void> {
  await page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new FocusEvent('focus'));
  });
}

const T0 = Date.parse('2026-12-21T09:00:00.000Z');

test.describe('the window comes back while a take-back is on the wire', () => {
  // His machine is in Ouagadougou, whose time is UTC — whatever box runs this.
  test.use({ timezoneId: 'Africa/Ouagadougou' });

  test('the courses desk is not read under « Non, reprendre la course » and its « Relire » waits; the take-back’s own read follows, once, and the row leaves', async ({ page }) => {
    const m = monde();
    m.tenir = true;
    // The page opens a minute before nine; the clock stops at nine before the key opens the desks.
    await page.clock.install({ time: T0 - 60_000 });
    await brancher(page, m, () => page.clock.pauseAt(T0));
    const desk = page.locator('.courses-desk');
    const luA = (d: string) => page.locator(d).getByText(/^Lu à /);
    await expect(desk.locator('.courses-row')).toHaveCount(4);
    // Every desk that follows the board read it once: the courses, the two next-passage lists, the blocked codes, the manifests.
    await expect.poll(() => m.lectures).toBe(5);
    await expect(luA('.courses-desk')).toHaveText(['Lu à 09:00']);

    // 09:00:50 — « Non, reprendre la course » on Boss's course, and the take-back is held on the wire.
    // The port gives up on a call after 15 s, so the clock moves less than that while it is held:
    // past it, the act would have ended on its own.
    await page.clock.fastForward(50_000);
    await ligne(page, 'ord-paye').locator('button.courses-reprendre').click();
    await desk.locator('.courses-reprise button.courses-reprise-non').click();
    await expect.poll(() => m.reprisesRecues).toBe(1);
    await expect(ligne(page, 'ord-paye').locator('button.courses-reprendre'), 'the take-back is on the wire').toHaveText('Reprise en cours');

    // 09:01:01 — he comes back more than a minute after the last read: the other
    // desks that follow the board read again; the courses desk, whose take-back
    // has not answered, does not.
    await page.clock.fastForward(11_000);
    await retour(page);
    await expect.poll(() => m.lectures, 'the three other desks read the board again; the courses desk, under its take-back, does not').toBe(9);
    for (const autre of ['.manifeste-desk', '.reprog-desk', '.remise-desk']) await expect(luA(autre)).toHaveText(['Lu à 09:01']);
    // Once the other desks show 09:01 their reads have landed, so a courses read that only passed by is caught here.
    expect(m.lectures, 'no board read left the courses desk while its take-back was on the wire').toBe(9);
    await expect(luA('.courses-desk'), 'its take-back is still on the wire').toHaveText(['Lu à 09:00']);
    await expect(desk.getByRole('button', { name: 'Relire le tableau' }), 'its « Relire » waits for the take-back').toBeDisabled();
    await expect(ligne(page, 'ord-paye').locator('button.courses-reprendre'), 'and the take-back is still on the wire').toHaveText('Reprise en cours');
    expect(m.reprises, 'the door has not acted yet').toHaveLength(0);

    // The take-back answers: the desk's own read follows, once — the row leaves, and « Lu à » moves.
    m.relacher();
    await expect(ligne(page, 'ord-paye')).toHaveCount(0);
    await expect(desk.locator('.courses-reprise-faite')).toContainText('ord-paye');
    await expect(luA('.courses-desk')).toHaveText(['Lu à 09:01']);
    expect(m.lectures, 'the take-back read the board once').toBe(10);
    await expect(desk.locator('.courses-row')).toHaveCount(3);
    // The way to ask again is back.
    await expect(desk.getByRole('button', { name: 'Relire le tableau' })).toBeEnabled();
    // The tree survived.
    await expect(page.getByRole('heading', { name: 'Courses du tableau' })).toBeVisible();
  });
});
