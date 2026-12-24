import { expect, test, type Locator, type Page } from '@playwright/test';

/**
 * ═══ « Lu à HH:MM », and the live desks read again when the window comes back, DRIVEN in a real browser ═══
 *
 * The founder leaves the console open behind other windows. When he comes back
 * each desk must say how old its list is, and the desks that follow the board
 * must not show him an hour-old list as if it were now:
 *   · the five live desks and the codes desk each say « Lu à HH:MM » — the time
 *     of their last read that SUCCEEDED, in Ouagadougou time (UTC); a read that
 *     fails never moves it;
 *   · when the window comes back to the front (the window focused again, or the
 *     tab shown again) the five live desks read again — at most once a minute,
 *     and never a desk he is typing in;
 *   · nothing reads in the background: only his return does;
 *   · a desk with an act on the wire is not read under it — the act's own
 *     read follows it, as its « Relire » waits for it;
 *   · the codes desk never reads by itself (its register form keeps no draft);
 *     « Relire » stays the way.
 *
 * The REAL built page (logistics base a same-origin path); only the wire is
 * answered here, in the shapes the logistics doors answer — `GET /ops/board`,
 * `GET /ops/flotte`, `GET /ops/riders`, `GET /ops/rider-codes`,
 * `POST /ops/rider-code/revoke`, `POST /ops/flotte/moto`
 * (`{ ok, status: 'declaree', moto }`), and a 503 while the service is down.
 * Every GET that reaches the wire is counted, door by door: a read is believed
 * when it LEFT the page, never because a line changed. The window's return is
 * the browser's own two events, dispatched on the page; the clock is the
 * page's, moved by the test.
 *
 * The four questions: did the tree survive · is « Relire » present AND
 * pressable AND wired · does a read that fires by itself and fails leave a way
 * out (the desk says so, keeps its last good time, « Relire » reads again) ·
 * does he reach the next step (a fresh list, with its time).
 *
 * ⚠ BOUND: nothing here claims anything about appearance. The stand-in answers
 * fixed empty lists, plus the motos declared through it, and proves nothing
 * about what the Worker holds — that is proven in the logistics service's own
 * tests.
 */

const BASE = '/sera-logistique';
const KEY = 'la-cle-du-fondateur';
const T0 = Date.parse('2026-12-21T09:00:00.000Z');

// His machine is in Ouagadougou, whose time is UTC — whatever box runs this.
test.use({ timezoneId: 'Africa/Ouagadougou' });

const PLATEAU_VIDE = { queued: [], riders: [], assignments: [], aReprogrammer: [], enDeuxiemePassage: [], manifestes: {}, finDeService: {} };
const LIVRE_VIDE = {
  ok: true,
  motos: [],
  entries: [],
  shifts: [],
  coursesCount: 0,
  hypotheses: null,
  utilisation: { windowDays: 14, livrees: 0, retournees: 0, motosActives: 0, livraisonsParMotoParJour: null, tauxEchec: null, parMoto: [] },
  documentsDus: [],
};

/** The four desks that read the board, and the five live desks with the fleet book. */
const PLATEAU = ['.manifeste-desk', '.reprog-desk', '.remise-desk', '.courses-desk'] as const;
const VIVANTS = [...PLATEAU, '.flotte-desk'] as const;

interface Fil {
  /** GETs that reached the wire, by door. */
  readonly lus: Record<string, number>;
  /** Doors answering 503, as a service that is down. */
  readonly enPanne: Set<string>;
  codeActif: boolean;
  /** The fleet book's motos: a declared one is there on the next read. */
  readonly motos: Record<string, unknown>[];
  /** Declarations that reached the wire; while `tenir`, each waits for `relacher()`. */
  declarations: number;
  tenir: boolean;
  relacher: () => void;
}

