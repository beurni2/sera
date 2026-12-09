# Rolling back Séra

This page says how to put a live part of Séra back to how it was before a release, in plain words. Read it before you need it.

**The one rule first.** A rollback puts back the *code*. It never puts back *data*: orders, custody records, accounts and photos stay as they are now. If a release wrote bad data, a rollback does not undo it.

---

## 1. A live service (Cloudflare Worker): `custody-service`, `logistics-service`

Cloudflare keeps older versions of each service. Rolling back points the service at one of them again. Nothing is rebuilt and nothing is uploaded.

A **release** is one deploy from `main`: its code upload, then the keys it puts on the service. Each step makes a version, so one release is several versions. Every code upload is stamped with its commit and its run (« custody-deploy 43 »), so the rollback knows which release a version belongs to.

### The floor: how far back is safe

Each service has a **floor**: the oldest release that reads everything the service may have stored without misreading it. A record that release does not know is left untouched until the service moves forward again. The floors are written in `docs/runbooks/rollback-floors.json`.

**Never below the floor. Only the founder raises it.** The rollback refuses any release below it. Changing that file is his decision, and a test holds each floor to what he approved.

| Service | Floor | Why |
| --- | --- | --- |
| `custody-service` | custody-deploy 42 (`64836eb`) | The oldest custody release that reads every record custody writes today, including the cancelled pickup check and the door's rule 3. |
| `logistics-service` | logistics-deploy 58 (`1c370e0`) | From batch 23, « Retirer un coursier » marks his number as used. Release 58 is the first that reads that mark, so a removed rider's number is never given to someone new (the founder's rule: when a release starts saving something new, the floor goes up to the first release that can read it). |

**What waits, at or above the floor.** Going back never breaks a record; it only pauses what the newer releases added, until the service moves forward again:

- `custody-service` on release 42: nothing stored is misread. What batch 22 added waits:
  - At a pay-at-door order, a money reason (« Argent pas prêt », « Panne du paiement ») is taken again before her accord. The service no longer asks for her accord first; the rider's phone still does.
  - Door acts are written under the older rule again: her « yes » after she first refused at the inspection is refused, and a payment she made before her window ended, but that reached Séra after it, no longer stops the parcel's return.
  - The alert custody raises when a parcel's file no longer reads right is said only once, even when what it says changes.
  - After the logistics book is rewound (RESTAURATION.md), a course that ended after the moment no longer ends again on the board.
- `custody-service` on any release before batch 23: what batch 23 added waits:
  - A seal sent before any check at the stall is still refused, but the file again names the seller as holder. Logistics reads such a file as « never picked up », so a cancel still ends that article « non enlevé ».
  - The founder's list « this rider never carries for this supplier » is no longer asked at the stall: a rider on it can check and seal again there. « Confier » still refuses him while logistics is on batch 23. Until Séra moves forward again, take back any course of his for that supplier that was given before he was put on the list.
  - A door payment refused because it did not come from the payment provider is still refused, but no longer sent to the founder's alerts; it shows only in custody's own events. One already waiting to be sent stays stored, untouched, and is sent once custody moves forward.
- `logistics-service` on any release before batch 23: what batch 23 added waits:
  - The founder's list « this rider never carries for this supplier » is kept untouched and not applied: « Confier » gives him the course again, and custody is no longer told he is on the list, so his check and seal at the stall go. Until Séra moves forward again, do not give a rider on the list a course for that supplier.
  - A file whose seal was refused before any check, and that names the seller as holder, is read again as « picked up »: an article cancelled from a ready bag on such a file is no longer ended « non enlevé ». Do not cancel one article of a ready bag until Séra moves forward again (the same care as for batch 22).
  - Custody's alert about a door payment from the wrong sender is refused as unreadable; custody keeps it and sends it again on its own wait, so it lands once logistics moves forward. Nothing is lost.
  - An order Shop+ cancels after its parcel was sealed no longer adds a line to the founder's alerts. A line already there stays and can be closed as usual.
  - « Retirer un coursier » no longer marks his number as used; a number already marked stays refused. Until Séra moves forward again, do not register a new rider under the number of one you removed.
