import { expect, test, type Locator } from '@playwright/test';
import { monde, OPS, troisVerrous, verrouLu, type Monde } from '../../../services/logistics-service/test/verrous-reels';

/**
 * ═══ « Codes bloqués », DRIVEN in a real browser, on BOTH real Workers ═══
 *
 * Founder's card (2026-12-02, « Lock it, you unlock »): after five wrong
 * pickup checks, or five wrong key pairs at a return, the check is locked and
 * he unlocks it from this console — beside the buyer's code (2026-11-26,
 * « drop code locks after 5 tries (console unlock) »).
 *
 * The REAL built page (logistics base a same-origin path). The wire is not
 * answered here: every request the page makes is carried, as it is, to the
 * real logistics Worker, whose `CUSTODY` binding reaches the real custody
 * Worker (`services/logistics-service/test/verrous-reels.ts`). The locks are
 * made the way riders make them; whether one was freed is asked of custody's
 * own lock read, never of the page alone. The one thing the wire may do is
 * what a real network does: stay silent once on an unlock (503).
 *
 * The four questions: did the tree survive the tap · is each row's lever
 * present AND pressable AND wired — and does NOTHING leave the desk before he
 * confirms · does a refused act leave a way out (the lever back, the SAME
 * command id) · can he reach the next step (done in his words, the row gone on
 * the board's own re-read, the lock free at custody and the others held).
 *
 * ⚠ BOUND: nothing here claims anything about appearance.
 */

const BASE = '/sera-logistique';

type Json = Record<string, unknown>;

let w: Monde | undefined;
test.afterEach(async () => {
  await w?.fermer();
  w = undefined;
});

interface Genre {
  readonly genre: string;
  readonly intro: string;
  readonly avant: string;
  readonly levier: string;
  readonly question: string;
  readonly refus: string;
  readonly fait: string;
}

const CLIENTE: Genre = {
  genre: 'Code de la cliente',
  intro: 'Cinq mauvais codes ont été tapés. Rien n\'a été remis : le coursier garde le colis.',
  avant: 'Appelez la cliente et le coursier avant de débloquer.',
  levier: 'Débloquer le code',
  question: 'Débloquer ce code ?',
  refus: 'Le code n\'a pas pu être débloqué.',
  fait: 'Code débloqué. Le coursier peut retaper le code.',
};
const RAMASSAGE: Genre = {
  genre: 'Vérification au ramassage',
  intro: 'Cinq essais ont été refusés au ramassage. Le coursier n\'a pas pris le colis : le vendeur le garde.',
  avant: 'Appelez le vendeur et le coursier avant de débloquer.',
  levier: 'Débloquer la vérification',
  question: 'Débloquer cette vérification ?',
  refus: 'La vérification n\'a pas pu être débloquée.',
  fait: 'Vérification débloquée. Le coursier peut l\'envoyer encore.',
};
const RETOUR: Genre = {
  genre: 'Retour chez le vendeur',
  intro: 'Cinq essais ont été refusés au retour. Le coursier garde le colis.',
  avant: 'Appelez le vendeur et le coursier avant de débloquer.',
  levier: 'Débloquer la remise',
  question: 'Débloquer cette remise ?',
  refus: 'La remise n\'a pas pu être débloquée.',
  fait: 'Remise débloquée. Le coursier peut échanger encore les deux codes.',
};

