import React from 'react';
import { act, create, type ReactTestRenderer, type ReactTestInstance } from 'react-test-renderer';
import { ENREGISTREMENTS, refusDuSubstitut } from '@platform/recorded-answers';
import { afterEach, expect, vi } from 'vitest';
import { GARDE_MS } from '../src/ui/garde-tape';

/**
 * ═══ RENDU-RÉEL — mount the rider's real screen and USE it ═══
 *
 * FOUNDER RULING (2026-08-10): « Yes go ahead and do it. »
 *
 * ⚠ WHAT THIS IS FOR, IN ONE LINE: everything in this app was proven by
 * reading its source, so a screen that renders and cannot be used was
 * invisible. Three shipped in one day — a throw that blanked the tree, an
 * automatic act with no second chance, and a dep array that would have stopped
 * the seal firing for every rider alive. Each was caught by a person, twice by
 * a verifier, never by the suite.
 *
 * ⚠ AND IT DRIVES THE REAL PORTS. Nothing of the app is stubbed: `App.tsx`,
 * `httpRiderSession`, `httpCustodyActs`, `rider-session`'s bounded parser, the
 * act models and the catalog are all the shipped files. The ONLY thing faked
 * is `globalThis.fetch` — so these tests exercise screen → state → port →
 * wire → parse → screen, which is every layer above the Worker. (The Worker
 * itself is the seam tests' job, in `services/custody-service/test`.)
 *
 * ⚠ WHAT IT MAY NEVER CLAIM: appearance. See the bound stated in
 * `test/doubles/react-native.tsx` — there is no layout and no colour here.
 */

/**
 * ⚠ EVERY ANSWER GIVEN AT A SÉRA BASE IS JUDGED (Execution Contract §3: the
 * mock passes the producer's conformance suite). It must be a form one of
 * Séra's two Workers gave for that door in its own workerd suites — the forms
 * recorded in `@platform/recorded-answers`, which scripts/certifier-reponses.mjs
 * checks against both Workers. The harness's own unrouted 404 is judged too.
 * A walk that heard any other answer fails after it runs, whatever it
 * asserted. ITS BOUND: it proves a stand-in never says what the real door
 * never says (a status, a field, a reason word); not that it picks the answer
 * the real door would pick for that request.
 */
const SERA = ENREGISTREMENTS.filter((p) => p.producteur === 'sera');
let refus: string[] = [];
/** The two bases a wired build reads (`wiredEnv`), read at each call. */
const estSera = (origin: string): boolean =>
  ['EXPO_PUBLIC_SERA_LOGISTICS_BASE', 'EXPO_PUBLIC_SERA_CUSTODY_BASE'].some((k) => {
    const base = process.env[k];
    return base !== undefined && base !== '' && new URL(base).origin === origin;
  });
/** Answers already judged where they were made: never judged twice. */
const jugees = new WeakSet<Response>();
const juger = (url: URL, method: string, status: number, corps: unknown): void => {
  if (!estSera(url.origin)) return;
  const why = refusDuSubstitut(SERA, method, url.pathname, status, corps);
  if (why !== null) refus.push(why);
};
/** What the walk heard at a Séra base that no recording holds — and forget it. */
export function substitutsRefuses(): string[] {
  const r = refus;
  refus = [];
  return r;
}
afterEach(() => {
  const r = substitutsRefuses();
  if (r.length > 0) throw new Error(`a stand-in said what the real door never says:\n  ${r.join('\n  ')}`);
});

/** One scripted answer. `handler` sees the path and the parsed body. */
export type Route = (path: string, body: Record<string, unknown> | null) =>
  | { status: number; json: Record<string, unknown> }
  | null;

export interface Wire {
  /** Every request the app made, in order — the record a test asks « was this
   *  port actually CALLED », which is the question source scans cannot answer. */
  readonly calls: { path: string; method: string; body: Record<string, unknown> | null }[];
}

/**
 * Install a fake `fetch` built from routes. Anything unrouted answers 404 and
 * is RECORDED — an unexpected call is a finding, never a silent pass.
 */