async function brancher(page: Page): Promise<Fil> {
  const fil: Fil = { lus: {}, enPanne: new Set(), codeActif: true, motos: [], declarations: 0, tenir: false, relacher: () => {} };
  await page.route(`**${BASE}/**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.slice(BASE.length);
    if (request.headers()['authorization'] !== `Bearer ${KEY}`) return route.fulfill({ status: 401, json: { error: 'unauthorized' } });
    if (request.method() === 'GET') fil.lus[path] = (fil.lus[path] ?? 0) + 1;
    if (fil.enPanne.has(path)) return route.fulfill({ status: 503, json: { ok: false, reason: 'unavailable' } });
    if (path === '/ops/riders' && request.method() === 'GET') {
      return route.fulfill({ json: { ok: true, riders: [{ riderId: 'rider-issa', displayName: 'Issa', certified: true }] } });
    }
    if (path === '/ops/rider-codes') {
      return route.fulfill({ json: { ok: true, codes: fil.codeActif ? [{ riderId: 'rider-issa', mintedAt: '2026-12-01T08:00:00.000Z', revelable: true }] : [] } });
    }
    if (path === '/ops/rider-code/revoke' && request.method() === 'POST') {
      fil.codeActif = false;
      return route.fulfill({ json: { ok: true, status: 'revoked' } });
    }
    if (path === '/ops/board') return route.fulfill({ json: { ok: true, board: PLATEAU_VIDE } });
    if (path === '/ops/flotte') return route.fulfill({ json: { ...LIVRE_VIDE, motos: fil.motos } });
    if (path === '/ops/flotte/moto' && request.method() === 'POST') {
      const body = request.postDataJSON() as Record<string, unknown>;
      fil.declarations += 1;
      if (fil.tenir) await new Promise<void>((resolve) => { fil.relacher = resolve; });
      const moto = { vehicleId: 'moto-1', label: body['label'], fleetTranche: body['fleetTranche'], status: 'active', odometerKm: 0, docs: [], checkedOutBy: null };
      fil.motos.push(moto);
      return route.fulfill({ json: { ok: true, status: 'declaree', moto } });
    }
    return route.fulfill({ status: 404, json: { ok: false, reason: 'not_found' } });
  });
  return fil;
}

const lus = (fil: Fil) => ({
  plateau: fil.lus['/ops/board'] ?? 0,
  flotte: fil.lus['/ops/flotte'] ?? 0,
  coursiers: fil.lus['/ops/riders'] ?? 0,
  codes: fil.lus['/ops/rider-codes'] ?? 0,
});

/** The page opens a minute before nine, the clock stops at nine, he gives his
 *  key: every desk reads once (the next-passage desk reads the board twice). */
async function ouvrir(page: Page, fil: Fil): Promise<void> {
  await page.clock.install({ time: T0 - 60_000 });
  await page.goto('/');
  await page.clock.pauseAt(T0);
  await page.locator('.codes-key').fill(KEY);
  await page.locator('button.codes-key-open').click();
  await expect.poll(() => lus(fil)).toEqual({ plateau: 5, flotte: 1, coursiers: 1, codes: 1 });
  await expect(page.locator('.courses-desk')).toContainText('Aucune course sur le tableau.');
  await expect(page.locator('.reprog-desk')).toContainText('Aucun passage à fixer.');
  await expect(page.locator('.remise-desk')).toContainText('Aucun code bloqué.');
  await expect(page.locator('.manifeste-desk')).toContainText('Aucun coursier en course pour le moment.');
  await expect(page.locator('.flotte-desk')).toContainText('Aucune moto déclarée.');
  await expect(page.locator('.codes-desk .codes-row')).toHaveCount(1);
}

/** The window comes back to the front, as the browser says it: `visible` is
 *  the tab shown again, `focus` the window brought back from behind another;
 *  a real return often fires both. */
async function retour(page: Page, evenements: readonly ('visible' | 'focus')[]): Promise<void> {
  await page.evaluate((evs) => {
    for (const ev of evs) {
      if (ev === 'visible') document.dispatchEvent(new Event('visibilitychange'));
      else window.dispatchEvent(new FocusEvent('focus'));
    }
  }, evenements);
}

/** The tab goes behind another — hidden, as the browser says it… */
async function cacher(page: Page): Promise<void> {
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

/** …and is shown again: the browser's own answer comes back. */
async function montrer(page: Page): Promise<void> {
  await page.evaluate(() => {
    const doc = document as unknown as Record<string, unknown>;
    delete doc['visibilityState'];
    delete doc['hidden'];
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

const luA = (page: Page, desk: string): Locator => page.locator(desk).getByText(/^Lu à /);

async function lusA(page: Page, desks: readonly string[], hhmm: string): Promise<void> {
  for (const desk of desks) await expect(luA(page, desk), `${desk} says when it last read`).toHaveText([`Lu à ${hhmm}`]);
}

test('the window comes back: each live desk reads again ONCE — not within the minute, not in the background, by either event, not when the tab goes behind — and the codes desk never by itself', async ({ page }) => {
  const fil = await brancher(page);
  await ouvrir(page, fil);
  expect(await page.evaluate(() => document.visibilityState)).toBe('visible');

  // 09:00:59 — back within the minute: nothing reads.
  await page.clock.fastForward(59_000);
  await retour(page, ['visible', 'focus']);
  // 09:02:00 — the window brought back from behind another: each live desk reads once.
  await page.clock.fastForward(61_000);
  await retour(page, ['focus']);
  await expect
    .poll(() => lus(fil), 'the return read each live desk once — the early return and the clock alone read nothing')
    .toEqual({ plateau: 10, flotte: 2, coursiers: 1, codes: 1 });
  await lusA(page, VIVANTS, '09:02');
  await expect(luA(page, '.codes-desk'), 'the codes desk never reads by itself').toHaveText(['Lu à 09:00']);
  expect(lus(fil)).toEqual({ plateau: 10, flotte: 2, coursiers: 1, codes: 1 });

  // 09:03:05 — the tab goes behind another: nothing reads.
  await page.clock.fastForward(65_000);
  await cacher(page);
  // 09:04:10 — the tab shown again: each live desk reads once.
  await page.clock.fastForward(65_000);
  await montrer(page);
  await expect
    .poll(() => lus(fil), 'shown again reads each live desk once; going behind read nothing')
    .toEqual({ plateau: 15, flotte: 3, coursiers: 1, codes: 1 });
  await lusA(page, VIVANTS, '09:04');
  // Once every desk shows 09:04 all reads have landed, so a count that only passed through 15 is caught here.
  expect(lus(fil), 'going behind read nothing').toEqual({ plateau: 15, flotte: 3, coursiers: 1, codes: 1 });

  // 09:05:15 — a real return fires both events: still one read per desk.
  await page.clock.fastForward(65_000);
  await retour(page, ['visible', 'focus']);
  await expect.poll(() => lus(fil)).toEqual({ plateau: 20, flotte: 4, coursiers: 1, codes: 1 });
  await lusA(page, VIVANTS, '09:05');
  expect(lus(fil), 'two events, one read').toEqual({ plateau: 20, flotte: 4, coursiers: 1, codes: 1 });
  await expect(luA(page, '.codes-desk')).toHaveText(['Lu à 09:00']);
  // The tree survived.
  await expect(page.getByRole('heading', { name: 'Codes coursiers' })).toBeVisible();
});

test('« Lu à » says when each desk last read; a read that fails never moves it, and « Relire » brings the list and its time back', async ({ page }) => {
  const fil = await brancher(page);
  await ouvrir(page, fil);
  await lusA(page, [...VIVANTS, '.codes-desk'], '09:00');

  // 09:01:01 — the service is down when he comes back: each live desk tries, and says it failed…
  await page.clock.fastForward(61_000);
  fil.enPanne.add('/ops/board').add('/ops/flotte');
  await retour(page, ['visible', 'focus']);
  await expect.poll(() => lus(fil)).toEqual({ plateau: 10, flotte: 2, coursiers: 1, codes: 1 });
  for (const desk of PLATEAU) await expect(page.locator(desk)).toContainText("Le tableau n'a pas répondu.");
  await expect(page.locator('.flotte-desk')).toContainText("Le registre de flotte n'a pas répondu.");
  // …keeps the time of its last GOOD read…
  await lusA(page, [...VIVANTS, '.codes-desk'], '09:00');
  // …and keeps its way out on the desk: the read fired by itself, so « Relire » is how he asks again.
  for (const desk of VIVANTS) {
    await expect(page.locator(desk).getByRole('button', { name: /^Relire/ }), `${desk} keeps « Relire » when its read failed`).toBeEnabled();
  }

  // The service is back: « Relire » reads that one desk, and only its time moves.
  fil.enPanne.clear();
  await page.locator('.courses-desk').getByRole('button', { name: 'Relire le tableau' }).click();
  await expect(page.locator('.courses-desk')).toContainText('Aucune course sur le tableau.');
  await expect(luA(page, '.courses-desk')).toHaveText(['Lu à 09:01']);
  await lusA(page, ['.manifeste-desk', '.reprog-desk', '.remise-desk', '.flotte-desk', '.codes-desk'], '09:00');
  expect(lus(fil)).toEqual({ plateau: 11, flotte: 2, coursiers: 1, codes: 1 });

  // The fleet desk the same way: its « Relire » reads the book, and its time moves.
  await page.locator('.flotte-desk').getByRole('button', { name: 'Relire' }).click();
  await expect(page.locator('.flotte-desk')).toContainText('Aucune moto déclarée.');
  await expect(luA(page, '.flotte-desk')).toHaveText(['Lu à 09:01']);
  expect(lus(fil)).toEqual({ plateau: 11, flotte: 3, coursiers: 1, codes: 1 });
});

test('a desk with an act on the wire is left alone when the window comes back; the act’s own read follows it', async ({ page }) => {
  const fil = await brancher(page);
  await ouvrir(page, fil);
  const flotte = page.locator('.flotte-desk');

  // 09:00:50 — he declares a moto, and the declaration is held on the wire.
  // The port gives up on a call after 15 s, so the clock moves less than that
  // while it is held: past it, the act would have ended on its own.
  await page.clock.fastForward(50_000);
  fil.tenir = true;
  await flotte.locator('.flotte-label').fill('Moto A');
  await flotte.getByRole('button', { name: 'Déclarer' }).click();
  await expect.poll(() => fil.declarations).toBe(1);
  await page.locator('h1').click();
  await expect(flotte.locator('.flotte-label')).not.toBeFocused();

  // 09:01:01 — he comes back while it is still on the wire: the four board
  // desks read again; the fleet desk, whose act has not answered, does not.
  await page.clock.fastForward(11_000);
  await expect(flotte.getByRole('button', { name: 'Déclarer' }), 'the declaration is still on the wire').toBeDisabled();
  await retour(page, ['visible', 'focus']);
  await expect.poll(() => lus(fil).plateau).toBe(10);
  await lusA(page, PLATEAU, '09:01');
  await expect(luA(page, '.flotte-desk'), 'its act is still on the wire').toHaveText(['Lu à 09:00']);
  expect(lus(fil).flotte, 'a desk is never read under its own act').toBe(1);
  await expect(flotte.getByRole('button', { name: 'Déclarer' }), 'and the act is still on the wire').toBeDisabled();

  // The act answers: its own read follows, once, and the moto is on the desk.
  fil.relacher();
  await expect(flotte).toContainText('Moto déclarée.');
  await expect.poll(() => lus(fil).flotte).toBe(2);
  await expect(luA(page, '.flotte-desk')).toHaveText(['Lu à 09:01']);
  await expect(flotte.locator('.flotte-moto-label')).toHaveText(['Moto A']);
  // The tree survived.
  await expect(page.getByRole('heading', { name: 'Codes coursiers' })).toBeVisible();
});

test('a desk he is typing in is left alone when the window comes back — his words stay — and reads once he has left the field', async ({ page }) => {
  const fil = await brancher(page);
  await ouvrir(page, fil);
  const champ = page.locator('.flotte-desk .flotte-label');
  await champ.fill('Moto A');
  await expect(champ).toBeFocused();

  // 09:01:01 — he comes back with the cursor still in the fleet desk's field.
  await page.clock.fastForward(61_000);
  await retour(page, ['visible', 'focus']);
  await expect
    .poll(() => lus(fil), 'the four board desks read again; the fleet desk under his fingers does not')
    .toEqual({ plateau: 10, flotte: 1, coursiers: 1, codes: 1 });
  await lusA(page, PLATEAU, '09:01');
  await expect(luA(page, '.flotte-desk')).toHaveText(['Lu à 09:00']);
  expect(lus(fil).flotte).toBe(1);
  await expect(champ).toHaveValue('Moto A');
  await expect(champ).toBeFocused();

  // He leaves the field: the next return reads the fleet desk, and his words survive it.
  await page.locator('h1').click();
  await expect(champ).not.toBeFocused();
  await retour(page, ['visible', 'focus']);
  await expect.poll(() => lus(fil)).toEqual({ plateau: 10, flotte: 2, coursiers: 1, codes: 1 });
  await expect(luA(page, '.flotte-desk')).toHaveText(['Lu à 09:01']);
  await expect(champ).toHaveValue('Moto A');
});

test('the codes desk says when it last read its list, keeps that time when a read fails, and « Relire » moves it', async ({ page }) => {
  const fil = await brancher(page);
  await ouvrir(page, fil);
  const codes = page.locator('.codes-desk');
  await expect(luA(page, '.codes-desk')).toHaveText(['Lu à 09:00']);

  // 09:02:00 — he takes Issa's code back; the list read after it fails.
  await page.clock.fastForward(120_000);
  fil.enPanne.add('/ops/riders');
  await codes.getByRole('button', { name: 'Retirer le code' }).click();
  // Read, then answered: the question takes no answer in its first second.
  await page.clock.fastForward(1_000);
  await codes.getByRole('button', { name: 'Oui, retirer' }).click();
  await expect(codes.locator('.codes-state')).toHaveText("La liste n'est pas arrivée.");
  expect(lus(fil).coursiers).toBe(2);
  await expect(luA(page, '.codes-desk'), 'a failed read never moves it').toHaveText(['Lu à 09:00']);

  // The service is back: « Relire » reads the list, and its time moves.
  fil.enPanne.clear();
  await codes.getByRole('button', { name: 'Relire' }).click();
  await expect(codes.locator('.codes-row')).toContainText('Pas de code');
  await expect(luA(page, '.codes-desk')).toHaveText(['Lu à 09:02']);
});
