import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { C, GEO, L, rad, ty } from './faso';
import { displayFace, textFace } from './faso-fonts';
import { Body, Card, Notice, PrimaryButton, ScreenTitle } from './faso-kit';
import { useGardeTape } from './garde-tape';

/**
 * ═══ SE-LIVE-4c-vi · TYPING A CUSTODY SECRET ═══
 *
 * One screen shape, two uses, both settled by the founder (2026-08-07):
 *   · the PICKUP CODE — « the dispatcher will give it to the rider », so the
 *     rider hears it on the phone and types it at the stall;
 *   · the SEAL ID — « the seal id is typed », read off the physical seal the
 *     rider has just applied.
 *
 * ⚠ IT DOES NOT MASK, AND THAT IS THE WHOLE LESSON OF BLOCKER A1. The sign-in
 * field once formatted the code as it was typed, re-applying its formatter to
 * its own output, and turned the code a rider read off a slip into a
 * DIFFERENT, well-formed, wrong one — which was then sent, and answered « this
 * code does not work ». These two fields carry values with no known shape at
 * all (the dispatcher speaks the pickup code aloud; the seal is whatever is
 * printed on it), so masking would be even more dangerous here. The field
 * shows exactly what was typed. The only normalisation is applied at SUBMIT:
 * `trim()`, because a trailing space from a phone keyboard would burn a
 * single-use secret against a mismatch the rider cannot see; and for a code of
 * digits only (`chiffres`, the buyer's), every space, because her page writes
 * it in two groups (« 799 818 ») and the space costs one of its five tries.
 *
 * ⚠ AND IT NEVER SHOWS THE VALUE BACK AS « CONFIRMED ». The sign-in screen
 * can echo a canonical form because it knows the shape; here there is nothing
 * to check against, and a green confirmation would assert something the app
 * cannot know. The rider's own reading is the only check, so the field is
 * large and tracked for exactly that.
 *
 * SKIN ONLY — every colour, radius and type role from tokens; no custody
 * logic, no network, no franc. It takes strings and a submit callback.
 */
