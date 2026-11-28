# Bringing a Séra book back to an earlier moment

This page says how to bring ONE stored book of a live Séra service back to how it was at an earlier moment, in plain words. Read it before you need it.

- **Trigger:** a disaster damaged a whole book — a bad release wrote wrong data into it, or its own check says its ledger no longer holds together — and the damage cannot be fixed forward.
- **Owner:** the founder. Every run waits for his tap.
- **Version:** 1 — 2026-11-28 (RESTAURATION-1).

**The one rule first.** A rewind is for a disaster that damaged a whole book. It is never a way to change one record, or to undo one thing that happened. « Ops never edits the ledger » still stands, for every single record. Each run is the founder's tap, and each run leaves its record: in the run on GitHub, and in the service's own log.

---

## 1. What a rewind does — read this before every run

Cloudflare keeps 30 days of every stored book of a live service. A rewind brings ONE book back to a moment in those 30 days.

**It forgets everything that one book wrote after the moment.** Every step, every code, every confirmation. That includes money the payment provider confirmed after the moment: the book forgets it was told. The provider still has its own record, so the reconciliation will show the gap. That is expected, and it is how you find what to look at.

**It brings back what was true at that moment.** That can bring back things you had ended:

- **A custody file** (one order): the custodian it had at that moment comes back, and codes that were already used become valid again.
- **The logistics book** (`logistique`, one for the whole service): riders added after the moment are gone, codes given after it are gone, and **rider codes you took back after the moment are live again**. Courses, reschedules and rider alerts (SOS) recorded after the moment are gone from the book too.

**So after ANY rewind, you redo every taking-back you did after the moment** — every rider code you revoked, everything you ended — before anyone works again.

**One book at a time.** The other books are not rewound with it. They still remember what happened after the moment, so the book you rewound and the others can disagree about the same order or the same course. Check each one you rely on (step 5).

**The package claims are never rewound on this road.** A package claim says which order holds a package. Rewinding it alone could free a package that a custody file still holds, and let a second order take the same package. The service refuses it.

---

## 2. Before you start

- You need the book's **exact name**:
  - a custody file: the order id, like `ord-quote-0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d`;
  - the logistics book: `logistique`.
- **Paste the name exactly as it is. Nothing trims it for you.** A space too many, or one wrong letter, names a different book — an empty one that never existed — and the run answers for that empty book instead. The name is hidden in the run's log.
- A moment is written in UTC, like `2026-11-20T10:00:00Z`, and must be within the last 30 days. Older than that, there is nothing to go back to.
- **When a bad release did the damage and you need both a rollback and a rewind,** go in this order: roll back the bad release first (ROLLBACK.md), so it stops writing into the book; then release the fix from main; only then rewind. While a rolled-back version is live, Cloudflare refuses every key change on that service, so a run can neither put its key on nor take it off (it stops with « The key could not be put »). Never release the bad version again just to get the key on. A key left on a rolled-back version is removed by hand in the dashboard (section 5).

---

## 3. Step by step

All three acts are the same workflow: on GitHub, **Actions → restauration → Run workflow**, on the branch **main**. Pick the **worker** (`custody-service` or `logistics-service`), the **classe** (`CUSTODY` on custody-service, `LOGISTICS` on logistics-service), paste the **nom**, then pick the **action**. You approve the run (it waits for you, like every release).

**Never press « Re-run » on a restauration run: start a new one.** « Re-run » replays the same choices, so a `restaurer` run would rewind again to the same old bookmark. The run refuses a Re-run of `restaurer`.

### Step 1 — Look first (`regarder`). This changes nothing.

Always the first run on a real service. Leave **marque** empty. Put the moment you want in **instant**.

The run prints two bookmarks — a bookmark is a long code like `0000007b-0000b26e-00001538-0c3e87bb37b3db5cc52eedb93cd3b96b` that names one moment of the book:

- `maintenant` — the book now. Write it down: it is how you come back to today.
- `aInstant` — the book at the moment you asked.

### Step 2 — Bring it back (`restaurer`)

Run again with **action** `restaurer` and paste the `aInstant` bookmark in **marque**. Leave **instant** empty.

The run asks Cloudflare to bring the book back, prints `retour`, restarts the book, and prints the book's new `maintenant`.

`retour` is the book just before this rewind. The run also prints it as a notice: « to undo, run this again with action restaurer and marque … ». **Keep it.**

