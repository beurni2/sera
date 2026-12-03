import { expect, test } from '@playwright/test';

/**
 * ═══ « Retirer » keeps a course whose parcel the rider holds, DRIVEN in a real browser ═══
 *
 * Sera-Build-Spec §6.5: custody stays with the courier until a handoff ends
 * it, and one current custodian. A course whose parcel custody says is
 * already with its rider is never cleared from the board, even when Shop+
 * cancelled the order: the parcel would be in his hands with no road out. The
 * desk says so before the tap, and after a refusal says that the course stays
 * his and where each ending goes.
 *
 * The REAL built page (logistics base a same-origin path); only the wire is
 * answered here, certified to the door as the Worker answers it:
 *   · retire — 409 `custody_begun` naming the order once custody's fresh word
 *     says its parcel is with the rider (nothing written: the course, its
 *     rider and its manifest stay on the board), 200 `retire` for a course
 *     nobody carries yet, 200 `inconnu` once the board no longer holds it;
 *   · the board — the Worker's own shape, manifests included.
 *
 * The four questions: did the tree survive the tap · is each lever present
 * AND pressable AND wired — and does NOTHING leave the desk before he answers
 * · does a refused act leave a way out · can he reach the next step.
 *
 * The Worker half is proven where it lives:
 * `services/logistics-service/test/retirer-scelle.e2e.test.ts` drives this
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
  assignmentId?: string;
  riderId?: string;
  /** Custody's word: the parcel is with the rider. */
  tenu?: boolean;
}

