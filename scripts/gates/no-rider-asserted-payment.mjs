#!/usr/bin/env node
/**
 * ── THIS GATE IS A TRIPWIRE, NOT A PROOF ───────────────────────────────────
 * Read this before trusting it, and before widening it.
 *
 * SE-I11: « A rider MUST NOT accept a screenshot/SMS/verbal/pending as
 * proof ». What HOLDS that rule is the spine's door rule: custody passes to
 * the customer only once `consumeDoorPaidSignal` has accepted a canon,
 * provider-class door signal (`door_payment_not_confirmed` otherwise,
 * `producer_actor_mismatch` for any other actor). What PROVES it is the
 * door-custody-gate (scripts/gates/door-custody-gate.mjs), which drives the
 * REAL spine and exits 2 on a fail-open, and the actor-provenance gate.
 *
 * This file only matches SPELLINGS: a hand-written write of the door state,
 * and the known rider-asserted-payment names. A write it catches:
 * `doorPaymentConfirmed` given a value with `=`, `||=`, `&&=` or `??=`
 * (dotted, bracketed with any quote, or bare; a bare name also when typed
 * `: boolean` first), or with `:` as an object key (plain, quoted, or
 * bracketed with any quote right after `{` or `,`); across a line break. The
 * owning spine module is exempt.
 *
 * DECLARED RESIDUAL — what escapes it, on the record:
 *   · a renamed field: French (`porteReglee`, gates/fixtures/negative/
 *     rider-asserted-payment-v3, kept OFF the board on purpose) or English
 *     (`doorPaid`, the name the rider app's stand-in ledger uses in its walk);
 *   · `Object.defineProperty`, `Reflect.set`, and computed keys
 *     (`spine[key] = true`);
 *   · the short form of a key, `({ ...s, doorPaymentConfirmed })` (catching
 *     it would also catch `const { doorPaymentConfirmed } = s`, a read);
 *   · `|= 1`, and a comment between the name and its `=`;
 *   · a `!` or a cast before the `=` (`s.doorPaymentConfirmed! = true`,
 *     `(s.doorPaymentConfirmed as boolean) = true`);
 *   · the field as the target of an object destructuring assignment
 *     (`({ a: s.doorPaymentConfirmed } = src)`);
 *   · after a keyword (`let`, `const`, `private`, `readonly`), a name typed
 *     with anything but plain `boolean` before its `=`
 *     (`let doorPaymentConfirmed: Boolean = true`,
 *     `let doorPaymentConfirmed: boolean | undefined = true`).
 * FAILS CLOSED: only a type that starts with the lowercase word `boolean` is
 * skipped as a type. After `{`, `,`, `(` or at the start of a line, a key
 * typed anything else (`Boolean`, `true`, an object type `{ … }`) is
 * reported, and so is any bracketed key followed by `:`, even `: boolean`.
 * KNOWN FALSE POSITIVES, none in the repo today: a destructuring rename that
 * is a read (`const { doorPaymentConfirmed: x } = s`, and the same with a
 * bracketed key, `const { ['doorPaymentConfirmed']: x } = s`), a destructuring
 * default that is a read (`const { doorPaymentConfirmed = false } = s`), a
 * bracketed key in a type (`type T = { ['doorPaymentConfirmed']: boolean }`),
 * and a local variable that happens to carry the name. Read the door state
 * through `isDoorPaymentConfirmed()`.
 *
 * Modes:
 *   no args — repo scan of apps, services, packages, the owning module exempt.
 *   <dir>   — scan a fixture dir (the planted spelling must be caught).
 */
import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import { scanForPatterns, countScannedFiles, walkFiles, DEFAULT_ROOTS } from './scan.mjs';

const IDENTIFIER_PATTERNS = [
  { name: 'rider-asserted payment', regex: /rider[_A-Z][a-zA-Z_]*(paid|payment)|mark[_A-Z]?door[_A-Z]?paid|cash[_A-Z]?received|buyer[_A-Z]?paid[_A-Z]?cash|confirm[_A-Z]?payment[_A-Z]?manually/i },
];
const Q = "['\"`]";
const DOOR_STATE_WRITE = new RegExp(
  // `=` form: .name / [ 'name' ] / bare name (a bare name may be typed `: boolean` first), then =, ||=, &&=, ??= (never ==, ===, =>)
  String.raw`(?:(?:\.|\[\s*(${Q}))\s*doorPaymentConfirmed\b\1\s*\]?|(?<![.\w$])doorPaymentConfirmed\b(?:\s*:\s*boolean\b)?)\s*(?:\|\||&&|\?\?)?=(?![=>])` +
  '|' +
  // `:` form: an object KEY (not after `.`, not inside [ ], not a ternary branch), unless typed `boolean`
  String.raw`(?<![.\w$?\[]\s*)(${Q}?)\bdoorPaymentConfirmed\b\2\s*:(?!\s*boolean\b)` +
  '|' +
  // `:` form, bracketed: [ 'name' ] as an object key right after `{` or `,`, whatever follows the `:`
  String.raw`(?<=[{,]\s*)\[\s*(${Q})doorPaymentConfirmed\3\s*\]\s*:`,
  'g',
);
const OWNING = /services[\/\\]custody-service[\/\\](src|dist)[\/\\]custody-spine\.(ts|js|d\.ts)$/;

/** Whole-file match, so a line break between the field and its `=` cannot hide the write. */
function wholeFileHits(roots, regex) {
  const hits = [];
  for (const root of roots) {
    for (const file of walkFiles(root)) {
      const text = readFileSync(file, 'utf8');
      const lines = text.split('\n');
      for (const m of text.matchAll(regex)) {
        const lineNo = text.slice(0, m.index).split('\n').length;
        const span = lines.slice(lineNo - 1, lineNo + (m[0].match(/\n/g)?.length ?? 0));
        hits.push({ file: relative(process.cwd(), file), lineNo, line: span.map((l) => l.trim()).join(' ⏎ '), pattern: 'door state write' });
      }
    }
  }
  return hits;
}

const fixtureDir = process.argv[2];
const roots = fixtureDir ? [fixtureDir] : DEFAULT_ROOTS;
if (countScannedFiles(roots) === 0) { console.error('no scannable files'); process.exit(2); }
const doorHits = wholeFileHits(roots, DOOR_STATE_WRITE);
const hits = [...doorHits, ...scanForPatterns(roots, IDENTIFIER_PATTERNS)].filter((hit) => (fixtureDir ? true : !OWNING.test(hit.file)));
if (fixtureDir) {
  if (hits.length === 0) { console.error('FAIL-OPEN: the planted rider-asserted payment was not caught'); process.exit(2); }
  console.error(`VIOLATION (caught): ${hits.length} rider-asserted payment spelling(s):`);
  for (const hit of hits) console.error(`  ${hit.file}:${hit.lineNo} [${hit.pattern}] ${hit.line}`);
  process.exit(1);
}
if (hits.length > 0) {
  console.error(`no-rider-asserted-payment FAILED — ${hits.length} hit(s):`);
  for (const hit of hits) console.error(`  ${hit.file}:${hit.lineNo} [${hit.pattern}] ${hit.line}`);
  process.exit(1);
}
console.log('OK: no known spelling of a rider-asserted payment found (a tripwire, SE-I11); the proof that only the provider signal opens the door is scripts/gates/door-custody-gate.mjs');
process.exit(0);