Anything the book wrote between this run's request and its restart is forgotten too — it is after the bookmark.

### Step 3 — Undo, if it was wrong

Run `restaurer` again with the `retour` bookmark from step 2 in **marque**. The book comes back to how it was just before the rewind — that too is a rewind, and it forgets what the book wrote since that bookmark.

### Step 4 — Restart only (`redemarrer`)

Restarts the book without changing anything. Use it only if step 2 says the restart did not happen: a rewind asked for waits for the book's next start. Putting the key on and taking it off each make a new version of the service, and like a release a new version can restart the book — so a rewind that is set but waiting can happen at the run's own last step, when its key is taken off.

### Step 5 — Afterwards, every time

1. Redo every taking-back you did after the moment (section 1).
2. A custody file: ask for its ledger check and see that it says the ledger holds together.
3. Read the reconciliation: any payment the book forgot shows there.

---

## 4. What the answers mean

- **The run stops before anything happens** (a red line, « Restauration refused »): the request itself was wrong — the class does not belong to that service, the name is empty, has a line break or is longer than 200 characters, the moment or the bookmark is not well written, a bookmark was given with the wrong act, or it is a Re-run of a restore. Nothing was read or rewound.
- **« The key could not be put »:** the run could not put its key on the service, so nothing was read or changed. If a rollback is live, release the fix from main first (section 2), then start a new run.
- **HTTP 400** (`champ_invalide`, `champ_inconnu`, `corps_invalide`): the service refused the request; the word after it names the field. A moment older than 30 days, or more than a minute ahead, is refused here. Nothing was rewound.
- **HTTP 401 for 90 seconds:** the door never opened to this run's key. Either the key never reached the service, or the live service is a release from before the door (it answers 401 on every `/ops/` path): then release it from main first. Nothing was read or rewound.
- **No answer, or HTTP 500 or more, to a `restaurer`** (except a 501 `restauration_indisponible`, below): the answer may have been lost after the rewind was asked for, so the run says the rewind may be scheduled. It printed the book's bookmark of just before: to cancel, run `restaurer` with that bookmark — that too is a rewind, and it forgets what the book wrote since that bookmark.
- **HTTP 501** (`restauration_indisponible`): Cloudflare refused the act — for example a bookmark this book does not know. Nothing changed, on a look or a restore. On a test machine, 501 is the ONLY answer to `restaurer` and to a moment: Cloudflare's rewind does not exist off its own servers, so a local run can look but never rewind.
- **HTTP 503** (`objet_indisponible`): the book did not answer. On a look, nothing changed; run `regarder` again.

---

## 5. The key, and the service's versions

Each run makes its own key, puts it on the one service it names, uses it, and **always takes it off at the end**. Nobody ever sees it, and no key is kept between runs. If taking it off fails, the run goes red and tells you to remove `RESTAURATION_CLE` by hand: Cloudflare dashboard → Workers → the service → Settings → Variables and Secrets. If a run is ever cut off between putting the key and taking it off, run `regarder` once: its last step takes the key off — but only if that run gets past the guard and the request check and its last step says « RESTAURATION_CLE: taken off », and never while a rollback is live. Otherwise remove it by hand as above.

While a rolled-back version is live, Cloudflare refuses every key change on that service (« Secret edit failed … the latest version of your Worker isn't currently deployed »): a run can neither put its key on nor take it off. Never release the bad version again just to get the key on. A key left on a rolled-back version is removed by hand as above.

Putting the key on and taking it off each make a new version of the service, so **every run adds two versions** to the list the « rollback » workflow shows. Like a release, a new version can restart the book: a rewind that is set but waiting can happen at the run's own last step. For any later rollback (see ROLLBACK.md), paste a version id from that list instead of leaving **version** empty — « the version before the current one » may be a version from a restore run. If you ever go back to one of those by mistake, it carries a run's key that nobody holds: remove `RESTAURATION_CLE` by hand as above.

---

## 6. The practice run

« A backup never restored in a drill does not count. » The practice run on a copy is done once, in the platform repository: its page `docs/runbooks/RESTAURATION.md` and its workflow `restauration-exercice`. It is never done on a live Séra service. On a live service, the safe first step is always `regarder`.

---

*Why this page exists:* the Execution Contract asks for a way back for every stored book (§7.4 « point-in-time recovery · … · Durable Object recovery »). The rollback page puts back code; this page puts back data — one book, one moment, by the founder's own hand.