export function FasoActCode({
  strings,
  onSubmit,
  onFocus,
  working,
  outcome,
  canSend,
  photo,
  champ,
  note,
  chiffres,
}: {
  readonly strings: {
    readonly title: string;
    readonly hint: string;
    readonly placeholder: string;
    readonly action: string;
    readonly working: string;
  };
  readonly onSubmit: (value: string) => void;
  /**
   * The field was tapped, so the keyboard is on its way up. The caller owns the
   * scroll surface and is the only thing that can move this card out from under
   * it (founder, 2026-08-15: the keyboard hid the code section).
   */
  readonly onFocus?: (() => void) | undefined;
  readonly working: boolean;
  /** The server's answer, already resolved from the catalog by the caller.
   *  `tone` decides only whether it reads as a settled fact or a refusal —
   *  a refused package is not an error, it is a custody fact. */
  readonly outcome?: { readonly title: string; readonly hint?: string | undefined; readonly tone: 'ok' | 'refused' | 'waiting' } | undefined;
  /**
   * ⚠ AN EXTERNAL GATE THE CALLER OWNS (verifier blocker A4). On the
   * verification screen this is « every one of the policy's checks has an answer »
   * — because sending an unfinished list BURNS the single-use pickup code and
   * leaves the order unverifiable for ever. Defaults to true for the seal,
   * which has no checklist.
   */
  readonly canSend?: boolean | undefined;
  /**
   * ⚠ THE PROOF PHOTO, WHICH IS A PREREQUISITE AND NOT A SECOND PRIMARY ACTION
   * (verifier blocker A1, second round). The capture machinery existed, was
   * tested, and was wired to NOTHING — so the send returned on its first line
   * and the rider tapped an enabled button that did nothing, for ever.
   *
   * It renders as a quiet step ABOVE the send: one line saying what to
   * photograph, one secondary button, and — once the bucket has the bytes — a
   * settled « Photo enregistrée. » The send stays the one primary action and is
   * DISABLED until the photo is held, because without a ref the act cannot go
   * and a live button would be the same lie again.
   *
   * Omitted entirely (undefined) ⇒ no photo step and no gate.
   */
  readonly photo?:
    | {
        readonly hint: string;
        readonly takeLabel: string;
        readonly retakeLabel: string;
        readonly takenLabel: string;
        readonly neededLabel: string;
        /** The bucket has the bytes and named them. Never « the camera opened ». */
        readonly taken: boolean;
        /**
         * ⚠ TRUE = the act may be sent WITHOUT a photo (founder ruling
         * 2026-08-09, the pickup check-up). Without this flag, offering a
         * camera fold silently DISABLED « Envoyer » until the bucket held a
         * photo — while the only sentence on screen said « Photo facultative ».
         * A rider reporting a damaged package could then send nothing at all
         * unless they took back the answer they had just given. The seal fold
         * omits this flag and stays gated, which is the founder's other ruling.
         */
        readonly optional?: boolean;
        readonly busy: boolean;
        /** Already resolved from the catalog by the caller; absent = nothing wrong. */
        readonly issue?: string | undefined;
        readonly onPress: () => void;
      }
    | undefined;
  /** The title is the field's own label (pack R39 « Code de remise »), under
   *  the screen's title, rather than a second screen title. */
  readonly champ?: boolean | undefined;
  /** One standing line under the field (pack R39): what the code does not
   *  settle by itself. */
  readonly note?: string | undefined;
  /** The code is digits only: the number pad, and no space goes with it. */
  readonly chiffres?: boolean | undefined;
}) {
  const [typed, setTyped] = useState('');
  const code = chiffres === true ? typed.replace(/\s/g, '') : typed.trim();
  const photoReady = photo === undefined || photo.optional === true || photo.taken;
  const ready = code !== '' && !working && canSend !== false && photoReady && photo?.busy !== true;
  // Pack 08/09: a code Séra did not take (or did not answer) takes the reader
  // to the answer under the field, once per answer. The answer already there
  // when this page comes back (after « Moi », after SOS) is not news.
  const reponse = useRef<React.ComponentRef<typeof View>>(null);
  const echecLu = working || outcome === undefined || outcome.tone === 'ok' ? null : `${outcome.title}\n${outcome.hint ?? ''}`;
  const echecVu = useRef(echecLu);
  useEffect(() => {
    if (echecLu === echecVu.current) return;
    echecVu.current = echecLu;
    if (echecLu !== null && reponse.current !== null) AccessibilityInfo.sendAccessibilityEvent(reponse.current, 'focus');
  }, [echecLu]);

  return (
    <View style={styles.wrap}>
      {champ === true ? (
        <>
          <Body>{strings.hint}</Body>
          <Text style={styles.champLabel}>{strings.title}</Text>
        </>
      ) : (
        <>
          <ScreenTitle>{strings.title}</ScreenTitle>
          <Body>{strings.hint}</Body>
        </>
      )}

      {photo !== undefined ? (
        <Card>
          <Text style={styles.photoHint}>{photo.hint}</Text>
          {photo.taken ? <Text style={styles.photoDone}>{photo.takenLabel}</Text> : null}
          {photo.issue !== undefined ? (
            <Text style={styles.photoIssue} accessibilityLiveRegion="polite">
              {photo.issue}
            </Text>
          ) : null}
          <Text
            accessibilityRole="button"
            accessibilityState={{ disabled: photo.busy }}
            onPress={() => !photo.busy && photo.onPress()}
            style={styles.photoAction}
          >
            {photo.taken ? photo.retakeLabel : photo.takeLabel}
          </Text>
        </Card>
      ) : null}

      <Card>
        <TextInput
          style={styles.field}
          // Exactly what was typed — never a formatter's idea of it (A1).
          value={typed}
          onChangeText={setTyped}
          placeholder={strings.placeholder}
          placeholderTextColor={C.sub}
          autoCapitalize="characters"
          keyboardType={chiffres === true ? 'number-pad' : 'default'}
          // A keyboard that rewrites a single-use custody secret burns it, and
          // the rider cannot see why.
          autoCorrect={false}
          spellCheck={false}
          autoComplete="off"
          editable={!working}
          onFocus={onFocus}
          accessibilityLabel={strings.title}
          returnKeyType="go"
          onSubmitEditing={() => ready && onSubmit(code)}
        />
      </Card>

      {note !== undefined ? <Notice tone="info" lines={[note]} /> : null}

      {outcome !== undefined && !working ? (
        <View
          ref={reponse}
          accessible
          style={[styles.outcome, outcome.tone === 'ok' ? styles.outcomeOk : styles.outcomePlain]}
          // A refusal is said by moving the reader to it; a live region too
          // would say it twice (pack 09: once).
          accessibilityLiveRegion={outcome.tone === 'ok' ? 'polite' : 'none'}
        >
          <Text style={styles.outcomeTitle}>{outcome.title}</Text>
          {outcome.hint !== undefined ? <Text style={styles.outcomeHint}>{outcome.hint}</Text> : null}
        </View>
      ) : null}

      {/* A disabled button must always say what is missing — « one primary
          action per screen » is not « one silent action ». */}
      {photo !== undefined && !photo.taken ? <Body>{photo.neededLabel}</Body> : null}
      <PrimaryButton
        label={working ? strings.working : strings.action}
        onPress={() => onSubmit(code)}
        // Locked while in flight: a second tap on a slow network must not send
        // a second act, and an empty field must not send at all. Locked too
        // until the bucket holds the photo — no ref, no act.
        disabled={!ready}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  // The page already keeps the screen edge; a second inset pushed code pages in further than the rest.
  wrap: { gap: GEO.paddingPx },
  field: {
    // The house treatment for a code (`sealCode`): read at arm's length, in
    // sun, and compared character by character against a seal or a voice.
    fontFamily: displayFace(800),
    fontSize: 21,
    fontWeight: '800',
    letterSpacing: 21 * 0.1,
    fontVariant: ['tabular-nums'],
    color: C.ink,
    paddingVertical: 12,
    textAlign: 'center',
    minHeight: 56,
  },
  photoHint: { ...ty('body'), fontFamily: textFace(400), color: C.ink },
  photoDone: { ...ty('body'), fontFamily: textFace(700), color: C.okFg },
  photoIssue: { ...ty('body', 'min'), fontFamily: textFace(400), color: C.warnFg },
  photoAction: {
    ...ty('body'),
    fontFamily: textFace(700),
    color: C.ink,
    // Secondary to the send, but still a real target for a thumb in the sun.
    minHeight: L.interactiveMinDp,
    lineHeight: L.interactiveMinDp,
    textAlign: 'center',
    borderRadius: rad('button'),
    backgroundColor: C.paper,
    overflow: 'hidden',
  },
  champLabel: { ...ty('body'), fontFamily: textFace(700), color: C.ink },
  outcome: { gap: 4, padding: 12, borderRadius: rad('card') },
  outcomeOk: { backgroundColor: C.okBg },
  outcomePlain: { backgroundColor: C.paper },
  outcomeTitle: { ...ty('body'), fontFamily: textFace(700), color: C.ink },
  outcomeHint: { ...ty('body', 'min'), fontFamily: textFace(400), color: C.sub },
  checkRow: { gap: 8, paddingVertical: 8 },
  checkLabel: { ...ty('body'), fontFamily: textFace(700), color: C.ink },
  checkAnswers: { flexDirection: 'row', gap: 8 },
  checkChoice: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    // ≥48 dp on both answers (pack R20) — a mis-tap here costs a supplier a
    // fault record, so neither is a small one.
    minHeight: L.interactiveMinDp,
    paddingHorizontal: 14,
    borderRadius: rad('button'),
    borderWidth: 1,
    borderColor: C.hairlineInput,
    backgroundColor: C.card,
  },
  checkChoiceText: { ...ty('body'), fontFamily: textFace(700), color: C.sub },
  checkMark: { width: 18, height: 18, borderRadius: 9, borderWidth: 2, borderColor: C.sub },
  checkMarkOn: { borderWidth: 6, borderColor: C.ink },
  choixListe: { gap: 8 },
  choixLigne: { flex: 0 },
  choixOn: { backgroundColor: C.accentSoft, borderColor: C.accent },
  choixOnText: { color: C.ink },
});