test('each locked kind has its own row and its own words; each lever asks first, a silent custody leaves it usable, and the same command then frees that lock alone — asked of custody', async ({ page }) => {
  test.setTimeout(240_000);
  w = await monde();
  const m = w;
  const v = await troisVerrous(m, 'vw');
  const { X, Y } = v.colis;
  const { R } = v.retour;

  const unlocks: Json[] = [];
  await page.route(`**${BASE}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.slice(BASE.length);
    const headers = request.headers();
    const body = request.postData();
    if (path === '/ops/remise/debloquer' && request.method() === 'POST') unlocks.push(JSON.parse(body ?? '{}') as Json);
    const res = await m.logistics.dispatchFetch(`http://logistics${path}${url.search}`, {
      method: request.method(),
      headers: {
        ...(headers['authorization'] !== undefined ? { Authorization: headers['authorization'] } : {}),
        ...(headers['content-type'] !== undefined ? { 'Content-Type': headers['content-type'] } : {}),
      },
      ...(body !== null && request.method() !== 'GET' ? { body } : {}),
    });
    await route.fulfill({ status: res.status, headers: { 'content-type': res.headers.get('content-type') ?? 'application/json' }, body: await res.text() });
  });

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Codes bloqués' })).toBeVisible();
  await page.locator('.codes-key').fill(OPS);
  await page.locator('button.codes-key-open').click();

  const desk = page.locator('.remise-desk');
  const rows = desk.locator('.remise-row');
  await expect(rows).toHaveCount(3);
  // The buyer's code first, as today; then each new lock, in board order.
  await expect(rows.nth(0)).toContainText(CLIENTE.genre);
  await expect(rows.nth(1)).toContainText(RAMASSAGE.genre);
  await expect(rows.nth(2)).toContainText(RETOUR.genre);

  const ligne = (g: Genre): Locator => rows.filter({ hasText: g.genre });
  for (const [g, rider, orderId, autres] of [
    [CLIENTE, 'Boss vwc', Y, [X, R]],
    [RAMASSAGE, 'Boss vwc', X, [Y, R]],
    [RETOUR, 'Boss vwr', R, [X, Y]],
  ] as const) {
    const row = ligne(g);
    await expect(row).toContainText(rider);
    await expect(row).toContainText(orderId);
    for (const autre of autres) await expect(row).not.toContainText(autre);
    await expect(row).toContainText(g.intro);
    await expect(row).toContainText(g.avant);
    await expect(row.locator('.remise-row-depuis')).toContainText('Bloqué depuis');
    await expect(row.locator('button.remise-debloquer')).toHaveText(g.levier);
    await expect(row.locator('button.remise-debloquer')).toBeEnabled();
  }

  /** One row, walked: ask, cancel, ask, custody silent once, then the same command lands. */
  async function debloquer(g: Genre, orderId: string, lock: string | undefined, restantes: number): Promise<string> {
    const row = ligne(g);
    const avant = unlocks.length;
    await row.locator('button.remise-debloquer').click();
    const card = row.locator('.remise-card');
    await expect(card).toContainText(g.question);
    await expect(desk.locator('.remise-card'), 'only this row asks').toHaveCount(1);
    expect(unlocks).toHaveLength(avant);
    await card.locator('button.remise-annuler').click();
    await expect(desk.locator('.remise-card')).toHaveCount(0);
    expect(unlocks).toHaveLength(avant);

    // Custody silent once: refused in this kind's words, the lever back, the lock held.
    m.muetUneFois.add(orderId);
    await row.locator('button.remise-debloquer').click();
    await row.locator('button.remise-confirmer').click();
    await expect(row.locator('.remise-notice')).toContainText(g.refus);
    await expect(row.locator('.remise-notice')).toContainText('Relisez le tableau, puis réessayez.');
    await expect(row.locator('button.remise-debloquer')).toBeEnabled();
    expect(unlocks).toHaveLength(avant + 1);
    const premier = unlocks[avant]!;
    expect(premier['orderId']).toBe(orderId);
    expect(premier['lock']).toBe(lock);
    expect(Object.keys(premier).sort(), 'the lock is named only for a new kind').toEqual(lock === undefined ? ['command_id', 'orderId'] : ['command_id', 'lock', 'orderId']);
    expect(String(premier['command_id'])).toMatch(new RegExp(`^cmd-console-debloque-${orderId}-`));

    // Confirmed again: the SAME command, done in his words, the row gone on the board's re-read.
    await row.locator('button.remise-debloquer').click();
    await row.locator('button.remise-confirmer').click();
    await expect(desk.locator('.remise-fait').filter({ hasText: g.fait })).toHaveText(`${orderId} — ${g.fait}`);
    await expect(rows).toHaveCount(restantes);
    await expect(ligne(g)).toHaveCount(0);
    expect(unlocks).toHaveLength(avant + 2);
    expect(unlocks[avant + 1]).toEqual(premier);
    return String(premier['command_id']);
  }

  const cmdRamassage = await debloquer(RAMASSAGE, X, 'pickup_check', 2);
  expect(await verrouLu(m, X)).toEqual({ locked: false, pickupCheck: false, returnHandover: false });
  expect(await verrouLu(m, Y), 'the buyer\'s code is not the pickup check').toEqual({ locked: true, pickupCheck: false, returnHandover: false });
  expect(await verrouLu(m, R)).toEqual({ locked: false, pickupCheck: false, returnHandover: true });

  const cmdRetour = await debloquer(RETOUR, R, 'return_handover', 1);
  expect(await verrouLu(m, R)).toEqual({ locked: false, pickupCheck: false, returnHandover: false });
  expect(await verrouLu(m, Y)).toEqual({ locked: true, pickupCheck: false, returnHandover: false });

  const cmdCliente = await debloquer(CLIENTE, Y, undefined, 0);
  expect(await verrouLu(m, Y)).toEqual({ locked: false, pickupCheck: false, returnHandover: false });
  expect(new Set([cmdRamassage, cmdRetour, cmdCliente]).size, 'each row rode its own command').toBe(3);

  // Every kind freed: the desk is empty, each done line stays in its own words.
  await expect(desk).toContainText('Aucun code bloqué.');
  await expect(desk.locator('.remise-fait')).toHaveCount(3);
  // The tree survived every tap.
  await expect(page.getByRole('heading', { name: 'Codes bloqués' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Codes coursiers' })).toBeVisible();

  // The empty desk, read fresh: its honest empty line, and no kind's words.
  await page.reload();
  await page.locator('.codes-key').fill(OPS);
  await page.locator('button.codes-key-open').click();
  await expect(desk.locator('.remise-state')).toHaveText('Aucun code bloqué.');
  await expect(rows).toHaveCount(0);
  for (const g of [CLIENTE, RAMASSAGE, RETOUR]) {
    for (const mot of [g.genre, g.intro, g.avant, g.levier, g.question, g.refus, g.fait]) await expect(desk).not.toContainText(mot);
  }
});