/** The board: Awa carries the parcel of a cancelled order; another cancelled order waits for a rider. */
function monde() {
  const courses: Course[] = [
    { orderId: 'ord-annule-tenu', taskId: 'task-tenu', assignmentId: 'as-tenu', riderId: 'rider-awa', tenu: true },
    { orderId: 'ord-annule-libre', taskId: 'task-libre' },
  ];
  const retraits: Json[] = [];
  const stop = (kind: string, c: Course): Json => ({
    stopId: `${kind}-${c.assignmentId}`, kind, assignmentId: c.assignmentId, taskId: c.taskId, orderId: c.orderId,
  });
  const board = (): Json => {
    const enCourse = courses.filter((c) => c.assignmentId !== undefined);
    const manifestes: Record<string, Json> = {};
    for (const c of enCourse) {
      const stops = [stop('livraison', c)];
      manifestes[c.riderId!] = {
        id: `man-${c.riderId}`, riderId: c.riderId, version: 2,
        orderedStops: stops.map((s) => s['stopId']), custodyInventory: [`pkg-${c.orderId}`],
        status: 'active', stops, currentStop: stops[0],
        custodyReadings: [{ orderId: c.orderId, reading: 'coursier', asOf: '2026-12-01T09:00:00.000Z' }],
      };
    }
    return {
      queued: courses.filter((c) => c.assignmentId === undefined).map((c) => ({ taskId: c.taskId, orderId: c.orderId })),
      riders: [{ riderId: 'rider-awa', displayName: 'Awa', certified: true, assignable: enCourse.length === 0 }],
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
    if (c.tenu === true) return { status: 409, json: { ok: false, reason: 'custody_begun', orderIds: [c.orderId] } };
    courses.splice(courses.indexOf(c), 1);
    return { status: 200, json: { ok: true, status: 'retire', removed: {} } };
  };
  return { courses, board, retirer, retraits };
}

async function brancher(page: import('@playwright/test').Page, m: ReturnType<typeof monde>): Promise<void> {
  await page.route(`**${BASE}/**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.slice(BASE.length);
    if (request.headers()['authorization'] !== `Bearer ${KEY}`) {
      await route.fulfill({ status: 401, json: { error: 'unauthorized' } });
      return;
    }
    if (path === '/ops/riders') return route.fulfill({ json: { ok: true, riders: [{ riderId: 'rider-awa', displayName: 'Awa', certified: true }] } });
    if (path === '/ops/rider-codes') return route.fulfill({ json: { ok: true, codes: [] } });
    if (path === '/ops/board') return route.fulfill({ json: { ok: true, board: m.board() } });
    if (path === '/ops/order/retirer' && request.method() === 'POST') {
      const answer = m.retirer(request.postDataJSON() as Json);
      return route.fulfill({ status: answer.status, json: answer.json });
    }
    return route.fulfill({ status: 404, json: { ok: false, reason: 'not_found' } });
  });
  await page.goto('/');
  await page.locator('.codes-key').fill(KEY);
  await page.locator('button.codes-key-open').click();
}

function ligne(page: import('@playwright/test').Page, orderId: string) {
  return page.locator('.courses-desk .courses-row').filter({ has: page.locator('.courses-row-order', { hasText: orderId }) });
}

const GARDE = 'La preuve de garde reste. Si le coursier a déjà le colis, la course reste avec lui : Séra ne la retire pas.';
const COMMENCEE =
  'Le coursier a déjà pris le colis chez le vendeur, la course reste donc avec lui. Si la cliente refuse le colis, il le ramène au vendeur. ' +
  'Si la livraison est manquée, elle revient ici, dans « Prochain passage à fixer ». Si le colis est perdu, déclarez-le dans Boutik+, Opérations, « Colis perdu en route ».';

test('the confirmation says, before anything is sent, that a course whose parcel the rider holds stays with him — and « Non » sends nothing', async ({ page }) => {
  const m = monde();
  await brancher(page, m);
  const desk = page.locator('.courses-desk');
  await expect(desk.locator('.courses-row')).toHaveCount(2);

  await ligne(page, 'ord-annule-tenu').locator('button.courses-retirer').click();
  const card = desk.locator('.courses-confirme');
  await expect(card).toContainText('ord-annule-tenu');
  await expect(card.locator('.courses-confirme-ligne').filter({ hasText: 'La preuve de garde reste.' })).toHaveText(GARDE);
  await expect(card).not.toContainText('reprenez la course avant de la retirer');
  await expect(card.locator('button.courses-confirmer')).toBeEnabled();
  expect(m.retraits).toHaveLength(0);

  await card.locator('button.courses-annuler').click();
  await expect(desk.locator('.courses-confirme')).toHaveCount(0);
  expect(m.retraits).toHaveLength(0);
  await expect(desk.locator('.courses-row')).toHaveCount(2);
});

test('« Retirer » on a cancelled course whose parcel Awa already holds: refused, the row stays hers and says where each ending goes; the desk goes on and clears the course nobody carries', async ({ page }) => {
  const m = monde();
  await brancher(page, m);
  const desk = page.locator('.courses-desk');

  const row = ligne(page, 'ord-annule-tenu');
  await row.locator('button.courses-retirer').click();
  await desk.locator('button.courses-confirmer').click();

  await expect.poll(() => m.retraits.map((a) => a['orderId'])).toEqual(['ord-annule-tenu']);
  await expect(row).toHaveCount(1);
  await expect(row.locator('.courses-notice')).toHaveText("Cette course n'a pas pu être retirée.");
  await expect(row.locator('.courses-notice + .courses-notice-aide')).toHaveText(COMMENCEE);
  await expect(row.locator('.courses-row-etat')).toContainText('Awa');
  await expect(desk.locator('.courses-row')).toHaveCount(2);
  await expect(page.getByRole('heading', { name: 'Courses du tableau' })).toBeVisible();

  // The next step: the course nobody carries leaves, and the refused one is still there, its lever usable.
  await ligne(page, 'ord-annule-libre').locator('button.courses-retirer').click();
  await desk.locator('button.courses-confirmer').click();
  await expect(ligne(page, 'ord-annule-libre')).toHaveCount(0);
  expect(m.retraits.map((a) => a['orderId'])).toEqual(['ord-annule-tenu', 'ord-annule-libre']);
  await expect(desk.locator('.courses-row')).toHaveCount(1);
  await expect(ligne(page, 'ord-annule-tenu').locator('button.courses-retirer')).toBeEnabled();
});