/**
 * Séra R4 (pack R46–R48) — one answer out of a short list, as one radio
 * group. Choosing sends nothing: the screen's one primary action records the
 * choice, so a mis-tap costs a second tap, never an act Séra keeps.
 */
export function FasoChoix({
  label,
  options,
  choix,
  onChoisir,
}: {
  readonly label: string;
  readonly options: readonly { readonly id: string; readonly label: string }[];
  /** `null` = nothing chosen yet. */
  readonly choix: string | null;
  readonly onChoisir: (id: string) => void;
}) {
  const garde = useGardeTape(label);
  return (
    <View style={styles.checkRow}>
      <Text style={styles.checkLabel}>{label}</Text>
      <View style={styles.choixListe} accessibilityRole="radiogroup" accessibilityLabel={label}>
        {options.map((o) => {
          const choisi = choix === o.id;
          return (
            <Pressable
              key={o.id}
              pointerEvents={garde ? 'none' : 'auto'}
              accessibilityRole="radio"
              accessibilityState={{ checked: choisi }}
              onPress={() => onChoisir(o.id)}
              style={[styles.checkChoice, styles.choixLigne, choisi && styles.choixOn]}
            >
              <View style={[styles.checkMark, choisi && styles.checkMarkOn]} />
              <Text style={[styles.checkChoiceText, choisi && styles.choixOnText]}>{o.label}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

/**
 * ═══ SE-LIVE-4c-viii · A CHECK IS ANSWERED, NEVER MERELY LEFT ═══
 *
 * ⚠ VERIFIER BLOCKERS A4 + A8, WHICH ARE THE SAME MISTAKE SEEN TWICE. The
 * checklist was a row of binary boxes: ticked meant « conforme », and
 * UNTICKED meant two incompatible things at once — « I have not looked yet »
 * and « this one fails ». Both of the resulting harms were measured on the
 * shipped Worker:
 *
 *   · A4 — an unfinished list SENDS. `verifyPickup` CONSUMES the single-use
 *     pickup code before the policy runs, so a partial submit answers
 *     `policy_checks_missing` having already BURNED the code; the correct
 *     submit then answers `secret_already_used`, and a spent code is never
 *     re-armed. The order becomes unverifiable, permanently, with no route to
 *     recover it.
 *   · A8 — a forgotten tick becomes a REFUSAL, and a refusal emits
 *     `protection.claim_opened.v1` with `faultClass: 'seller'`. A supplier is
 *     recorded at fault, for ever, because a rider's thumb missed a box.
 *
 * FOUNDER RULING (2026-08-07): keep ONE send button — no separate refuse
 * action. That is only safe if the ambiguity is removed, so every check is now
 * explicitly ANSWERED: « Oui » or « Non », nothing implied by absence. The
 * send button stays disabled until every one carries an answer, so an unfinished
 * list can no longer reach the code at all, and a « Non » is a thing the rider
 * deliberately said rather than a box they missed.
 *
 * SE-I12 holds: these are objective, observable checks, and the SERVICE judges
 * them. This row only collects an answer.
 */
export function FasoCheckAnswer({
  label,
  answer,
  onAnswer,
  labels,
  locked = false,
}: {
  readonly label: string;
  /** `undefined` = not yet answered. It never means « no ». */
  readonly answer: boolean | undefined;
  /** The answer as sent, kept while Séra's reply is unknown. */
  readonly locked?: boolean;
  readonly onAnswer: (value: boolean) => void;
  /** From the catalog — this component never spells a word. */
  readonly labels: { readonly yes: string; readonly no: string };
}) {
  const garde = useGardeTape(label);
  // Séra R4 (pack R20): the question above, its two answers below as one
  // radio group; the chosen one carries a filled mark AND the cobalt of a
  // selection, so it reads without colour too. Neither is chosen until he
  // chooses, and a chosen « Oui » is not green: nothing is recorded yet.
  return (
    <View style={styles.checkRow}>
      <Text style={styles.checkLabel}>{label}</Text>
      <View style={styles.checkAnswers} accessibilityRole="radiogroup" accessibilityLabel={label}>
        {[true, false].map((value) => {
          const choisi = answer === value;
          return (
            <Pressable
              key={String(value)}
              pointerEvents={garde ? 'none' : 'auto'}
              accessibilityRole="radio"
              accessibilityState={{ checked: choisi, disabled: locked }}
              disabled={locked}
              onPress={() => onAnswer(value)}
              style={[styles.checkChoice, choisi && styles.choixOn]}
            >
              <View style={[styles.checkMark, choisi && styles.checkMarkOn]} />
              <Text style={[styles.checkChoiceText, choisi && styles.choixOnText]}>
                {value ? labels.yes : labels.no}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
