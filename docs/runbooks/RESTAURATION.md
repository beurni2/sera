# Bringing a Séra book back to an earlier moment

This page says how to bring ONE stored book of a live Séra service back to how it was at an earlier moment, in plain words. Read it before you need it.

- **Trigger:** a disaster damaged a whole book — a bad release wrote wrong data into it, or its own check says its ledger no longer holds together — and the damage cannot be fixed forward.
- **Owner:** the founder. Every run waits for his tap.
- **Version:** 2 — 2026-12-03 (RESTAURATION-TRACE-1).

**The one rule first.** A rewind is for a disaster that damaged a whole book. It is never a way to change one record, or to undo one thing that happened. « Ops never edits the ledger » still stands, for every single record. Each run is the founder's tap, and each run leaves its record: in the run on GitHub, whose summary names the book by its fingerprint, and in the service's own log.

---

## 1. What a rewind does — read this before every run

Cloudflare keeps 30 days of every stored book of a live service. A rewind brings ONE book back to a moment in those 30 days.

**It forgets everything that one book wrote after the moment.** Every step, every code, every confirmation. That includes what Shop+ told it about money and codes after the moment:

- **A custody file** forgets the buyer's code if Shop+ gave it after the moment, and the payment signal that lets the parcel be handed over.
- **The logistics book** forgets which orders were paid after the moment.

Shop+ sends each of these once. After the rewind the book no longer has them, so the parcel cannot be handed over, or the order cannot be sent out, until Shop+ sends them again (step 5). The payment provider keeps its own record of every payment; that record is where you look (section 2).

**It brings back what was true at that moment.** That can bring back things you had ended:

- **A custody file** (one order): the custodian it had at that moment comes back, and codes that were already used become valid again.
- **The logistics book** (`logistique`, one for the whole service): riders added after the moment are gone, codes given after it are gone, and **rider codes you took back after the moment are live again**. Courses, reschedules, rider alerts (SOS) and the alerts custody raised for you, recorded after the moment, are gone from the book too — and custody sends each of its alerts only once, so it does not send those again.

**So after ANY rewind, you redo every taking-back you did after the moment** — every rider code you revoked, everything you ended — before anyone works again.

**One book per run.** A run rewinds one book: one order's custody file, or the logistics book. The other books are not rewound with it. They still remember what happened after the moment, so the book you rewound and the others can disagree about the same order or the same course. Check each one you rely on (step 5).

**The package claims are never rewound on this road.** A package claim says which order holds a package. Rewinding it alone could free a package that a custody file still holds, and let a second order take the same package. The service refuses it.

---

## 2. Before you start

- You need the book's **exact name**:
  - a custody file: the order id, like `ord-quote-0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d`;
  - the logistics book: `logistique`.
- **Paste the name exactly as it is. Nothing trims it for you.** A space too many, or one wrong letter, names a different book — an empty one that never existed — and the run answers for that empty book instead. The name is hidden in the run's log.
- A moment is written in UTC, like `2026-11-20T10:00:00Z`, and must be within the last 30 days. Older than that, there is nothing to go back to.
- **Write down, from the payment provider's own record, every order paid after the moment you go back to.** For a custody file, that is whether its one order was paid after the moment; for the logistics book, every such order. No check in the apps will point you to a payment a book forgot, so this list is the one you work from in step 5.
- **Count the runs.** If the damage covers many orders, each order's custody file is its own run, with its own approval, and each takes the time below. Count them before you start.
- **When a bad release did the damage and you need both a rollback and a rewind,** go in this order: roll back the bad release first (ROLLBACK.md), so it stops writing into the book; then release the fix from main; only then rewind. While a rolled-back version is live, Cloudflare refuses every key change on that service, so a run can neither put its key on nor take it off (it stops with « The key could not be put »). Never release the bad version again just to get the key on. A key left on a rolled-back version is removed by hand in the dashboard (section 6).

---

## 3. Step by step

All three acts are the same workflow: on GitHub, **Actions → restauration → Run workflow**, on the branch **main**. Pick the **worker** (`custody-service` or `logistics-service`), the **classe** (`CUSTODY` on custody-service, `LOGISTICS` on logistics-service), paste the **nom**, then pick the **action**. You approve the run (it waits for you, like every release).

One run per service at a time. A waiting run replaced by a newer one shows « cancelled »: start it again. A release, a rollback and a rewind of the same service wait for each other. A rewind starts only from main's newest commit, once ci is green on it: after a merge, wait for ci to finish.

**Never press « Re-run » on a restauration run: start a new one.** « Re-run » replays the same choices, so a `restaurer` run would rewind again to the same old bookmark. The run refuses a Re-run of `restaurer`.

**How long a run takes.** Once you approve it, the run installs its tools and puts its key on the service. Then it waits at most 90 seconds for the door to open to its key (one last try can add 20 seconds). Each call to the book waits at most 30 seconds. After a restart, it waits at most 60 seconds for the book to answer a look (one last try can add 30 seconds). So the waiting inside a run is at most about 2½ minutes for `regarder` or `redemarrer`, and about 4½ minutes for `restaurer`. Installing, and putting the key on and taking it off, come on top.