export function wire(routes: readonly Route[]): Wire {
  const calls: Wire['calls'] = [];
  const fake = async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input, 'http://sera.test');
    const path = url.pathname;
    const method = init?.method ?? 'GET';
    const raw = init?.body;
    const body = typeof raw === 'string' ? (JSON.parse(raw) as Record<string, unknown>) : null;
    calls.push({ path, method, body });
    const routed = routes.reduce<ReturnType<Route>>((a, r) => a ?? r(path, body), null);
    const answer = routed ?? { status: 404, json: { error: 'no_route', path } };
    juger(url, method, answer.status, answer.json);
    const res =
      routed === null
        ? new Response(JSON.stringify(answer.json), { status: 404 })
        : new Response(JSON.stringify(answer.json), { status: answer.status, headers: { 'Content-Type': 'application/json' } });
    jugees.add(res);
    return res;
  };
  (globalThis as { fetch: unknown }).fetch = fake;
  return { calls };
}

/** The env a WIRED build reads. Set BEFORE importing App (see `mountRider`). */
export function wiredEnv(): void {
  process.env['EXPO_PUBLIC_SERA_LOGISTICS_BASE'] = 'http://logistics.test';
  process.env['EXPO_PUBLIC_SERA_CUSTODY_BASE'] = 'http://custody.test';
  // The repère row only renders when a media base can turn the ref into a URL.
  process.env['EXPO_PUBLIC_SERA_MEDIA_BASE'] = 'http://media.test';
}

export interface Screen {
  readonly tree: ReactTestRenderer;
  /** Every string the rider can currently read, in render order. */
  texts(): string[];
  /** Does the screen currently show this sentence? */
  shows(fragment: string): boolean;
  /** Press the control whose label is exactly this. Throws — loudly, naming
   *  what IS on screen — when nothing carries it, because « the button is not
   *  there » and « the button did nothing » must never look the same.
   *  A button that has just arrived is given its second first, as a person
   *  who reads the screen gives it (SECOND-TAP-1). */
  press(label: string, nth?: number): Promise<void>;
  /** The second tap of one gesture: it comes at once and does not look. False
   *  when it fell on nothing — no such control, or one that does not answer
   *  yet. */
  tapeAveugle(label: string): Promise<boolean>;
  /** Is a control with this label present AND enabled? One in its first second
   *  is: it is offered, and `press` proves that it then answers. */
  canPress(label: string): boolean;
  /**
   * Type into the ONE field on screen. When several are present, `match` picks
   * by placeholder or accessibility label — and an ambiguous call THROWS
   * rather than choosing, because a test that silently types into the wrong
   * field is worse than one that fails.
   */
  type(value: string, match?: string): Promise<void>;
  /** Let queued promises and effects settle. */
  settle(): Promise<void>;
  /**
   * Advance the `/rider/moi` clock. A wired build re-asks logistics every 20 s
   * (`MOI_POLL_MS`), and that poll is how the supplier's confirmation reaches
   * the rider's phone — so « the supplier confirmed while I stood there » is
   * only testable by moving this clock. Requires `vi.useFakeTimers()` before
   * the mount.
   */
  poll(times?: number): Promise<void>;
  /**
   * Press Android's Back. Returns how many listeners it reached and whether
   * the app kept it (`handled: false` = the phone would leave the app). It
   * reaches the SAME double the mounted app subscribed to (loaded after the
   * mount, past `vi.resetModules()`); a walk asserts `reached` before it
   * believes anything else.
   */
  back(): Promise<{ reached: number; handled: boolean }>;
  unmount(): void;
}

const textOf = (node: ReactTestInstance): string => {
  const out: string[] = [];
  const walk = (children: readonly (ReactTestInstance | string)[]): void => {
    for (const c of children) {
      if (typeof c === 'string') out.push(c);
      else walk(c.children);
    }
  };
  walk(node.children);
  return out.join('');
};

/**
 * Mount the real App. `App.tsx` reads its bases at module scope, so the env
 * must be set before the dynamic import — which is why this is async and why
 * the module registry is reset per mount.
 */
