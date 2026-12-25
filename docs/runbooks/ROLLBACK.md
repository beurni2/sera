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
| `custody-service` | custody-deploy 45 (`51ba827`) | From batch 25, the founder's « Renvoyer au vendeur » on a cancelled order writes the parcel's return record itself. Release 45 is the first that reads that record; an older one could not read the parcel's file at all. |
| `logistics-service` | logistics-deploy 60 (`51ba827`) | From batch 25, « Retirer » keeps an order's retired mark in one place only, the record batch 24 started writing. Release 60 is the first that reads only that record, so an older one would forget which orders were retired. |

**What waits, at or above the floor.** Going back never breaks a record; it only pauses what the newer releases added, until the service moves forward again:

- `custody-service` on release 45: nothing stored is misread. What batch 25 added waits:
  - « Renvoyer au vendeur » for the sealed parcel of an order Shop+ cancelled is not taken: release 45 has no door for it, so nothing opens and nothing moves. The parcel stays with the rider. Until Séra moves forward again, call the rider and tell him to keep the parcel.
  - A parcel the founder already sent home this way keeps its return open: release 45 reads that record. But the rider's « Préparer le retour » for it is refused (« Séra a refusé. ») instead of taking him on to the two keys at the stall. Until Séra moves forward again, call the rider and tell him to keep the parcel.
  - The limit on knocks at the rider door counts a caller on the newer kind of address (IPv6) by a smaller block again, as before, so one caller can knock more before he meets it. Nothing about it is stored.
- `logistics-service` on release 60: nothing stored is misread. What batch 25 added waits:
  - « Renvoyer au vendeur » on a course whose every article Shop+ cancelled after the seal is refused again because the course was not moved to another day, as before batch 25: nothing is sent to custody, and the parcel stays with the rider (the same care as for custody above). A send-home decided before the rollback stays stored and is read as it is: the rider's screen still shows the founder's decision.
  - Asking for the whole alert history, the closed alerts too, a page at a time, gets only the open alerts. Nothing stored changes.
  - « Retirer » writes an order's retired mark in two places again, as release 60 did, and reads the marks batch 25 kept in the one record as they are. When logistics moves forward, a mark written in the old place is copied into the one record, once.
  - The limit on knocks at the rider door counts an IPv6 caller by the smaller block again, as for custody above. The SOS count per address is unchanged. Nothing about either is stored.
  - The supplier's shop place and phone on a course (since 2026-12-24) are not shown: the rider app says the place is not given yet and the rider asks Séra, as before. A course composed meanwhile carries none, even when Boutik+ sends one. Those already stored stay as they are and show again when logistics moves forward. On a course that ended, the older release's 30-day clean-up removes the buyer's place and leaves the shop's; it leaves within 30 days of moving forward.
  - How a waiting course's last offer ended (since 2026-12-25) is not shown: the board says only that the course waits for a rider, as before. An offer that ends meanwhile keeps no trace of how; what was kept before stays as it is and shows again when logistics moves forward.

**Batch 23 ships custody first, then logistics.** Custody already reads the « on the list » answer logistics adds, and treats it as « not on the list » while logistics has not moved; and the one alert the older logistics cannot read waits at custody, sent again until logistics reads it.

**Batch 24 ships custody first, then logistics**, as batch 23 did. Until logistics moves, custody's three lock alerts wait at custody and are sent again until logistics reads them, and custody refuses no hand-over, because the older logistics never says an order is cancelled. Custody batch 24 also reads a new kind of entry in a parcel's file — the founder sending home the parcel of a cancelled order — that nothing writes yet; batch 25 writes it, and its floor is decided with batch 25.

**Batch 25 ships custody before logistics.** Logistics batch 25 sends the founder's « Renvoyer au vendeur » for a cancelled order to a custody door that release 45 does not have: the call finds no route, logistics turns it into a refusal (`custody_refused`), and nothing moves. With custody first, the door is there before logistics calls it.

**The reader comes first.** A change to what a service stores always ships in two releases: first a release that can read the new record, then the release that writes it. So the release before a writer can always read what the writer stored. When a release starts saving something new, its floor goes up in that same release, to the first release that can read it; raising a floor is the founder's decision, and he makes it with that release.

### The road: the « rollback » workflow

1. On GitHub, open **Actions → rollback → Run workflow**, on the branch **main**.
   One run per service at a time. A waiting run replaced by a newer one shows « cancelled »: start it again. A release, a rollback and a rewind of the same service wait for each other.
2. Pick the **service**. Leave **rollback** unticked. The run first checks that its key finds the one Cloudflare account a rollback would use: it says only « account found: yes », never the account's id. If the key finds no account or more than one, the run goes red, and a rollback would be refused the same way. It then reads every version Cloudflare can still deploy, page by page, and lists the releases it can reach among the newest 30 of them, newest first; its heading says how many versions it read in all. Each line says the release (« custody-deploy 42 »), its commit, the id of its **last version**, its date, which one is **LIVE**, and which are **below the floor**. It also reads what runs live now. Nothing changes. Run it this way once after this workflow is released: it proves the key works before a real rollback needs it.
   A release leaves about seven versions (its code, then one for each key its deploy writes), so the newest 30 reach back about four releases. A release older than that is not listed, and a rollback to it is refused.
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