- `custody-service` on any release before batch 24: what batch 24 added waits:
  - After the rollback, a new lock (five wrong tries at the stall check, the buyer's code or the two return keys) is not told on the founder's alerts. Lock alerts already on his alerts stay there and can be closed as usual. The lock still holds, and he unlocks it as before. A lock alert already waiting at custody stays stored, untouched, and is sent once custody moves forward.
  - At the door, an order Shop+ cancelled after its parcel was sealed is no longer refused: the rider could hand it over, and a pay-at-door order could ask her payment. Until Séra moves forward again, when Shop+ cancels an order whose parcel is sealed, call the rider and tell him to keep the parcel.
  - The board can again show the check at the stall, or the return keys, as locked after that step was already done (the parcel taken, or handed back). The parcel is not affected.
  - When Boutik+ sends a stall code again, custody can again say the code was used after a check that was refused without using it.
- `logistics-service` on any release before batch 24: what batch 24 added waits:
  - An SOS with no name is no longer counted per address (three open at most); the twenty in all still holds. The counts already stored stay untouched. The two SOS doors no longer refuse a message over 64 KiB.
  - « Fausse alerte » answers « not found ». An alert already marked shows as answered; its mark stays stored, untouched. The SOS list shows every alert again, answered ones included.
  - The buyer's voice note: the 30-second wait on the voice store and its « indisponible » answer are gone. The rider's phone says « écoute impossible » after its own ten seconds, as before.
  - The board no longer lists a parcel a rider holds with no course (« colis sans course »).
  - Custody's three lock alerts are refused as unreadable; custody keeps them and sends them again, so they land once logistics moves forward. Nothing is lost.
  - Logistics no longer tells custody that an order is cancelled at the door, so custody refuses no hand-over: take the same care as for custody above.
  - An order Shop+ cancels while no course carries it, but whose parcel was already sealed, no longer adds a line to the founder's alerts.
  - « Retirer » reads custody once, before it marks the course, as before. What it moved out of the hot book into the order's own stored record stays there, untouched; the older release gives the same answers without it.
  - Declaring a parcel lost asks custody again about an article this course already settled; custody's answer decides, as before.
  - When Shop+ cancels the first article of a bag that is waiting, the rest of the bag stays off « à préparer ». A task already ended this way stays ended, and its bag shows.

**Batch 23 ships custody first, then logistics.** Custody already reads the « on the list » answer logistics adds, and treats it as « not on the list » while logistics has not moved; and the one alert the older logistics cannot read waits at custody, sent again until logistics reads it.

**Batch 24 ships custody first, then logistics**, as batch 23 did. Until logistics moves, custody's three lock alerts wait at custody and are sent again until logistics reads them, and custody refuses no hand-over, because the older logistics never says an order is cancelled. Custody batch 24 also reads a new kind of entry in a parcel's file — the founder sending home the parcel of a cancelled order — that nothing writes yet; batch 25 writes it, and its floor is decided with batch 25.

**The reader comes first.** A change to what a service stores always ships in two releases: first a release that can read the new record, then the release that writes it. So the release before a writer can always read what the writer stored. When a release starts saving something new, its floor goes up in that same release, to the first release that can read it; raising a floor is the founder's decision, and he makes it with that release.

### The road: the « rollback » workflow

1. On GitHub, open **Actions → rollback → Run workflow**, on the branch **main**.
   One run per service at a time. A waiting run replaced by a newer one shows « cancelled »: start it again. A release, a rollback and a rewind of the same service wait for each other.
2. Pick the **service**. Leave **rollback** unticked: the run lists the releases it can reach, newest first. Each line says the release (« custody-deploy 42 »), its commit, the id of its **last version**, its date, which one is **LIVE**, and which are **below the floor**. It also reads what runs live now, and checks that its key finds the one Cloudflare account a rollback would use: it says only « account found: yes », never the account's id. If the key finds no account or more than one, the run goes red, and a rollback would be refused the same way. Nothing changes. Run it this way once after this workflow is released: it proves the key works before a real rollback needs it.
   The rollback reaches only the newest ten versions Cloudflare lists; an older one is refused.
3. Run it again with **rollback** ticked and **version** set to the **last version** id of the release you want, copied from the list. An empty version is refused.
4. Before anything changes, the run checks the version and refuses, in plain words, one that is not in the list, not a release, not built from `main`, below the floor, the release already live, or not the last version of its release (it names the right one). It also refuses while two versions share the traffic (« a split deployment is live: finish it first »).
5. You approve the run (it waits for you, like every release). It then switches all the traffic to that version, reads the service's health page for one minute, and prints the live release before and after.

### The keys

Each version of a service carries its own keys (its secrets). Going back to an older version would also put back the key values that version had. When a key changed since that version, Cloudflare refuses the switch, and so does the run:

- **keys_go_back unticked** (the normal case): **nothing is changed**. The run says so and goes red.
- **keys_go_back ticked**: tick it only if you accept that the keys go back to what that version had. The run switches anyway, then names each key (the name only, never a value):
  - a key on that version: « K now holds the value it had in that older version. », then how today's value comes back;
  - a key missing from that version: « K is not on that version: it comes back only when the service moves forward. »

**Today's value comes back only by moving forward, never by a key put on the rolled-back code.** Release the fix from `main`:

- a key the deploy writes: run **custody-deploy** or **logistics-deploy** on `main`; it writes the key. `SHOP_PROGRESS_SECRET` (the delivery key) is written only when **write_shop_progress_secret** is ticked.
- a key the deploy does not write: run the deploy on `main` first; then put the key again the way it was first set, only after that deploy.
- `RESTAURATION_CLE` (the rewind key) is never put back. If it came back with the version, remove it by hand: Cloudflare dashboard, Workers, the service, Settings, Variables and Secrets. The run's last step turns red while it is there.

Until today's keys are back, whatever relies on a key that went back (another service, the console, a phone) can be refused.

### The dashboard

Cloudflare dashboard → **Workers & Pages** → the service → **Deployments** → **Version history** → on the older version, **Deploy**. The dashboard checks nothing: not the floor, not the release, not the keys. Use it only when the workflow cannot run, and only for the last version of a release the workflow's list showed at or above the floor. Then open the service's `/health` page and check the `release` it names.

### When Cloudflare refuses

Cloudflare will not roll back across a change to the service's stored objects (a Durable Object class added, renamed or deleted, or a migration), or to a version whose links to other parts (bindings) were since removed. The run prints Cloudflare's code only and goes red. Then there is no way back, only forward: undo the change on `main` (a revert, reviewed like any change), let the checks go green, and release again.

### Afterwards

The daily **live-watch** goes red while a service runs an older version than `main`. That is correct: it means a release is owed. It turns green again once the fix is released from `main`.

## 2. The rider app (Expo « preview » channel)

Phones fetch the newest update published on the channel. To put an earlier one back: expo.dev → the project → **Updates** → branch **preview** → the earlier update → **Republish**. From a terminal the same is `eas update:republish --group <update group id>`. Phones take it the next time the app opens. An update that changed the app's native part cannot be republished over a newer native build.

---

*Why this page exists:* a release goes out only from a commit whose checks passed, and only after the founder approves it. A rollback is approved by him the same way. This page is the other half: how to go back when a release that passed still turns out wrong.