export async function mountRider(): Promise<Screen> {
  // React 19 wants this flag before any act(); without it every mount warns
  // « not configured to support act(...) » and effects can flush unpredictably.
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // Every answer the app hears is judged, whoever made it — a walk's own
  // wrapper (a 401 on a dead code) as much as `wire`'s routes. The app takes
  // `globalThis.fetch` when it builds each port, at or after this mount.
  const dessous = globalThis.fetch as ((input: string, init?: RequestInit) => Promise<Response>) | undefined;
  if (typeof dessous === 'function') {
    (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit): Promise<Response> => {
      const res = await dessous(input, init);
      if (!jugees.has(res)) {
        jugees.add(res);
        const url = new URL(input, 'http://sera.test');
        if (estSera(url.origin)) {
          const texte = await res.clone().text();
          let corps: unknown = texte;
          try {
            corps = JSON.parse(texte);
          } catch {
            // a body that is not JSON is judged as the text it is
          }
          juger(url, init?.method ?? 'GET', res.status, corps);
        }
      }
      return res;
    };
  }
  const { default: App } = (await import('../App')) as { default: React.FC };
  const { __pressBack } = await import('./doubles/react-native');
  let tree!: ReactTestRenderer;
  await act(async () => {
    // A host ref is an IDENTITY token (the element's name and the props the app
    // gave it) so a walk can say WHICH element the app pointed a screen reader
    // at — never a size, a place or a native method. The scroll view keeps no
    // token: the app calls native scrolling on it, which is not here.
    tree = create(React.createElement(App), {
      createNodeMock: (el: React.ReactElement) => (el.type === 'ScrollView' ? null : { hote: el.type, props: el.props }),
    });
  });

  const settle = async (): Promise<void> => {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  };

  /**
   * ⚠ A CONTROL IS ANYTHING WITH AN `onPress`, not just a `Pressable`. The
   * checklist's « Oui »/« Non » are `<Text onPress accessibilityRole="button">`
   * — a real and legitimate RN pattern, and one this harness was blind to on
   * its first cut, which would have made « the rider can answer the checks »
   * unprovable while looking fine.
   */
  /** Anything the app rendered that carries text — the pool a rider looks at. */
  const textNodes = (): ReactTestInstance[] =>
    tree.root.findAll((n) => typeof n.type === 'string' && textOf(n) !== '', { deep: true });

  /**
   * ⚠ UNPRESSABLE IS NOT PRESSABLE. `pointerEvents="none"` is a NATIVE prop,
   * not layout, and it is a real way a control renders while no thumb can
   * reach it — so the harness honours it even though it honours nothing about
   * appearance. (Layout-based unreachability — `display:'none'`, zero height —
   * remains outside this harness by its stated bound; the double has no
   * layout to consult.)
   */
  const unreachable = (n: ReactTestInstance, saufLui = false): boolean => {
    let cur: ReactTestInstance | null = n;
    while (cur !== null) {
      // The host element is what the phone draws: a component above it only hands the prop down.
      if (typeof cur.type === 'string' && cur.props['pointerEvents'] === 'none' && !(saufLui && cur === n)) return true;
      cur = (cur.parent as ReactTestInstance | null) ?? null;
    }
    return false;
  };

  /** Every control carrying this label, in render order. `nth` exists because
   *  the checklist asks three questions and each offers « Oui » — pressing the
   *  first one three times answers one question and silently leaves two
   *  unanswered, which is exactly the kind of false green this file exists to
   *  stop. */
  /** Everything CARRYING the label, innermost-first. Innermost wins: a card
   *  that wraps a button also contains its text, and pressing the wrapper is
   *  not what a rider's thumb does. Render order is preserved so `nth` still
   *  means « the third one down the screen ». */
  const innermost = (hits: ReactTestInstance[]): ReactTestInstance[] =>
    hits.filter((h) => !hits.some((other) => other !== h && h.findAll((n) => n === other).length > 0));

  /** Any node carrying the label, pressable or not — used ONLY to tell
   *  « not on screen » apart from « on screen and dead ». */
  const allWithText = (label: string): ReactTestInstance[] =>
    innermost(textNodes().filter((p) => textOf(p).includes(label)));

  /**
   * The CONTROLS carrying the label. Innermost is computed WITHIN the pressable
   * set, not across every text node — a `<Pressable onPress>` wrapping a
   * `<Text>` is the normal shape of a button, and taking the innermost node
   * overall would find the Text, which has no handler, and report every button
   * in the app as dead.
   */
  const allByLabel = (label: string): ReactTestInstance[] =>
    innermost(textNodes().filter(
      (p) => typeof p.props['onPress'] === 'function' && textOf(p).includes(label),
    ));
  const findByLabel = (label: string, nth = 0): ReactTestInstance | null =>
    allByLabel(label)[nth] ?? null;

  /** SECOND-TAP-1 — the pause sits on the button itself; nothing else in this
   *  app puts `pointerEvents` on a control (`ui-kit.test.ts` pins it). */
  const enPause = (n: ReactTestInstance): boolean => n.props['pointerEvents'] === 'none';
  const laisserPoser = (): Promise<void> =>
    act(async () => {
      const passe = new Promise<void>((r) => { setTimeout(r, GARDE_MS); });
      // A walk may hold the clock, or not: whichever `setTimeout` it left in
      // place is the one the app used too.
      if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(GARDE_MS);
      await passe;
    });

  const screen: Screen = {
    tree,
    texts: () => tree.root.findAllByType('Text' as never).map(textOf).filter((t) => t !== ''),
    shows: (fragment) => screen.texts().some((t) => t.includes(fragment)),
    canPress: (label) => {
      const p = findByLabel(label);
      return p !== null && p.props['disabled'] !== true && !unreachable(p, enPause(p));
    },
    tapeAveugle: async (label) => {
      const p = findByLabel(label);
      if (p === null || p.props['disabled'] === true || unreachable(p)) return false;
      await act(async () => {
        (p.props['onPress'] as () => void)();
        await Promise.resolve();
      });
      await settle();
      return true;
    },
    press: async (label, nth) => {
      const vise = findByLabel(label, nth ?? 0);
      if (vise !== null && enPause(vise)) await laisserPoser();
      const controls = allByLabel(label);
      if (controls.length === 0) {
        // ⚠ RENDERED BUT NOT PRESSABLE is its own diagnosis, and it is the
        // whole thesis of this harness: « the button is not there » and « the
        // button does nothing » must never look the same.
        const inert = allWithText(label);
        throw new Error(
          inert.length > 0
            ? `« ${label} » is ON SCREEN but has NO onPress — a dead control is exactly what this harness exists to catch`
            : `no control labelled « ${label} ». On screen: ${JSON.stringify(screen.texts())}`,
        );
      }
      /**
       * ⚠ AMBIGUITY IS REFUSED, the same way `type()` refuses it. Pressing the
       * first of several same-labelled controls silently is how a test passes
       * having pressed the wrong thing — a verifier proved it by planting a
       * decoy « Réessayer plus tard » beside the real retry.
       */
      if (nth === undefined && controls.length > 1) {
        throw new Error(
          `« ${label} » matches ${controls.length} controls — pass an index (the checklist asks three questions and each offers « Oui »)`,
        );
      }
      const p = controls[nth ?? 0];
      if (p === undefined) {
        throw new Error(`« ${label} » has ${controls.length} control(s); asked for #${String(nth)}`);
      }
      if (unreachable(p)) {
        throw new Error(`« ${label} » is rendered but unreachable (pointerEvents="none")`);
      }
      expect(p.props['disabled'], `« ${label} » is on screen but disabled`).not.toBe(true);
      const onPress = p.props['onPress'] as (() => void) | undefined;
      if (typeof onPress !== 'function') {
        throw new Error(`« ${label} » has NO onPress — a dead control is what this harness exists to catch`);
      }
      await act(async () => {
        onPress();
        await Promise.resolve();
      });
      await settle();
    },
    type: async (value, match) => {
      const all = tree.root.findAllByType('TextInput' as never);
      const describe = (i: (typeof all)[number]): string =>
        `${String(i.props['placeholder'] ?? '')} / ${String(i.props['accessibilityLabel'] ?? '')}`;
      const candidates = match === undefined
        ? all
        : all.filter((i) => describe(i).includes(match));
      if (candidates.length === 0) {
        throw new Error(
          `no field${match === undefined ? '' : ` matching « ${match} »`}. Fields: ${JSON.stringify(all.map(describe))}`,
        );
      }
      if (candidates.length > 1) {
        throw new Error(`« ${match ?? '(any)'} » is ambiguous: ${JSON.stringify(candidates.map(describe))}`);
      }
      const input = candidates[0]!;
      const onChangeText = input.props['onChangeText'] as ((v: string) => void) | undefined;
      if (typeof onChangeText !== 'function') throw new Error(`${describe(input)} does not accept typing`);
      await act(async () => {
        onChangeText(value);
      });
    },
    settle,
    poll: async (times = 1) => {
      for (let i = 0; i < times; i += 1) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(20_000);
        });
        await settle();
      }
    },
    back: async () => {
      let answer = { reached: 0, handled: false };
      await act(async () => {
        answer = __pressBack();
      });
      await settle();
      return answer;
    },
    unmount: () => {
      act(() => {
        tree.unmount();
      });
    },
  };
  return screen;
}
