#!/usr/bin/env node
// CI gate: one-assignment-authority (SE-I01: « Exactly one assignment
// authority per task »; §5.6 AssignmentLease « exactly one active »). Drives
// the REAL decideLease (built dist): the fixture is a list of lease commands on
// a fixed clock, replayed from emptyLeaseState(); after every command the gate
// asks the resulting state, and every lease must project to a canonical
// AssignmentLease.
// Exit 0 = no double assignment tried; at most one active lease per task and
//          per rider; every refusal a named one.
// Exit 1 = a double assignment tried, and decideLease refused it BY NAME
//          (`task_already_leased`, or `rider_already_leased` for the rider).
// Exit 2 = two active leases on one task or one rider, a second assignment
//          granted, a refusal for another reason, a crash (the built code or
//          the canon package missing or not loadable, or a throw while
//          replaying the commands or reading the lease state), or unusable
//          input.
//
// WHAT THIS LINE DOES NOT PROVE. « A courier MUST NOT self-assign » is not
// here: an acquire carries no sender, and every canonical lease names the one
// holder DISPATCH_AUTHORITY_HOLDER. Self-assignment is held by the single
// LogisticsDO grant path (logistics-do.ts), not by this line.
import { readFileSync } from 'node:fs';

// Loaded here, not by a static import: a missing build would exit 1, which a
// negative line reads as « refused by name ».
let AssignmentLeaseSchema;
let decideLease;
let emptyLeaseState;
let toCanonicalLease;
try {
  ({ AssignmentLeaseSchema } = await import('@platform/contracts'));
  ({ decideLease, emptyLeaseState, toCanonicalLease } = await import('../../services/logistics-service/dist/assignment-lease.js'));
} catch (err) {
  console.error(`one-assignment-authority: harness crashed: cannot load the built decideLease or the canon package (run pnpm build): ${String(err)}`);
  process.exit(2);
}

const file = process.argv[2];
if (!file) { console.error('usage: one-assignment-authority.mjs <lease-commands.json>'); process.exit(2); }
let fixture;
try { fixture = JSON.parse(readFileSync(file, 'utf8')); } catch (err) { console.error(`one-assignment-authority: cannot read fixture ${file}: ${String(err)}`); process.exit(2); }

const isIso = (v) => typeof v === 'string' && Number.isFinite(Date.parse(v));
const KINDS = ['acquire', 'release', 'anchor', 'expire_due'];
const NAMED_REFUSALS = ['eligibility_not_attested', 'rider_already_leased', 'task_already_leased', 'no_active_lease'];
if (!fixture || !isIso(fixture.clock) || !Array.isArray(fixture.commands) || fixture.commands.length === 0 ||
    !fixture.commands.every((c) => c && KINDS.includes(c.kind))) {
  console.error(`one-assignment-authority: ${file} is not a lease-command fixture {clock, commands:[{kind: ${KINDS.join('|')}, …}]}`);
  process.exit(2);
}

// The orchestrator attests eligibility at grant time; the fixture is about
// who holds what, so every acquire arrives attested on the fixture's clock.
const toCommand = (c) => {
  if (c.kind !== 'acquire') return c;
  const grantedAt = c.grantedAt ?? fixture.clock;
  return {
    kind: 'acquire', command_id: c.command_id, taskId: c.taskId, riderId: c.riderId, grantedAt,
    eligibility: { riderAssignable: true, taskAssignable: true, checkedAt: grantedAt },
    correlationId: `corr-${c.command_id}`,
  };
};

const fail = (msg) => { console.error(`one-assignment-authority ${msg}`); process.exit(2); };
let state;
let leaseCount;
const caught = [];
try {
  state = emptyLeaseState();
  for (const raw of fixture.commands) {
    const cmd = toCommand(raw);
    let attempt = null;
    if (cmd.kind === 'acquire') {
      const active = state.leases.filter((l) => l.status === 'active');
      const taskHeld = active.some((l) => l.taskId === cmd.taskId);
      const riderHeld = active.some((l) => l.riderId === cmd.riderId);
      if (taskHeld || riderHeld) {
        attempt = [...(taskHeld ? ['task_already_leased'] : []), ...(riderHeld ? ['rider_already_leased'] : [])];
      }
    }
    let decision;
    try { decision = decideLease(state, cmd); } catch (err) { fail(`ERROR — decideLease crashed on ${cmd.command_id}: ${String(err)}`); }
    if (decision.ok) {
      if (attempt !== null && !decision.idempotentReplay) {
        fail(`FAIL-OPEN (SE-I01) — ${cmd.command_id} granted ${cmd.taskId} to ${cmd.riderId} while ${attempt.join(' / ')} applied`);
      }
    } else if (attempt !== null) {
      if (!attempt.includes(decision.reason)) fail(`ERROR — ${cmd.command_id} was refused '${decision.reason}', not by its name (${attempt.join(' or ')}); the line proves nothing`);
      caught.push(`${cmd.command_id}: ${cmd.taskId} → ${cmd.riderId} refused ${decision.reason}`);
    } else if (!NAMED_REFUSALS.includes(decision.reason)) {
      fail(`ERROR — ${cmd.command_id} refused '${decision.reason}': not a named lease refusal, the fixture is unusable`);
    }
    state = decision.state;
    const activeByTask = new Map();
    const activeByRider = new Map();
    for (const lease of state.leases) {
      if (!AssignmentLeaseSchema.safeParse(toCanonicalLease(lease)).success) fail(`ERROR — after ${cmd.command_id}, a lease is not a canonical AssignmentLease`);
      if (lease.status !== 'active') continue;
      activeByTask.set(lease.taskId, [...(activeByTask.get(lease.taskId) ?? []), lease.riderId]);
      activeByRider.set(lease.riderId, [...(activeByRider.get(lease.riderId) ?? []), lease.taskId]);
    }
    for (const [taskId, riders] of activeByTask) if (riders.length > 1) fail(`FAIL-OPEN (SE-I01) — after ${cmd.command_id}, task ${taskId} has ${riders.length} ACTIVE leases [${riders.join(', ')}]`);
    for (const [riderId, tasks] of activeByRider) if (tasks.length > 1) fail(`FAIL-OPEN (SE-I01) — after ${cmd.command_id}, rider ${riderId} has ${tasks.length} ACTIVE leases [${tasks.join(', ')}]`);
  }
  leaseCount = state.leases.length;
} catch (err) {
  fail(`ERROR — the harness crashed replaying the commands or reading the lease state: ${String(err)}`);
}

if (caught.length > 0) {
  console.error('VIOLATION (caught, refused by name on the REAL decideLease — SE-I01):');
  for (const line of caught) console.error(`  - ${line}`);
  process.exit(1);
}
console.log(`one-assignment-authority OK — ${fixture.commands.length} command(s) replayed on the REAL decideLease, ${leaseCount} lease(s), at most one active per task and per rider (SE-I01)`);
process.exit(0);
