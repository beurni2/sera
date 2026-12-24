import { useEffect, useLayoutEffect, useRef } from 'react';
import { AccessibilityInfo, Platform, Pressable, StatusBar, StyleSheet, Text, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { C, DARK, GEO, L, rad, TAILLE, ty } from './faso';
import { displayFace, textFace } from './faso-fonts';
import { useGardeTape } from './garde-tape';
import { FpBar, FpPop } from './signature';
import { IconRepere, IconEcouter, IconPause, IconScelle, IconCoche, IconMoto, IconChevron, type IconProps } from './icons';
import { t } from '../i18n';

/**
 * WO-FP-SERA · the Faso Premium chrome + list components (README § shared system;
 * HANDOFF §1). Built on the token bridge + the signature module; zero hardcode
 * (colour via C, type via ty, radii via rad), colours from the R4 pack since
 * the Séra redesign's phase 1; the status chip register mirrors the honest tones.
 * SKIN ONLY — no state, no custody, no franc logic.
 */

/** The permanent header (Séra R4 pack 02 § Application shell): « Séra »
 * wordmark left, at least 56 dp tall, the right slot after it. The old monogram
 * and woven band are gone: the pack allows no decorative illustration. A back
 * row rides above when the stack has one. */
export function FasoHeader({
  title, subtitle, right, backLabel, onBack,
}: {
  title: string; subtitle?: string | undefined; right?: React.ReactNode;
  backLabel?: string | undefined; onBack?: (() => void) | undefined;
}) {
  return (
    <View style={styles.headerWrap}>
      {onBack !== undefined && (
        <Pressable style={({ pressed }) => [styles.backChip, pressed && styles.pressed]} onPress={onBack} accessibilityRole="button">
          <Text style={styles.backChipText}>{backLabel}</Text>
        </Pressable>
      )}
      <View style={styles.header}>
        <View style={styles.headerTitles}>
          <Text style={styles.wordmark} numberOfLines={1} accessibilityRole="header">{title}</Text>
          {subtitle !== undefined && <Text style={styles.headerSub} numberOfLines={1}>{subtitle}</Text>}
        </View>
        {right}
      </View>
    </View>
  );
}

/** The account target (pack 02: 48 dp at the header's right once access is
 * complete). It opens the account sheet and sends nothing. */
export function AccountButton({
  label, a11yLabel, onPress, ref,
}: { label: string; a11yLabel: string; onPress: () => void; ref?: React.Ref<React.ComponentRef<typeof Pressable>> | undefined }) {
  return (
    <Pressable
      ref={ref}
      style={({ pressed }) => [styles.account, pressed && styles.pressed]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={a11yLabel}
    >
      <Text style={styles.accountText}>{label}</Text>
    </Pressable>
  );
}

/** The room under the last row of a bar that sits on the screen's bottom
 *  edge: the drawing's own, or the phone's buttons when they need more. */
export const BAS_MIN = 20;
export function useBasSysteme(): number {
  return Math.max(BAS_MIN, useSafeAreaInsets().bottom);
}

/** The room Android's status bar takes at the top. Android draws the app edge
 * to edge and React Native's SafeAreaView pads on iOS only, so on Android the
 * shell keeps this room itself (and the SOS page starts under it); on iOS the
 * safe area already does, and this is 0. */
export const HAUT_SYSTEME: number = Platform.OS === 'android' ? (StatusBar.currentHeight ?? 0) : 0;

/** The status bar's room, as a plain band at the top of the shell. A band, not
 * padding: the pages laid over everything (SOS) fill their parent, padding
 * included, and keep the same room by starting at `HAUT_SYSTEME`. */
export function BandeSysteme() {
  if (HAUT_SYSTEME <= 0) return null;
  return <View style={{ height: HAUT_SYSTEME }} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden />;
}

/** The courier dock (pack 02 § Application shell): the navigation targets in
 * the left region, SOS in its own right region of at least 64 dp behind a
 * boundary — always present, never a third tab. With no tabs to show (signed
 * out, or a live build with no second destination yet) the left region is
 * empty and SOS keeps its place. Switching a tab never submits anything. */
export function CourierDock({
  items, caption, sos, masque,
}: {
  items?: readonly TabItem[] | undefined;
  /** What the left region says while there are no tabs (pack R01–R08: « Accès
   *  coursier » before the rider may reach any destination). Never pressable. */
  caption?: string | undefined;
  sos: React.ReactNode;
  /** A page laid over everything (the SOS page): a screen reader must not
   *  wander back into the dock under it. */
  masque?: boolean | undefined;
}) {
  // Android draws the app under its own buttons: the bar stands clear of them.
  const bas = useBasSysteme();
  return (
    <View style={[styles.dock, { paddingBottom: bas }]} importantForAccessibility={masque === true ? 'no-hide-descendants' : 'auto'}>
      {(items ?? []).length === 0 && caption !== undefined ? (
        <Text style={styles.dockCaption} numberOfLines={2}>{caption}</Text>
      ) : (
      <View style={styles.dockNav} accessibilityRole="tablist">
        {(items ?? []).map((it) => (
          <Pressable
            key={it.key}
            style={({ pressed }) => [styles.dockTab, pressed && styles.pressed]}
            onPress={it.onPress}
            accessibilityRole="tab"
            accessibilityState={{ selected: it.active }}
          >
            <View style={[styles.dockIndicator, it.active && styles.dockIndicatorOn]} />
            <Text style={[styles.dockLabel, it.active && styles.dockLabelOn]} numberOfLines={2}>{it.label}</Text>
          </Pressable>
        ))}
      </View>
      )}
      <View style={styles.dockSafety}>{sos}</View>
    </View>
  );
}

/* ── screen surfaces (planche cards + titles + buttons + pending) ─────────────── */

/** The screen poster title — Bricolage 800 at the pack's title size (pack 08: 24–28 sp). */
export function PosterTitle({ children }: { children: React.ReactNode }) {
  return <Text style={styles.posterTitle}>{children}</Text>;
}

/** A card surface. default = white, hairline, r card (planche R3/R5 cards). `accent`
 * = the warm gold-tint card w/ 1.5 accent border + gold glow (planche R1 shiftOn,
 * R7 sealed). `ink` = the dark relay/ladder band (planche R12 header, DARK.band). */
export function Card({
  children, accent, ink, style,
}: {
  children: React.ReactNode; accent?: boolean; ink?: boolean; style?: StyleProp<ViewStyle>;
}) {
  return <View style={[styles.surface, accent === true && styles.surfaceAccent, ink === true && styles.surfaceInk, style]}>{children}</View>;
}

/** Secondary — the quiet outline arm (planche « Terminer mon service » / « Retour à
 * la file » : 48–50 h, 1.5 hairline border, transparent, sub text). */
/** Pack 09: « Announce material pending/result changes once ». Most waits
 *  show only on the button he pressed (« Un instant… »), so the button says
 *  it once when the wait starts; a page that opens already waiting is not
 *  news, and where a pending line is on screen that line says it (it is a
 *  live region), so the button stays quiet. Pending lines are counted in a
 *  layout effect, which runs before any button's effect in the same commit. */
let lignesAttente = 0;
function useAttenteDite(label: string): boolean {
  const attente = label === t('acts.sending');
  const avant = useRef(attente);
  useEffect(() => {
    if (attente && !avant.current && lignesAttente === 0) AccessibilityInfo.announceForAccessibility(label);
    avant.current = attente;
  }, [attente, label]);
  return attente;
}

export function SecondaryButton({
  label, onPress, ref,
}: { label: string; onPress: () => void; ref?: React.Ref<React.ComponentRef<typeof Pressable>> | undefined }) {
  const attente = useAttenteDite(label);
  const garde = useGardeTape(label);
  return (
    <Pressable ref={ref} style={({ pressed }) => [styles.secondary, pressed && styles.pressed]} pointerEvents={garde ? 'none' : 'auto'} onPress={onPress} accessibilityRole="button" accessibilityState={{ busy: attente }}>
      <Text style={styles.secondaryText}>{label}</Text>
    </Pressable>
  );
}

/** Danger — the refusal arm, as dignified as acceptance (planche R5 « Le colis ne
 * part pas » : 2px danger border, transparent, Bricolage-800 danger text). Never a
 * grey whisper of shame (charter: the refusal path as dignified as the purchase). */
export function DangerButton({ label, onPress }: { label: string; onPress: () => void }) {
  const garde = useGardeTape(label);
  return (
    <Pressable style={({ pressed }) => [styles.danger, pressed && styles.pressed]} pointerEvents={garde ? 'none' : 'auto'} onPress={onPress} accessibilityRole="button">
      <Text style={styles.dangerText}>{label}</Text>
    </Pressable>
  );
}

/** The R4 authority notice (pack 08 § Status): the ONE line saying what Séra
 * has actually recorded — or not — on a tinted ground, above the facts and the
 * action. Its tone follows the record, never the hope: `ok` only for what the
 * server confirmed, `warn` for refused, unconfirmed or unread, `info` for a
 * plain state. Never a modal, never an alert. */
export type NoticeTone = 'info' | 'ok' | 'warn' | 'bad';
const NOTICE: Record<NoticeTone, { bg: string; fg: string }> = {
  info: { bg: C.tintCard, fg: C.sub },
  ok: { bg: C.okBg, fg: C.okFg },
  warn: { bg: C.warnBg, fg: C.warnFg },
  bad: { bg: C.dangerBg, fg: C.dangerFg },
};
export function Notice({
  tone, lines, live, ref,
}: {
  tone: NoticeTone; lines: readonly string[]; live?: boolean | undefined;
  /** Given when a page moves the screen reader to this notice (a refusal
   *  under a field): the notice is then one stop, read whole. */
  ref?: React.Ref<React.ComponentRef<typeof View>> | undefined;
}) {
  const c = NOTICE[tone];
  // `live` for a notice that answers what he just did, so a screen reader
  // says it without a search; a standing state (« En ligne », « Rien à
  // payer ») is read in order and never said again when its page comes back.
  return (
    <View
      ref={ref}
      accessible={ref !== undefined}
      style={[styles.notice, { backgroundColor: c.bg }]}
      accessibilityLiveRegion={live === true ? 'polite' : 'none'}
    >
      {lines.map((line) => <Text key={line} style={[styles.noticeText, { color: c.fg }]}>{line}</Text>)}
    </View>
  );
}

/** A fact card (pack R06/R09/R11/R12): a bold heading and the plain lines that
 * back it — the access, the custody read, what is still unknown. */
export function FactCard({ title, lines }: { title: string; lines: readonly string[] }) {
  return (
    <View style={styles.surface}>
      <Text style={styles.factTitle}>{title}</Text>
      {lines.map((line) => <Text key={line} style={styles.factLine}>{line}</Text>)}
    </View>
  );
}

/** The four normal stages of a course (pack 02 § Stage and exception model):
 * Ramassage · En route · Remise · Terminée. Only the current one is lit (the
 * pack's drawings). Never pressable. A screen reader hears the current stage
 * in the title's own name (`ScreenTitle etape`), right after the title: the
 * strip is drawn above the title and Android reads siblings top to bottom,
 * so the strip itself stays silent (pack 09: title first). The caller passes a
 * stage only from acts Séra confirmed — a return is not a fifth stage, and
 * gets no strip. */
export type EtapeCourse = 'ramassage' | 'en_route' | 'remise' | 'terminee';
const ETAPES: readonly EtapeCourse[] = ['ramassage', 'en_route', 'remise', 'terminee'];
const ETAPE_KEY: Record<EtapeCourse, string> = {
  ramassage: 'etape.ramassage',
  en_route: 'etape.en_route',
  remise: 'etape.remise',
  terminee: 'etape.terminee',
};
const etapeDite = (current: EtapeCourse): string => `${t('manifeste.etape_prefixe')} ${t(ETAPE_KEY[current])}`;
export function StageStrip({ current }: { current: EtapeCourse }) {
  const ici = ETAPES.indexOf(current);
  return (
    <View
      style={styles.stages}
      accessible
      accessibilityLabel={etapeDite(current)}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {ETAPES.map((e, i) => (
        <View key={e} style={styles.stage}>
          <View style={[styles.stageBar, i === ici && styles.stageBarOn]} />
          <Text style={[styles.stageLabel, i === ici && styles.stageLabelOn]}>{t(ETAPE_KEY[e])}</Text>
        </View>
      ))}
    </View>
  );
}

/** The pending surface (planche « … EN ATTENTE » : white card, caps title, fpBar
 * sweep, honest sub lines). Offline law: queued = pending, confers NOTHING — the
 * copy here may only promise what the code can keep (the safety-copy doctrine). */
export function PendingNotice({ title, lines }: { title?: string | undefined; lines: readonly string[] }) {
  useLayoutEffect(() => {
    lignesAttente += 1;
    return () => {
      lignesAttente -= 1;
    };
  }, []);
  return (
    // Pack 09: what is being sent is said once when it starts, never searched for.
    <View style={styles.pending} accessibilityLiveRegion="polite">
      {title !== undefined && <Text style={styles.pendingTitle}>{title}</Text>}
      <FpBar />
      {lines.map((line) => <Text key={line} style={styles.pendingText}>{line}</Text>)}
    </View>
  );
}

/** « La voix » — the listen affordance (planche R4 l.198–208): a gold play tile +
 * a caps label + a tnum timer. Recorded audio only (Ten Laws #5 — never generative). */
export function VoicePlayRow({ label, time, playing, onPress }: { label: string; time: string; playing: boolean; onPress: () => void }) {
  return (
    <Pressable style={({ pressed }) => [styles.voiceRow, pressed && styles.pressed]} onPress={onPress} accessibilityRole="button" accessibilityState={{ selected: playing }}>
      {/* VOIX-ÉTAT-2 (founder 2026-08-09) — « the button is not displaying the
          pause sign ». It never did: this drew IconEcouter unconditionally, so
          the row looked identical whether the buyer's voice was coming out of
          the phone or not. `playing` reached only accessibilityState, which a
          rider in the sun cannot see. */}
      <View style={styles.voiceGlyph}>
        {playing
          ? <IconPause size={ty('row').fontSize} color={C.onAccent} />
          : <IconEcouter size={ty('row').fontSize} color={C.onAccent} />}
      </View>
      <Text style={styles.voiceLabel} numberOfLines={2}>{label}</Text>
      <Text style={styles.voiceTime}>{time}</Text>
    </Pressable>
  );
}

/** R4 « le repère » — the illustrated signature card (planche l.182–223). A white,
 * accent-bordered card: head [repère flag + zone + « SPÉCIMEN » honesty badge] ·
 * « LE REPÈRE » + the repère · « LES INDICATIONS » + the indications · the voice row.
 * No street address, ever — the repère IS the navigation (planche footer). */
export function LandmarkCard({
  zone, lines, repereLabel, indicationsLabel, illustrated, voice, itineraire,
}: {
  zone: string; lines: readonly [string, string, string];
  repereLabel: string; indicationsLabel: string; illustrated?: boolean | undefined;
  voice?: { label: string; time: string; playing: boolean; onPress: () => void } | undefined;
  /** GEO-SERA-1 — the buyer's confirmed GPS point as ONE act: open the
   *  phone's GPS on it. LAST in the card, on SE0.3's own line: the words
   *  lead, the pin supports. The aide under the row says plainly what the
   *  tap does and what stays the guide. Absent pin, absent row. */
  itineraire?: { label: string; nom: string; aide: string; onPress: () => void } | undefined;
}) {
  const garde = useGardeTape(itineraire?.label ?? '');
  return (
    <View style={styles.landmark}>
      <View style={styles.landmarkHead}>
        <IconRepere size={ty('body').fontSize} color={C.accent} />
        <Text style={styles.landmarkZone}>{lines[2] || zone}</Text>
        {illustrated === true && <View style={styles.specimenBadge}><Text style={styles.specimenText}>{t('repere.specimen')}</Text></View>}
      </View>
      <View style={styles.landmarkBody}>
        <Text style={styles.landmarkLabel}>{repereLabel}</Text>
        <Text style={styles.landmarkRepere}>{lines[0]}</Text>
        {/* Indications are canon-optional ('' is a lawful absence, CONFIER-ALLEGE);
            a label over a blank is not an honest state, so the pair hides together. */}
        {lines[1] !== '' && (
          <>
            <Text style={styles.landmarkLabel}>{indicationsLabel}</Text>
            <Text style={styles.landmarkIndications}>{lines[1]}</Text>
          </>
        )}
        {voice !== undefined && <VoicePlayRow label={voice.label} time={voice.time} playing={voice.playing} onPress={voice.onPress} />}
        {itineraire !== undefined && (
          <>
            <Pressable
              pointerEvents={garde ? 'none' : 'auto'}
              style={({ pressed }) => [styles.voiceRow, pressed && styles.pressed]}
              onPress={itineraire.onPress}
              accessibilityRole="button"
              accessibilityLabel={itineraire.nom}
            >
              <View style={styles.voiceGlyph}>
                <IconMoto size={ty('row').fontSize} color={C.onAccent} />
              </View>
              <Text style={styles.voiceLabel} numberOfLines={2}>{itineraire.label}</Text>
              <IconChevron size={ty('row').fontSize} color={C.ink} />
            </Pressable>
            <Text style={styles.itineraireAide}>{itineraire.aide}</Text>
          </>
        )}
      </View>
    </View>
  );
}

/** R4/R8 « le relais » — the masked-call affordance (planche HANDOFF §4 R4:57):
 * `notCalling` → a ghost « Appeler — numéro masqué »; `calling` → the ink bar
 * (3 gold dots + « RELAIS — LES DEUX NUMÉROS RESTENT PRIVÉS » + a « Raccrocher »
 * button). The relay is the point — the two numbers never meet. SKIN ONLY: the
 * caller owns the `calling` state (a local toggle). At the walking-skeleton stage
 * NO telephony backend is wired, so no real number is ever dialed or exposed —
 * the « masqué » promise is kept by construction (there is no number to leak). */
export function RelaisRow({
  calling, callLabel, privacyLabel, hangUpLabel, onToggle,
}: {
  calling: boolean; callLabel: string; privacyLabel: string; hangUpLabel: string; onToggle: () => void;
}) {
  if (!calling) return <GhostButton label={callLabel} onPress={onToggle} />;
  return (
    <View style={styles.relaisBar}>
      <View style={styles.relaisDots}>
        <View style={styles.relaisDot} />
        <View style={styles.relaisDot} />
        <View style={styles.relaisDot} />
      </View>
      <Text style={styles.relaisPrivacy}>{privacyLabel}</Text>
      <Pressable style={({ pressed }) => [styles.relaisHangUp, pressed && styles.pressed]} onPress={onToggle} accessibilityRole="button">
        <Text style={styles.relaisHangUpText}>{hangUpLabel}</Text>
      </Pressable>
    </View>
  );
}

/** R5 check row (planche l.235–241): the label + a « conforme » toggle that
 * fills cobalt when set — a selection he made, not something Séra recorded, so
 * never the green of a confirmed fact (pack 08), and never a shame red. The gate itself lives
 * in custody-flow (bounded objective conformity — never quality/authenticity). The
 * app models a single checkbox; the planche's per-row bad-button is a demo affordance
 * the app does not have (the mismatch arm is the screen's one DangerButton). */
export function CheckRow({ label, checked, onPress }: { label: string; checked: boolean; onPress: () => void }) {
  return (
    <Pressable style={({ pressed }) => [styles.checkRow, pressed && styles.pressed]} onPress={onPress} accessibilityRole="checkbox" accessibilityState={{ checked }}>
      <Text style={[styles.checkLabel, checked && styles.checkLabelOn]}>{label}</Text>
      <View style={[styles.checkBtn, checked ? styles.checkBtnOn : styles.checkBtnOff]}>
        {checked && <IconCoche size={ty('body').fontSize} color={C.okFg} />}
      </View>
    </Pressable>
  );
}

/** R11 « validée » proof seal: a pale-green disc + a green check on the dark scrim —
 * the completed-proof moment (Séra emits a signal, never money). */
export function ProofSeal() {
  return (
    <View style={styles.proofSeal}>
      <IconCoche size={34} color={C.okFg} />
    </View>
  );
}

/** The rider's ONE named moment — « Course validée » (planche l.582–590). A dark
 * scrim, the gold proof seal popping in (fpPop, ≤ celebrateMax), the title between
 * two dashed gold rules, an engineered emotional peak with dignity: no confetti-
 * spam, no fake urgency. Tap to dismiss. Reduced-motion safe (FpPop is static). */
export function Celebration({
  label,
  sublabel,
  onDone,
  actionLabel,
  actionNote,
}: {
  label: string;
  sublabel: string;
  onDone: () => void;
  /** OPTIONAL named way out, rendered INSIDE the scrim. See the note below. */
  actionLabel?: string | undefined;
  /** The line above that action, saying where the tap lands. */
  actionNote?: string | undefined;
}) {
  return (
    <Pressable style={styles.celScrim} onPress={onDone} accessibilityRole="button">
      <View style={styles.celRule} />
      <FpPop style={styles.celSealWrap}><ProofSeal /></FpPop>
      <Text style={styles.celTitle}>{label}</Text>
      <Text style={styles.celSub}>{sublabel}</Text>
      <View style={styles.celRule} />
      {/**
        * ═══ THE WAY OUT LIVES ON THE SCRIM, NEVER BESIDE IT ═══
        *
        * `celScrim` is `absoluteFill` over an opaque ground, so ANY sibling
        * placed next to a `<Celebration/>` is COVERED — present in the tree,
        * pressable in a test that has no layout, and invisible under a real
        * thumb. That is exactly how the rider's named way out first shipped —
        * beside this component, not on it — leaving « tap anywhere on the scrim »
        * as the only exit he could actually find.
        *
        * So a screen that needs its ending NAMED passes it here and it renders
        * on top of the scrim. Omit it and the component is what it always was:
        * a moment you dismiss with a tap.
        */}
      {actionLabel !== undefined && (
        <View style={styles.celAction}>
          {actionNote !== undefined && <Text style={styles.celNote}>{actionNote}</Text>}
          <PrimaryButton label={actionLabel} onPress={onDone} />
        </View>
      )}
    </Pressable>
  );
}

/** R7 « le scellé » (planche l.298–303): the seal card — a white accent-bordered
 * head with the seal glyph, the tnum SC code (Bricolage 800, tracked), « usage
 * unique ». Custody begins at the seal, never a second before. */
export function SealMark({ code, label }: { code: string; label: string }) {
  return (
    <View style={styles.sealCard}>
      <IconScelle size={ty('view').fontSize} color={C.accent} />
      <Text style={styles.sealCode}>{code}</Text>
      <Text style={styles.sealLabel}>{label}</Text>
    </View>
  );
}

/** A code he shows or reads out (pack R18 « Code de ramassage »): a plain soft
 * card, its name in bold and the code in cobalt. Not the seal mark: a code is
 * not a seal, and nothing here is confirmed by drawing it. */
export function CodeCarte({ code, label }: { code: string; label: string }) {
  return (
    <View style={styles.codeCarte}>
      <Text style={styles.codeCarteNom}>{label}</Text>
      <Text style={styles.codeCarteCode}>{code}</Text>
    </View>
  );
}

/** R9 « à la porte » — the inspection chrono (HANDOFF §4 R9 `inspecting` :
 * « carte chrono · Inspection en cours · mm:ss 18/800 live »). The buyer inspects;
 * the rider waits, with dignity. DISPLAY ONLY: the caller supplies the live
 * mm:ss — the skin holds no timer and no state; the time is SHOWN, never recorded
 * here and never enforced (D20, founder ruling 2026-07-10: dwell is console-only
 * in canon — this is an ephemeral comfort clock, no field, no gate). No clock
 * glyph in the icon set; the gold-tinted card + « Inspection en cours » carry the
 * clock role (lawful divergence from the planche's « horloge or »). */
export function InspectionChrono({ label, time, note }: { label: string; time: string; note: string }) {
  return (
    <View style={styles.chronoCard}>
      <View style={styles.chronoRow}>
        <Text style={styles.chronoLabel}>{label}</Text>
        <Text style={styles.chronoTime}>{time}</Text>
      </View>
      <Text style={styles.chronoNote}>{note}</Text>
    </View>
  );
}

/** The offline banner — a warm warn-register strip (states-law #5: « Hors ligne :
 * N actions en attente », N = the REAL outbox count). Offline is a designed state,
 * never an alert wall; queued = pending, reconnect clears it. */
export function OfflineBanner({ label }: { label: string }) {
  return (
    <View style={styles.offlineBanner}>
      <View style={styles.offlineDot} />
      <Text style={styles.offlineBannerText}>{label}</Text>
    </View>
  );
}

export type ChipTone = 'ok' | 'warn' | 'bad' | 'info' | 'muted' | 'accent';
const TONE: Record<ChipTone, { bg: string; fg: string }> = {
  ok: { bg: C.okBg, fg: C.okFg },
  warn: { bg: C.warnBg, fg: C.warnFg },
  bad: { bg: C.dangerBg, fg: C.dangerFg },
  info: { bg: C.accentSoft, fg: C.accentDeepAlt },
  muted: { bg: C.mutedBg, fg: C.mutedFg },
  // the FILLED-gold pill (planche R2 « PROPOSÉE » : bg #D9A441 / fg #241A05) —
  // the offer-window accent moment, one filled pill, never two.
  accent: { bg: C.accent, fg: C.onAccent },
};
/** A solid state chip — caps label on a calm wash; state always visible. */
export function StatusChip({ tone, label }: { tone: ChipTone; label: string }) {
  const c = TONE[tone];
  return (
    <View style={[styles.chip, { backgroundColor: c.bg }]}>
      <Text style={[styles.chipText, { color: c.fg }]}>{label}</Text>
    </View>
  );
}

/** A course row (R2): white card, kind glyph tile, code + title + meta, chips,
 * chevron. `muted` is the closed-course treatment (never pressable). */
export function ListRow({
  Icon, code, title, meta, chip, muted, onPress,
}: {
  Icon: (p: IconProps) => React.JSX.Element;
  code?: string | undefined; title: string; meta?: string | undefined;
  chip?: React.ReactNode | undefined; muted?: boolean | undefined; onPress?: (() => void) | undefined;
}) {
  const inner = (
    <>
      <View style={[styles.glyphTile, muted === true && styles.glyphTileMuted]}>
        <Icon size={ty('view').fontSize} color={muted === true ? C.sub : C.onAccent} />
      </View>
      <View style={styles.rowBody}>
        {code !== undefined && <Text style={styles.rowCode}>{code}</Text>}
        <Text style={[styles.rowTitle, muted === true && { color: C.sub }]} numberOfLines={1}>{title}</Text>
        {meta !== undefined && <Text style={styles.rowMeta} numberOfLines={1}>{meta}</Text>}
        {chip !== undefined && <View style={styles.rowChips}>{chip}</View>}
      </View>
      {onPress !== undefined && <Text style={styles.chevron} accessibilityElementsHidden>›</Text>}
    </>
  );
  if (onPress === undefined) return <View style={[styles.row, muted === true && styles.rowMutedCard]}>{inner}</View>;
  return <Pressable style={({ pressed }) => [styles.row, pressed && styles.pressed]} onPress={onPress}>{inner}</Pressable>;
}

/** The screen poster title (planche: « Mes courses » — Bricolage 800, 24px,
 * -.02em). The AppHeader carries the app identity; the body leads with the screen
 * name, as the planche does (two-title structure). */
export function ScreenTitle({
  children, ref, etape,
}: {
  children: React.ReactNode; ref?: React.Ref<React.ComponentRef<typeof Text>> | undefined;
  /** The stage drawn above this title (`StageStrip`), said right after it. */
  etape?: EtapeCourse | undefined;
}) {
  // Pack 09: a screen reader reads the page's title first and can jump to it,
  // then the stage (« Read task title, stage, holder… in useful order »).
  const nom = etape === undefined || typeof children !== 'string'
    ? undefined
    : `${children}${/[.!?…]$/.test(children) ? '' : '.'} ${etapeDite(etape)}`;
  return <Text ref={ref} style={styles.screenTitle} accessibilityRole="header" accessibilityLabel={nom}>{children}</Text>;
}

/**
 * A status pill — filled by tone. Two registers, both keeping the pill's tint +
 * rounding grammar:
 *  · SHORT (planche default): 9.5px caps, .08em, nowrap — the inline word pill
 *    (« PROPOSÉE »). Instrument at the pixel-source size; the planche's weight-800
 *    falls to Instrument's 700 (no 800 face), so 700 is the faithful RN weight.
 *  · `full` (the long-status adaptation, CTO law: a status NEVER clips / ellipsizes
 *    — truncating an honest status weakens it). A status that exceeds the eyebrow
 *    row becomes a **full-width, sentence-case, body-size line** that WRAPS (the
 *    planche's own treatment for a sentence — R12 `l.desc`, l.468 — not a caps
 *    pill). The card grows; nothing overlaps the neighbor.
 */
function Pill({ tone, label, full }: { tone: ChipTone; label: string; full?: boolean }) {
  const c = TONE[tone];
  return (
    <View style={[full === true ? styles.pillFull : styles.pill, { backgroundColor: c.bg }]}>
      <Text style={[full === true ? styles.pillTextFull : styles.pillText, { color: c.fg }]}>{label}</Text>
    </View>
  );
}

/** The 2ᵉ-passage lineage pill (planche: OUTLINED — border #8F6812, text #5F4403,
 * transparent). The lineage « suit le colis », never a filled state. `full` gives
 * it the same never-clip full-width sentence treatment. */
function LineagePill({ label, full }: { label: string; full?: boolean }) {
  return (
    <View style={[full === true ? styles.lineagePillFull : styles.lineagePill]}>
      <Text style={[full === true ? styles.lineagePillTextFull : styles.lineagePillText]}>{label}</Text>
    </View>
  );
}

/**
 * R2 course card — the TRUE planche anatomy (« Sera - Redesign » R2, lines 107–138):
 * an editorial card, NOT a glyph-tile list row. No icon tile, no chevron.
 *  · proposed : gold border 1.5 + gold-glow + a left gold bar + press-scale; the
 *    row is CRS-ref eyebrow · filled-gold PROPOSÉE pill · « avant HH:MM » deadline.
 *  · active   : hairline card; the row is the eyebrow · the REAL honest status pill
 *    (its own tone, never a fake gold) · optional 2ᵉ-passage outline pill.
 *  · done     : the receded warm-tint card at .7 — the closed course, at rest.
 * Title = Instrument 700 (the repère); subtitle = zone · who. The real status
 * vocabulary and tone (states law) are passed in; the card only draws them.
 */
export function CourseCard({
  variant, code, status, deadline, lineage, title, subtitle, onPress,
}: {
  variant: 'proposed' | 'active' | 'done';
  code: string;
  status: { label: string; tone: ChipTone };
  deadline?: string | undefined;
  lineage?: string | undefined;
  title: string;
  subtitle: string;
  onPress?: (() => void) | undefined;
}) {
  const cardStyle: StyleProp<ViewStyle> = [
    styles.courseCard,
    variant === 'proposed' && styles.courseProposed,
    variant === 'active' && styles.courseActive,
    variant === 'done' && styles.courseDone,
  ];
  // The offer window keeps the accepted inline look: the SHORT « PROPOSÉE » pill
  // rides the eyebrow row with the deadline. Every other (sentence) status — and
  // the lineage — drops to a full-width status line below the reference, wrapping,
  // so an honest status is NEVER clipped or ellipsized (CTO law).
  const inlinePill = variant === 'proposed';
  const showStatusLine = !inlinePill || lineage !== undefined;
  const inner = (
    <>
      {variant === 'proposed' && <View style={styles.courseBar} accessibilityElementsHidden />}
      <View style={styles.courseTop}>
        <Text style={styles.courseCode}>{code}</Text>
        {inlinePill && <Pill tone={status.tone} label={status.label} />}
        {deadline !== undefined && <Text style={styles.courseDeadline}>{deadline}</Text>}
      </View>
      {showStatusLine && (
        <View style={styles.statusLine}>
          {!inlinePill && <Pill tone={status.tone} label={status.label} full />}
          {lineage !== undefined && <LineagePill label={lineage} full />}
        </View>
      )}
      <Text style={[styles.courseTitle, variant === 'done' && styles.courseTitleDone]} numberOfLines={1}>{title}</Text>
      <Text style={styles.courseSub} numberOfLines={1}>{subtitle}</Text>
    </>
  );
  if (onPress === undefined) return <View style={cardStyle}>{inner}</View>;
  return <Pressable style={({ pressed }) => [cardStyle, pressed && styles.pressed]} onPress={onPress} accessibilityRole="button">{inner}</Pressable>;
}

/** A navigation target of the courier dock. */
export interface TabItem { key: string; label: string; active: boolean; onPress: () => void; }

export function Overline({ children, center }: { children: React.ReactNode; center?: boolean }) {
  return <Text style={[styles.overline, center === true && styles.centerText]}>{children}</Text>;
}
export function EmptyState({ Icon, title, hint }: { Icon: (p: IconProps) => React.JSX.Element; title: string; hint?: string | undefined }) {
  return (
    <View style={styles.empty}>
      <Icon size={40} color={C.sub} />
      <Text style={styles.emptyTitle}>{title}</Text>
      {hint !== undefined && <Text style={styles.emptyHint}>{hint}</Text>}
    </View>
  );
}

export function Body({ children, style }: { children: React.ReactNode; style?: StyleProp<TextStyle> }) {
  return <Text style={[styles.body, style]}>{children}</Text>;
}

/** Primary CTA — amber ground, dark on-primary ink, Bricolage 800 (HANDOFF: CTA
 * primaire = or, texte sombre). One per screen; the shadow is the README's CTA glow. */
export function PrimaryButton({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) {
  const attente = useAttenteDite(label);
  const garde = useGardeTape(label);
  return (
    <Pressable
      pointerEvents={garde ? 'none' : 'auto'}
      style={({ pressed }) => [styles.primary, disabled === true && styles.primaryDisabled, pressed && styles.pressed]}
      onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityState={{ disabled: disabled === true, busy: attente }}
    >
      <Text style={[styles.primaryText, disabled === true && { color: C.disabledCtaFg }]}>{label}</Text>
    </Pressable>
  );
}
/** Ghost — the quiet secondary/refusal-entry arm; a hairline whisper.
 *  `disabled` (RETOUR-VIVANT-1) locks it while its act is in flight, the
 *  primary's own convention: the same disabled text token, nothing else. */
export function GhostButton({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean | undefined }) {
  const attente = useAttenteDite(label);
  const garde = useGardeTape(label);
  return (
    <Pressable
      pointerEvents={garde ? 'none' : 'auto'}
      style={({ pressed }) => [styles.ghost, pressed && disabled !== true && styles.pressed]}
      onPress={onPress}
      disabled={disabled === true}
      accessibilityRole="button"
      accessibilityState={{ disabled: disabled === true, busy: attente }}
    >
      <Text style={[styles.ghostText, disabled === true && { color: C.disabledCtaFg }]}>{label}</Text>
    </Pressable>
  );
}

/** R10 drop-code cells — 6 cells, gold cursor on the active one, tnum Bricolage
 * digits (HANDOFF R10: cellules 44×54 r13, curseur = bordure or 2px). */
export function CodeCells({ value, length }: { value: string; length: number }) {
  return (
    <View style={styles.cells}>
      {Array.from({ length }, (_, i) => (
        <View key={i} style={[styles.cell, value.length === i && styles.cellActive]}>
          <Text style={styles.cellText}>{value[i] ?? ''}</Text>
        </View>
      ))}
    </View>
  );
}
/** R10 keypad — 3×4, white keys (HANDOFF: touches 54 r14 blanches, press scale .92). */
export function Keypad({ onKey, onBack }: { onKey: (d: string) => void; onBack: () => void }) {
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'back', '0', 'blank'];
  return (
    <View style={styles.keypad}>
      {keys.map((k, i) => {
        if (k === 'blank') return <View key={i} style={styles.keyBlank} />;
        const isBack = k === 'back';
        return (
          <Pressable key={i} style={({ pressed }) => [styles.key, pressed && styles.keyPressed]} onPress={() => (isBack ? onBack() : onKey(k))} accessibilityRole="button" accessibilityLabel={isBack ? t('drop.effacer') : k}>
            {/* planche R10: « ⌫ ». U+232B is not in the Bricolage subset (nor in
                Google's Bricolage), so it renders via the platform symbol fallback —
                identical to the planche's browser fallback. */}
            <Text style={styles.keyText}>{isBack ? '⌫' : k}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const CARD_HAIR = 1;
const styles = StyleSheet.create({
  headerWrap: { backgroundColor: C.card, borderBottomWidth: CARD_HAIR, borderBottomColor: C.hairline },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: L.outerInsetDp, paddingVertical: 8, minHeight: L.headerMinDp, backgroundColor: C.card },
  headerTitles: { flex: 1 },
  wordmark: { fontFamily: displayFace(800), fontSize: 22, fontWeight: '800', color: C.accent },
  headerSub: { fontFamily: textFace(400), fontSize: 14, fontWeight: '400', color: C.sub },
  backChip: { alignSelf: 'flex-start', paddingHorizontal: L.outerInsetDp, minHeight: L.interactiveMinDp, justifyContent: 'center' },
  backChipText: { ...ty('caps'), color: C.accentDeepAlt },
  account: { minWidth: L.interactiveMinDp, minHeight: L.interactiveMinDp, paddingHorizontal: 12, borderRadius: rad('button'), backgroundColor: C.accentSoft, alignItems: 'center', justifyContent: 'center' },
  accountText: { fontFamily: textFace(700), fontSize: TAILLE.boutonCalme, fontWeight: '700', color: C.accentDeepAlt },

  posterTitle: { fontFamily: displayFace(800), fontSize: TAILLE.titre, fontWeight: '800', letterSpacing: TAILLE.titre * -0.02, color: C.ink },
  surface: { backgroundColor: C.card, borderRadius: rad('card'), borderWidth: CARD_HAIR, borderColor: C.hairline, padding: 17, gap: 10 },
  surfaceAccent: { backgroundColor: C.tintCard, borderWidth: 1.5, borderColor: C.accent, shadowColor: C.accent, shadowOpacity: 0.3, shadowRadius: 18, shadowOffset: { width: 0, height: 12 }, elevation: 5 },
  surfaceInk: { backgroundColor: DARK.band, borderWidth: 0 },

  secondary: { minHeight: L.interactiveMinDp, borderRadius: rad('buttonSecondary'), borderWidth: 1.5, borderColor: C.hairlineInput, backgroundColor: 'transparent', alignItems: 'center', justifyContent: 'center', paddingHorizontal: GEO.paddingPx },
  secondaryText: { fontFamily: textFace(700), fontSize: TAILLE.boutonCalme, fontWeight: '700', color: C.sub },
  danger: { minHeight: L.primaryMinDp, borderRadius: rad('button'), borderWidth: 2, borderColor: C.dangerBorder, backgroundColor: 'transparent', alignItems: 'center', justifyContent: 'center', paddingHorizontal: GEO.paddingPx },
  dangerText: { fontFamily: displayFace(800), fontSize: TAILLE.bouton, fontWeight: '800', color: C.dangerFg },

  pending: { backgroundColor: C.card, borderRadius: rad('card'), borderWidth: CARD_HAIR, borderColor: C.hairline, padding: 16, gap: 11 },
  pendingTitle: { ...ty('caps'), color: C.ink },
  pendingText: { ...ty('body', 'max'), color: C.sub },
  offlineBanner: { flexDirection: 'row', alignItems: 'center', gap: 9, backgroundColor: C.warnBg, paddingVertical: 9, paddingHorizontal: GEO.paddingPx },
  offlineDot: { width: 8, height: 8, borderRadius: rad('pill'), backgroundColor: C.warnFgAlt },
  offlineBannerText: { ...ty('body', 'min'), color: C.warnFg, flex: 1, fontWeight: '600' },

  // ── R4 le repère + la voix ──
  landmark: { backgroundColor: C.card, borderRadius: rad('card'), borderWidth: 1.5, borderColor: C.accent, overflow: 'hidden', shadowColor: C.accent, shadowOpacity: 0.3, shadowRadius: 18, shadowOffset: { width: 0, height: 12 }, elevation: 5 },
  landmarkHead: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingVertical: 11, borderBottomWidth: CARD_HAIR, borderBottomColor: C.hairline },
  landmarkZone: { fontFamily: textFace(700), fontSize: TAILLE.appui, fontWeight: '700', color: C.ink, flex: 1 },
  specimenBadge: { backgroundColor: C.paper, borderRadius: rad('button'), paddingVertical: 4, paddingHorizontal: 8 },
  specimenText: { fontFamily: textFace(700), fontSize: TAILLE.appui, fontWeight: '700', color: C.sub },
  landmarkBody: { padding: 16, gap: 4 },
  landmarkLabel: { fontFamily: textFace(700), fontSize: TAILLE.appui, fontWeight: '700', color: C.sub, marginTop: 7 },
  landmarkRepere: { fontFamily: displayFace(800), fontSize: 22, fontWeight: '800', lineHeight: 22 * 1.15, color: C.ink },
  landmarkIndications: { ...ty('body', 'max'), color: C.body },
  voiceRow: { flexDirection: 'row', alignItems: 'center', gap: 11, marginTop: 13, padding: 9, minHeight: L.interactiveMinDp, borderRadius: rad('button'), borderWidth: CARD_HAIR, borderColor: C.hairlineInput, backgroundColor: C.tintCard },
  voiceGlyph: { width: 38, height: 38, borderRadius: rad('button'), backgroundColor: C.accent, alignItems: 'center', justifyContent: 'center' },
  voiceLabel: { fontFamily: textFace(700), fontSize: TAILLE.bouton, fontWeight: '700', color: C.ink, flex: 1 },
  voiceTime: { fontFamily: textFace(700), fontSize: TAILLE.appui, fontWeight: '700', color: C.ink, fontVariant: ['tabular-nums'] },
  itineraireAide: { ...ty('body', 'min'), color: C.sub, marginTop: 6 },

  // ── R5 check row · R7 seal card ──
  checkRow: { flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: L.interactiveMinDp, paddingVertical: 9 },
  checkLabel: { ...ty('row'), color: C.ink, flex: 1 },
  checkLabelOn: { color: C.accent },
  checkBtn: { width: 40, height: 40, borderRadius: rad('button'), alignItems: 'center', justifyContent: 'center' },
  checkBtnOff: { borderWidth: 1, borderColor: C.hairlineInput, backgroundColor: C.card },
  checkBtnOn: { borderWidth: 2, borderColor: C.accent, backgroundColor: C.accentSoft },
  // The code is read out loud, so it is never cut: on a narrow phone its caption goes under it.
  sealCard: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 11, backgroundColor: C.card, borderRadius: rad('card'), borderWidth: 1.5, borderColor: C.accent, paddingVertical: 14, paddingHorizontal: 16 },
  sealCode: { fontFamily: displayFace(800), fontSize: 21, fontWeight: '800', letterSpacing: 21 * 0.1, color: C.ink, fontVariant: ['tabular-nums'], flexGrow: 1 },
  sealLabel: { ...ty('caps'), color: C.sub, textTransform: 'none' },
  codeCarte: { backgroundColor: C.tintCard, borderRadius: rad('card'), paddingVertical: 14, paddingHorizontal: L.outerInsetDp, gap: 8 },
  codeCarteNom: { ...ty('row'), color: C.ink },
  codeCarteCode: { fontFamily: displayFace(800), fontSize: 21, fontWeight: '800', letterSpacing: 21 * 0.1, color: C.accent, fontVariant: ['tabular-nums'] },
  // R9 inspection chrono — a gold-tinted card; the mm:ss reads as the clock (18/800
  // tabular, so the width never jitters as it ticks). Display only; no franc, no seal.
  chronoCard: { backgroundColor: C.tintCard, borderRadius: rad('card'), borderWidth: 1.5, borderColor: C.accent, paddingVertical: 14, paddingHorizontal: 16, gap: 8 },
  chronoRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 11 },
  chronoLabel: { ...ty('caps'), color: C.accentDeepAlt },
  chronoTime: { fontFamily: displayFace(800), fontSize: 18, fontWeight: '800', color: C.ink, fontVariant: ['tabular-nums'] },
  chronoNote: { ...ty('body', 'max'), color: C.body },
  // R4/R8 relais « barre encre » — the active masked-call bar: dark ink surface
  // (DARK.band, the same ink as the SOS/relay family), gold dots, light caps
  // privacy line, a warm-surface « Raccrocher » pill. All tokens, no hex.
  relaisBar: { alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', gap: 11, backgroundColor: DARK.band, borderRadius: rad('card'), paddingVertical: 12, paddingHorizontal: 16 },
  relaisDots: { flexDirection: 'row', gap: 5 },
  relaisDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: C.accentSoft },
  relaisPrivacy: { ...ty('caps'), color: DARK.bandText, flex: 1 },
  relaisHangUp: { backgroundColor: C.card, borderRadius: rad('pill'), paddingVertical: 8, paddingHorizontal: 14 },
  relaisHangUpText: { ...ty('pill'), color: C.ink },
  proofSeal: { width: 78, height: 78, borderRadius: rad('pill'), backgroundColor: C.okBg, alignItems: 'center', justifyContent: 'center', shadowColor: C.okBg, shadowOpacity: 0.5, shadowRadius: 20, shadowOffset: { width: 0, height: 14 }, elevation: 6 },
  celScrim: { ...StyleSheet.absoluteFill, backgroundColor: DARK.celebrationScrim, alignItems: 'center', justifyContent: 'center', gap: 20, paddingHorizontal: 32 },
  celRule: { width: 132, height: 0, borderTopWidth: 3, borderStyle: 'dashed', borderColor: C.okBg },
  // The named ending, ON the scrim. Stretched so the CTA keeps its full width
  // and its ≥44 px target inside the scrim's own horizontal padding.
  celAction: { alignSelf: 'stretch', gap: 11 },
  // Supporting line on the DARK ground — `body`'s ink is for light surfaces and
  // would read as near-black on near-black here, so this takes the band's text.
  celNote: { ...ty('body', 'max'), color: DARK.bandText, textAlign: 'center' },
  celSealWrap: { alignItems: 'center' },
  celTitle: { fontFamily: displayFace(800), fontSize: TAILLE.titreMax, fontWeight: '800', letterSpacing: TAILLE.titreMax * 0.02, color: DARK.bandText, textAlign: 'center' },
  celSub: { fontFamily: textFace(700), fontSize: TAILLE.appui, fontWeight: '700', color: C.okBg, textAlign: 'center' },

  chip: { alignSelf: 'flex-start', paddingVertical: 4, paddingHorizontal: 9, borderRadius: rad('pill') },
  chipText: { ...ty('pill') },

  row: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: C.card, borderRadius: rad('card'), borderWidth: CARD_HAIR, borderColor: C.hairline, padding: 14, minHeight: 64 },
  rowMutedCard: { backgroundColor: C.dim, borderColor: C.hairlineStrong },

  // ── R2 course card (planche R2 lines 107–138): editorial card, no glyph tile ──
  screenTitle: { fontFamily: displayFace(800), fontSize: TAILLE.titre, fontWeight: '800', letterSpacing: TAILLE.titre * -0.02, color: C.ink },
  courseCard: { borderRadius: rad('tile'), backgroundColor: C.card, paddingVertical: 15, paddingHorizontal: 16 },
  courseProposed: {
    borderWidth: 1.5, borderColor: C.accent, paddingLeft: 20,
    // the gold glow (planche box-shadow 0 16 36 -18 accent@.35); RN has no negative
    // spread, so an accent-tinted drop shadow approximates it.
    shadowColor: C.accent, shadowOpacity: 0.35, shadowRadius: 18, shadowOffset: { width: 0, height: 12 }, elevation: 6,
  },
  courseActive: { borderWidth: CARD_HAIR, borderColor: C.hairline },
  courseDone: { borderWidth: CARD_HAIR, borderColor: C.hairline, backgroundColor: C.tintCard, opacity: 0.7 },
  courseBar: { position: 'absolute', left: 0, top: 14, bottom: 14, width: 4, borderTopRightRadius: 4, borderBottomRightRadius: 4, backgroundColor: C.accent },
  courseTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  courseCode: { fontFamily: textFace(700), fontSize: TAILLE.appui, fontWeight: '700', color: C.sub, fontVariant: ['tabular-nums'] },
  courseDeadline: { marginLeft: 'auto', fontFamily: textFace(700), fontSize: TAILLE.appui, fontWeight: '700', color: C.accentDeepAlt, fontVariant: ['tabular-nums'] },
  courseTitle: { marginTop: 8, fontFamily: textFace(700), fontSize: TAILLE.corps, fontWeight: '700', color: C.ink },
  courseTitleDone: { fontFamily: textFace(600), fontSize: TAILLE.appui, fontWeight: '600', color: C.sub },
  courseSub: { marginTop: 2, fontFamily: textFace(400), fontSize: TAILLE.appui, fontWeight: '400', color: C.sub },
  pill: { alignSelf: 'flex-start', paddingVertical: 4, paddingHorizontal: 8, borderRadius: rad('pill') },
  pillText: { fontFamily: textFace(700), fontSize: TAILLE.appui, fontWeight: '700' },
  lineagePill: { alignSelf: 'flex-start', paddingVertical: 3, paddingHorizontal: 7, borderRadius: rad('pill'), borderWidth: CARD_HAIR, borderColor: C.accentDeep },
  lineagePillText: { fontFamily: textFace(700), fontSize: TAILLE.appui, fontWeight: '700', color: C.accentDeepAlt },
  // ── long-status adaptation: full-width, sentence-case, WRAPPING (never clips) ──
  statusLine: { marginTop: 8, gap: 6 }, // column: alignSelf 'stretch' children fill the card width
  pillFull: { alignSelf: 'stretch', paddingVertical: 6, paddingHorizontal: 10, borderRadius: rad('tile') },
  pillTextFull: { fontFamily: textFace(700), fontSize: TAILLE.appui, fontWeight: '700', lineHeight: TAILLE.appui * 1.4 },
  lineagePillFull: { alignSelf: 'stretch', paddingVertical: 6, paddingHorizontal: 10, borderRadius: rad('tile'), borderWidth: CARD_HAIR, borderColor: C.accentDeep },
  lineagePillTextFull: { fontFamily: textFace(700), fontSize: TAILLE.appui, fontWeight: '700', color: C.accentDeepAlt, lineHeight: TAILLE.appui * 1.4 },

  glyphTile: { width: 44, height: 44, borderRadius: rad('tile'), backgroundColor: C.accent, alignItems: 'center', justifyContent: 'center' },
  glyphTileMuted: { backgroundColor: C.hairlineStrong },
  rowBody: { flex: 1, gap: 2 },
  rowCode: { ...ty('caps'), color: C.sub },
  rowTitle: { ...ty('row'), color: C.ink },
  rowMeta: { ...ty('body', 'min'), color: C.sub },
  rowChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4 },
  chevron: { fontFamily: displayFace(700), fontSize: 24, color: C.hairlineStrong },
  pressed: { opacity: 0.9, transform: [{ scale: 0.98 }] },

  dock: { flexDirection: 'row', alignItems: 'stretch', backgroundColor: C.card, borderTopWidth: CARD_HAIR, borderTopColor: C.hairline },
  dockNav: { flex: 1, flexDirection: 'row' },
  dockTab: { flex: 1, minHeight: L.interactiveMinDp, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8, paddingBottom: 8, gap: 6 },
  dockIndicator: { alignSelf: 'stretch', height: 3, marginHorizontal: 12, borderRadius: 2, backgroundColor: 'transparent' },
  dockIndicatorOn: { backgroundColor: C.accent },
  dockLabel: { fontFamily: textFace(600), fontSize: 14, fontWeight: '600', color: C.sub, textAlign: 'center' },
  dockLabelOn: { fontFamily: textFace(700), fontWeight: '700', color: C.accent },
  dockCaption: { flex: 1, alignSelf: 'center', paddingHorizontal: L.outerInsetDp, fontFamily: textFace(400), fontSize: 14, fontWeight: '400', color: C.sub },
  notice: { borderRadius: rad('card'), paddingVertical: 14, paddingHorizontal: L.outerInsetDp, gap: 6 },
  noticeText: { ...ty('body', 'max') },
  factTitle: { ...ty('body', 'max'), fontFamily: textFace(700), fontWeight: '700', color: C.ink },
  factLine: { ...ty('body', 'max'), color: C.sub },
  stages: { flexDirection: 'row', gap: 8 },
  // Each column starts from its own word, never from a quarter of the row: at 320 dp « Ramassage » is wider than that.
  stage: { flexGrow: 1, flexShrink: 1, gap: 6 },
  stageBar: { height: 4, borderRadius: 2, backgroundColor: C.hairline },
  stageBarOn: { backgroundColor: C.accent },
  // 14 sp and wrapping (pack 08): a long name grows the row, never shrinks.
  stageLabel: { fontFamily: textFace(600), fontSize: 14, fontWeight: '600', color: C.sub },
  stageLabelOn: { fontFamily: textFace(700), fontWeight: '700', color: C.accent },
  dockSafety: { minWidth: L.safetyRegionMinWidthDp, paddingHorizontal: 8, paddingTop: 8, borderLeftWidth: CARD_HAIR, borderLeftColor: C.hairline, alignItems: 'center', justifyContent: 'center' },
  overline: { ...ty('caps'), color: C.sub },
  centerText: { textAlign: 'center' },
  empty: { alignItems: 'center', paddingVertical: 40, gap: 8 },
  emptyTitle: { ...ty('view'), color: C.ink, textAlign: 'center' },
  emptyHint: { ...ty('body', 'max'), color: C.sub, textAlign: 'center' },

  body: { ...ty('body', 'max'), color: C.body },

  primary: {
    minHeight: L.primaryMinDp, borderRadius: rad('button'), backgroundColor: C.accent, alignItems: 'center', justifyContent: 'center', paddingHorizontal: GEO.paddingPx,
    shadowColor: C.accent, shadowOpacity: 0.4, shadowRadius: 15, shadowOffset: { width: 0, height: 8 }, elevation: 4,
  },
  primaryDisabled: { backgroundColor: C.disabledCta, shadowOpacity: 0, elevation: 0 },
  primaryText: { fontFamily: displayFace(800), fontSize: TAILLE.bouton, fontWeight: '800', color: C.onAccent },
  ghost: { minHeight: L.interactiveMinDp, borderRadius: rad('buttonSecondary'), borderWidth: 1.5, borderColor: C.hairlineStrong, backgroundColor: C.card, alignItems: 'center', justifyContent: 'center', paddingHorizontal: GEO.paddingPx },
  ghostText: { ...ty('row'), color: C.sub },

  cells: { flexDirection: 'row', gap: 8, justifyContent: 'center' },
  cell: { width: 44, height: 54, borderRadius: rad('button'), borderWidth: 1.5, borderColor: C.hairlineInput, backgroundColor: C.card, alignItems: 'center', justifyContent: 'center' },
  cellActive: { borderWidth: 2, borderColor: C.accent },
  cellText: { fontFamily: displayFace(800), fontSize: 24, fontWeight: '800', color: C.ink, fontVariant: ['tabular-nums'] },
  keypad: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'center', maxWidth: 3 * 54 + 2 * 8 + 40, alignSelf: 'center' },
  key: { width: 54, height: 54, borderRadius: rad('button'), borderWidth: CARD_HAIR, borderColor: C.hairline, backgroundColor: C.card, alignItems: 'center', justifyContent: 'center' },
  keyBlank: { width: 54, height: 54 },
  keyPressed: { transform: [{ scale: 0.92 }], backgroundColor: C.dim },
  keyText: { fontFamily: displayFace(700), fontSize: 22, fontWeight: '700', color: C.ink },
});
