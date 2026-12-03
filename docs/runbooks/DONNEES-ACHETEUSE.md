# What Séra keeps of a buyer's place and voice, and for how long

This page says, in plain words, what Séra keeps of where a buyer lives and of her recorded voice note, how long it keeps it, and what stays for the books.

- **Owner:** the founder. Nothing here needs his hand: the service does it by itself.
- **Version:** 1 — 2026-12-03 (ADRESSE-30-JOURS-1).

**The one rule first.** Thirty days after a course ends, Séra takes her exact place and her voice note out of what it stored for that course. The money and the history of the order stay.

---

## 1. What leaves, and when

Each course Séra closes keeps one stored record per order. For her course it holds what the founder typed in his console, or what Boutik+ sent with the task:

- the **pin** on the map,
- the **landmark** (« repère »),
- the **directions**,
- the **masked relay** — the number the rider calls, which hides her own,
- the reference to her **voice note**.

Thirty days after the course ended, all five leave that record. They are removed, not blanked.

**A course ends** when it is delivered, when it is returned to the seller, when the parcel is declared lost on the road, or, for a package, when its last article is settled. The thirty days count from that moment.

**An order cancelled while its task still waits** — not yet given to a rider, or taken back from one — ends by itself, once no rider is carrying it: when Shop+'s cancel arrives, or later, when the rider says no to the offer, when the offer's five minutes pass and the service takes it back, or when the founder takes the course back. A package ends this way once every one of its orders is cancelled. At that moment the task leaves the founder's desk and goes to the order's record, with her place and her voice reference, and the thirty days count from then. Séra asks custody first: if custody says a rider holds the parcel, or custody cannot be asked at that moment, nothing ends, and the task stays on the desk until « Retirer » removes it.

## 2. What stays

Everything the books need stays, unchanged:

- the **zone** (the area, not the place),
- every id, every time, every outcome,
- the codes and what custody recorded,
- the proof photos' references,
- everything about money.

Every screen and every answer that reads a closed course still works after the thirty days, and answers as it did.

## 3. Where else her place and voice are, and for how long

- **Her phone number:** Séra does not ask for it. The relay and the directions are free text, typed by the founder or sent with the task, so a number written there stays until day 30 and leaves with the rest.
- **A course still on the road:** the live book holds her place while the course runs. When it ends, the rule above applies.
- **The rider's phone:** shows her place only for the course he has accepted, while he has it. The app writes nothing of it to the phone, and the service tells the phone not to keep its answer. Her voice note is played from the service and is not kept on the phone.
- **The dispatch console:** shows the place on the page while it is open. It keeps nothing in the browser, and the service tells the browser not to keep its answer.
- **The service's log:** never writes her place or her voice note.
- **Custody:** never holds her place or her voice note.
- **The voice recording itself:** Séra keeps only a reference to it. The recording sits in Boutik+'s photo-and-sound service, and Shop+ removes it on its own clock.

## 4. Cloudflare's own history

Cloudflare keeps 30 days of every stored book of a live service (see RESTAURATION.md). So a value Séra has erased can still be read from that history for up to 30 days after the erase — only by bringing the whole book back to an earlier moment.

If a book is brought back to a moment before an erase, what tells the service to erase comes back with it. The next run erases her place and voice again.

Records written by an older version of the service, after going back to it, are found by the monthly pass: every 30 days Séra looks over all its records again.

## 5. If the log says `course_erase_failed`

The storage refused one run's erase. Nothing was half-done: the records and what finds them are exactly as before. The next run of the service's own timer tries again — it comes with the next delivery work, the next closed course, or the next start of the service. Nothing needs to be done by hand.