Every act prints `empreinte`, the book's fingerprint, at the top, and writes it with the act and the bookmarks to the run's summary on GitHub (section 4).

### Step 1 — Look first (`regarder`). This changes no data.

Always the first run on a real service. Leave **marque** empty. Put the moment you want in **instant**.

The run prints two bookmarks — a bookmark is a long code like `0000007b-0000b26e-00001538-0c3e87bb37b3db5cc52eedb93cd3b96b` that names one moment of the book:

- `maintenant` — the book now. Write it down: it is how you come back to today.
- `aInstant` — the book at the moment you asked.

`regarder` changes no data. Like every run, though, it puts its key on the service and takes it off, and each makes a new version of the service, which can restart the book: while a rewind is waiting (section 5, « Rewind still waiting »), a `regarder` run can make it happen.

### Step 2 — Bring it back (`restaurer`)

Run again with **action** `restaurer` and paste the `aInstant` bookmark in **marque**. Leave **instant** empty.

The run asks Cloudflare to bring the book back, prints `retour`, restarts the book, looks at it again, and prints the book's new `maintenant`. If the book still reads the bookmark it had just before, it has not started again, and the run goes red with « Rewind still waiting » (section 5). The door's answer to the restart is what confirms it. On a book that is being written to at that moment — the logistics book while riders work — a bookmark that moved does not prove a restart, so read « the bookmark after » as a second look, not as proof.

`retour` is the book just before this rewind. The run also prints it as a notice: « to undo, run this again with action restaurer and marque … ». **Keep it.**

Anything the book wrote between this run's request and its restart is forgotten too — it is after the bookmark.

### Step 3 — Undo, if it was wrong

Run `restaurer` again with the `retour` bookmark from step 2 in **marque**. The book comes back to how it was just before the rewind — that too is a rewind, and it forgets what the book wrote since that bookmark.

### Step 4 — Restart only (`redemarrer`)

Restarts the book without changing anything. Use it only if step 2 says the restart did not happen: a rewind asked for waits for the book's next start. The run says « restarted » only when the book really started again for this restart; otherwise it goes red (HTTP 503 `redemarrage_non_confirme`, section 5). Putting the key on and taking it off each make a new version of the service, and like a release a new version can restart the book — so a rewind that is set but waiting can happen at the run's own last step, when its key is taken off.

### Step 5 — Afterwards, every time

1. Redo every taking-back you did after the moment (section 1).
2. A custody file: ask for its ledger check and see that it says the ledger holds together.
3. **Have Shop+ send each order on your list (section 2) to Séra again.** In your Boutik+ console, open the order's card in Commandes and press **« Renvoyer à Séra »**. Shop+ then sends again every fact of that order that Séra took, each as it was first sent: the buyer's code, the door signal (under a new attempt), any door reference, the payment and the paid status. For an order the supplier refused, or whose course was refused, it sends only the payment and the cancellation. For a parcel already declared lost it sends nothing, and the console says so. « C'est noté » means Shop+ will send it within its next pass; « déjà en route » means it is already waiting to go; « rien à renvoyer » means Séra never took anything for it. Do it for every order on the list, one by one.
4. Until that button is in your console, nothing sends them again. Then the way back is to undo the rewind (step 3), which also brings back what the rewind removed.
5. The logistics book: open your board, then open it again a minute later, and keep going until every paid parcel shows where it should. Each open, Séra asks custody again, a few parcels at a time, where each paid parcel is and which courses it already ended (on a busy day this takes several opens). So a parcel sealed after the moment shows on its rider's day sheet, and a course that ended after the moment ends again.

---

## 4. Was this order rewound?

A look answers it, and changes no data.

1. Run `regarder` with worker `custody-service`, classe `CUSTODY`, the order id in **nom**, and **instant** empty.
2. Open that run's summary on GitHub. It shows `empreinte (this object's fingerprint):` and 64 letters and digits. That is this order's fingerprint: it is made from the class and the name, it never shows the name, and it is the same every time for the same order.
3. In **Actions → restauration**, open the past runs whose summary title says `restaurer`, and look for the same fingerprint. Found in one: that run rewound this order, or tried to — its lines say how far it got. Found in none: no `restaurer` run that names its book by fingerprint touched this order.

A run's summary is kept only as long as GitHub keeps the run (the repository's retention setting), so « found in none » covers only that window.

The logistics book works the same way. Its name is always `logistique`, so its fingerprint never changes.

---

## 5. What the answers mean

- **The run stops before anything happens** (a red line, « Restauration refused »): the request itself was wrong — the class does not belong to that service, the name is empty, has a line break or is longer than 200 characters, the moment or the bookmark is not well written, a bookmark was given with the wrong act, or it is a Re-run of a restore. Nothing was read or rewound.
- **« The key could not be put »:** the run could not put its key on the service, so nothing was read or changed. If a rollback is live, release the fix from main first (section 2), then start a new run.
- **« No fingerprint »** (a yellow warning): the live service is a release from before fingerprints. The act goes on, but this run cannot be found by its fingerprint later (section 4). To be findable, release the service from main first.
- **HTTP 400** (`champ_invalide`, `champ_inconnu`, `corps_invalide`): the service refused the request; the word after it names the field. A moment older than 30 days, or more than a minute ahead, is refused here. Nothing was rewound.
- **HTTP 401 for 90 seconds:** the door never opened to this run's key. Either the key never reached the service, or the live service is a release from before the door (it answers 401 on every `/ops/` path): then release it from main first. Nothing was read or rewound.
- **No answer, or HTTP 500 or more, to a `restaurer`** (except a 501 `restauration_indisponible`, below): the answer may have been lost after the rewind was asked for, so the run says the rewind may be scheduled. It printed the book's bookmark of just before: to cancel, run `restaurer` with that bookmark — that too is a rewind, and it forgets what the book wrote since that bookmark.
- **« Restore armed but not restarted »** (`restaurer`): the rewind is set, but the restart did not come back as done. It waits for the book's next start. Run `redemarrer` to make it happen now, or cancel it with `restaurer` and the `retour` bookmark.
- **« Rewind still waiting »** (`restaurer`): the restart answered, but the look after it still reads the bookmark of just before, so the book has not started again and the rewind waits. Taking this run's key off at its end makes a new version of the service, and that can be the restart. Run `redemarrer` to make it happen now, or cancel it with `restaurer` and the `retour` bookmark.
- **HTTP 501** (`restauration_indisponible`): Cloudflare refused the act — for example a bookmark this book does not know. Nothing changed, on a look or a restore. On a test machine, 501 is the ONLY answer to `restaurer` and to a moment: Cloudflare's rewind does not exist off its own servers, so a local run can look but never rewind.
- **HTTP 503** (`redemarrage_non_confirme`, on `redemarrer`): the service cannot say the book started again for this restart. This answer changed nothing by itself. A rewind that is set happens at the book's next start, whatever causes it; run `regarder` to see whether its bookmark has moved.
- **HTTP 503** (`objet_indisponible`): the book did not answer. On a look, nothing changed; run `regarder` again.

---

## 6. The key, and the service's versions

Each run makes its own key, puts it on the one service it names, uses it, and **always takes it off at the end**. Nobody ever sees it, and no key is kept between runs. If taking it off fails, the run goes red and tells you to remove `RESTAURATION_CLE` by hand: Cloudflare dashboard → Workers → the service → Settings → Variables and Secrets. If a run is ever cut off between putting the key and taking it off, run `regarder` once: its last step takes the key off — but only if that run gets past the guard and the request check and its last step says « RESTAURATION_CLE: taken off », and never while a rollback is live. Otherwise remove it by hand as above.

**Every release and every rollback checks for the key.** The last step of each release of custody-service or logistics-service, and of every « rollback » run, lists the key names of the versions that are live — never their values. A rolled-back version is live even when it is not the newest upload, so this is the list that counts. If `RESTAURATION_CLE` is there, the run goes red with « Rewind key still on this service »: a rewind run was cut off, or a rollback brought back a version that held it. Remove it by hand as above. The release itself has gone out; the red is about the key alone. If a rewind run is still going at that moment, its key is rightly there: let that run end, and see its last step say « RESTAURATION_CLE: taken off ». If the names cannot be listed, the run stays green with a warning, « Rewind key not checked »: look by hand in the same place. Nothing takes the key off except a rewind run's own last step, or your hand.

While a rolled-back version is live, Cloudflare refuses every key change on that service (« Secret edit failed … the latest version of your Worker isn't currently deployed »): a run can neither put its key on nor take it off. Never release the bad version again just to get the key on. A key left on a rolled-back version is removed by hand as above.

Putting the key on and taking it off each make a new version of the service, so **every run adds two versions** to the list the « rollback » workflow shows. Like a release, a new version can restart the book: a rewind that is set but waiting can happen at the run's own last step. For any later rollback (see ROLLBACK.md), **version** is required: paste a version id from that list. A rollback with **version** left empty is refused, and nothing changes. Some versions on that list come from restore runs. If you ever go back to one of those by mistake, it carries a run's key that nobody holds: that rollback run goes red at its end, and you remove `RESTAURATION_CLE` by hand as above.

---

## 7. The practice run

« A backup never restored in a drill does not count. » The practice run on a copy is done once, in the platform repository: its page `docs/runbooks/RESTAURATION.md` and its workflow `restauration-exercice`. It is never done on a live Séra service. On a live service, the safe first step is always `regarder`.

---

*Why this page exists:* the Execution Contract asks for a way back for every stored book (§7.4 « point-in-time recovery · … · Durable Object recovery »). The rollback page puts back code; this page puts back data — one book, one moment, by the founder's own hand.
