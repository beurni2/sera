import { AccessibilityInfo, Animated, Easing, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useEffect, useRef, useState } from 'react';
import { alpha, C, GEO, L, motionOf, rad, TAILLE, ty } from './faso';
import { displayFace, textFace } from './faso-fonts';
import { DessusTape } from './garde-tape';
import { useReducedMotion } from './reduced-motion';
import { IconSos } from './icons';
import { FasoHeader, HAUT_SYSTEME, Notice, PrimaryButton, ScreenTitle, SecondaryButton, useBasSysteme, type NoticeTone } from './faso-kit';

/**
 * Séra R4 phase 8 · the SOS page (pack R69–R74, « Safety sheet »). A light
 * full page over everything, the dock included: the « Séra » wordmark, the
 * title of the state, « Votre sécurité passe avant la livraison. », the one
 * notice saying what is true now, the immediate-help line, the actions, and
 * « La garde ne change pas. » where the dock was.
 *
 * The state machine and the honesty contract are unchanged: opening sends
 * nothing, firing is a deliberate HOLD (the app's timer, `SOS_HOLD_MS`), queued
 * shows NO acknowledgment (offline never lies), and the demo's stand-in ack is
 * a clearly-marked « (aperçu) » the rider never presses on a wired build. The
 * words of each state come from the app, which knows what Séra answered.
 */

export type SosState = 'closed' | 'confirm' | 'queued' | 'raised' | 'escalated' | 'acknowledged' | 'over';

/** How long the hold lasts before the alert fires. The app's timer and the
 *  bar that fills under the finger read this one number. */
export const SOS_HOLD_MS = 650;

/** The SOS target — in the dock's own region on every screen, one gesture,
 * unmissable yet not accidental (opening only reveals the page; firing is a
 * deliberate hold). */
export function SosButton({
  label, nom, onOpen, ref,
}: { label: string; nom: string; onOpen: () => void; ref?: React.Ref<React.ComponentRef<typeof Pressable>> | undefined }) {
  return (
    <Pressable
      ref={ref}
      style={({ pressed }) => [styles.button, pressed && styles.pressed]}
      onPress={onOpen}
      accessibilityRole="button"
      accessibilityLabel={nom}
    >
      <IconSos size={ty('caps').fontSize} color={C.dangerFg} />
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

/** One state's title and the lines of its notice. */
export interface SosPage {
  readonly title: string;
  readonly notice: readonly string[];
}

export interface SosStrings {
  brand: string; lead: string; aide: string; footer: string;
  confirm: SosPage; hold: string; holdAide: string;
  /** Said on the hold while the finger is down, when the bar cannot move. */
  holding: string;
  queued: SosPage; raised: SosPage; escalated: SosPage; acknowledged: SosPage; over: SosPage;
  previewAck: string; previewAckEscalated: string; safe: string; close: string; retry: string;
}

export function SosSheet({
  state, strings, onHoldStart, onHoldEnd, onCancel, onRetry, onSandboxAck, onSafe, onClose, invocateur,
}: {
  state: SosState;
  strings: SosStrings;
  onHoldStart: () => void; onHoldEnd: () => void; onCancel: () => void;
  /** Sends the SAME alert again. Only given while Séra has not taken it and
   *  the phone is online; never a second alert. */
  onRetry?: (() => void) | undefined;
  /**
   * ⚠ OPTIONAL, AND ABSENT ON A WIRED BUILD (verifier blocker A2). This is the
   * demo's stand-in for a dispatcher answering. When it is not supplied, no
   * ack button renders at all — because on a build a real rider signs into
   * there is a real dispatcher and a real acknowledgement, and nothing here
   * may stand in for either. A tap that says « Quelqu'un arrive pour vous »
   * when nobody has seen the alert is the worst sentence this app can show.
   */
  onSandboxAck?: (() => void) | undefined;
  onSafe: () => void; onClose: () => void;
  /** The control that opened the page: a screen reader is put back on it when
   *  the page closes (pack 02/09). */
  invocateur?: { readonly current: React.ComponentRef<typeof Pressable> | null } | undefined;
}) {
  const reduced = useReducedMotion();
  const bas = useBasSysteme();
  const slide = useRef(new Animated.Value(state === 'closed' ? 1 : 0)).current;
  const opened = state !== 'closed';
  /** Pack 09: a sheet takes a screen reader inside, on its title, and gives it
   *  back to the control that opened it — once each way, never on a refresh. */
  const titre = useRef<React.ComponentRef<typeof Text>>(null);
  const etaitOuverte = useRef(opened);
  useEffect(() => {
    const avant = etaitOuverte.current;
    etaitOuverte.current = opened;
    if (opened && !avant && titre.current !== null) AccessibilityInfo.sendAccessibilityEvent(titre.current, 'focus');
    const retour = invocateur?.current ?? null;
    if (!opened && avant && retour !== null) AccessibilityInfo.sendAccessibilityEvent(retour, 'focus');
  }, [opened, invocateur]);
  useEffect(() => {
    if (!opened) return;
    if (reduced) { slide.setValue(0); return; }
    const m = motionOf('fpUp');
    slide.setValue(1);
    Animated.timing(slide, { toValue: 0, duration: m.durationMs, easing: bez(m.timingFunction), useNativeDriver: true }).start();
  }, [opened, reduced, slide]);
  if (state === 'closed') return null;
  const translateY = slide.interpolate({ inputRange: [0, 1], outputRange: [0, 44] });
  const page = strings[state];
  // Before the hold the notice is a plain fact (nothing is sent); after it,
  // everything short of a closed incident is still awaited.
  const tone: NoticeTone = state === 'confirm' || state === 'over' ? 'info' : 'warn';
  const awaited = state === 'raised' || state === 'escalated';
  return (
    // SECOND-TAP-1: on this page no button ever makes him wait.
    <DessusTape.Provider value={null}>
    <Animated.View style={[styles.page, { transform: [{ translateY }] }]} accessibilityViewIsModal>
      <FasoHeader title={strings.brand} />
      {/* The page reflows with large text: the words and the actions scroll
          together under the wordmark; the footer stays where the dock was. */}
      <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
      <View style={styles.body}>
        <ScreenTitle ref={titre}>{page.title}</ScreenTitle>
        <Text style={styles.lead}>{strings.lead}</Text>
        {page.notice.length > 0 && <Notice tone={tone} lines={page.notice} live={state !== 'confirm'} />}
        <Text style={styles.lead}>{strings.aide}</Text>
      </View>
      <View style={styles.actions}>
        {state === 'confirm' && (
          <>
            <HoldButton label={strings.hold} tenant={strings.holding} aide={strings.holdAide} onHoldStart={onHoldStart} onHoldEnd={onHoldEnd} reduced={reduced} />
            <SecondaryButton label={strings.close} onPress={onCancel} />
          </>
        )}
        {/* Offline law: queued = pending. NO acknowledgment is shown or reachable.
            Closing only closes the page: the alert stays queued on the phone. */}
        {state === 'queued' && <PrimaryButton label={strings.close} onPress={onCancel} />}
        {awaited && onSandboxAck !== undefined && (
          <SandboxAck label={state === 'raised' ? strings.previewAck : strings.previewAckEscalated} onPress={onSandboxAck} />
        )}
        {/* A wired build has no stand-in ack, so this is the rider's way out.
            Closing only closes the page: the alert stays open on Séra's board. */}
        {awaited && onSandboxAck === undefined && (
          onRetry !== undefined ? (
            <>
              <PrimaryButton label={strings.retry} onPress={onRetry} />
              <SecondaryButton label={strings.close} onPress={onCancel} />
            </>
          ) : (
            <PrimaryButton label={strings.close} onPress={onCancel} />
          )
        )}
        {state === 'acknowledged' && <PrimaryButton label={strings.safe} onPress={onSafe} />}
        {state === 'over' && <PrimaryButton label={strings.close} onPress={onClose} />}
      </View>
      </ScrollView>
      <View style={[styles.footer, { paddingBottom: bas }]}>
        <Text style={styles.footerText}>{strings.footer}</Text>
      </View>
    </Animated.View>
    </DessusTape.Provider>
  );
}

/**
 * The hold. The finger down arms the app's timer and fills the bar over the
 * same `SOS_HOLD_MS`; lifted early, both stop and the bar empties. Under
 * reduced motion the bar stays empty, so the words say it is counting
 * (« Maintenez… ») while the finger is down — the hold itself is unchanged.
 */
function HoldButton({
  label, tenant, aide, onHoldStart, onHoldEnd, reduced,
}: { label: string; tenant: string; aide: string; onHoldStart: () => void; onHoldEnd: () => void; reduced: boolean }) {
  const fill = useRef(new Animated.Value(0)).current;
  const [tenu, setTenu] = useState(false);
  const tenir = () => {
    setTenu(true);
    fill.stopAnimation();
    fill.setValue(0);
    if (!reduced) Animated.timing(fill, { toValue: 1, duration: SOS_HOLD_MS, easing: Easing.linear, useNativeDriver: true }).start();
    onHoldStart();
  };
  const lacher = () => {
    setTenu(false);
    fill.stopAnimation();
    fill.setValue(0);
    onHoldEnd();
  };
  // What the button says is what a screen reader says: « Maintenez… » while held.
  const texte = reduced && tenu ? tenant : label;
  return (
    <Pressable
      style={({ pressed }) => [styles.hold, pressed && styles.pressed]}
      onPressIn={tenir}
      onPressOut={lacher}
      accessibilityRole="button"
      accessibilityLabel={texte}
      // A screen reader's own gesture for a hold; the hold itself is unchanged.
      accessibilityHint={aide}
    >
      {/* Grows from the left edge by scale, never by width: no layout moves. */}
      <Animated.View style={[styles.holdFill, { transform: [{ scaleX: fill }] }]} pointerEvents="none" />
      <Text style={styles.holdText}>{texte}</Text>
    </Pressable>
  );
}

/** The inbound ack STAND-IN — dashed + dimmed « (aperçu) », never the rider's own
 * hand; drives the store's acknowledgeSos which throws on a queued incident. */
function SandboxAck({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable style={({ pressed }) => [styles.previewAck, pressed && styles.pressed]} onPress={onPress} accessibilityRole="button">
      <Text style={styles.previewAckText}>{label}</Text>
    </Pressable>
  );
}

const bez = (tf: string): ((t: number) => number) => {
  const b = /cubic-bezier\(([^)]+)\)/.exec(tf)?.[1];
  if (b === undefined) return Easing.ease;
  const n = b.split(',').map((x) => Number(x.trim()));
  return Easing.bezier(n[0] ?? 0, n[1] ?? 0, n[2] ?? 1, n[3] ?? 1);
};

const styles = StyleSheet.create({
  // R4 pack 02: SOS sits in its own dock region — a 48 dp outlined danger
  // target with its label, not a floating disc over the content.
  button: {
    minWidth: L.interactiveMinDp, minHeight: L.interactiveMinDp, paddingHorizontal: 10, borderRadius: rad('button', 'min'),
    backgroundColor: C.dangerBg, borderWidth: 1.5, borderColor: C.dangerBorder, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 4,
  },
  buttonText: { ...ty('pill'), color: C.dangerFg, fontFamily: displayFace(800), fontSize: 14, fontWeight: '800' },
  pressed: { opacity: 0.9, transform: [{ scale: 0.97 }] },

  // Pack R69–R74: a whole page on the canvas, over the dock.
  // Under Android's status bar, never behind it (see HAUT_SYSTEME).
  page: { ...StyleSheet.absoluteFill, top: HAUT_SYSTEME, backgroundColor: C.paper },
  scroll: { flex: 1 },
  scrollContent: { flexGrow: 1 },
  body: { flexGrow: 1, paddingHorizontal: L.outerInsetDp, paddingTop: 20, paddingBottom: 20, gap: 14 },
  lead: { ...ty('body', 'max'), color: C.sub },
  actions: { paddingHorizontal: L.outerInsetDp, paddingBottom: 16, gap: 10 },
  // The pack's primary for the hold is red: the one danger action on the page.
  hold: {
    minHeight: L.primaryMinDp, borderRadius: rad('button'), backgroundColor: C.dangerFg, alignItems: 'center', justifyContent: 'center',
    paddingHorizontal: GEO.paddingPx, overflow: 'hidden',
  },
  holdFill: { ...StyleSheet.absoluteFill, transformOrigin: 'left', backgroundColor: alpha(C.ink, 0.3) },
  holdText: { fontFamily: displayFace(800), fontSize: TAILLE.bouton, fontWeight: '800', color: C.card },
  // Where the dock was: the one thing SOS never touches.
  footer: { backgroundColor: C.card, borderTopWidth: 1, borderTopColor: C.hairline, paddingHorizontal: L.outerInsetDp, paddingTop: 14 },
  footerText: { fontFamily: textFace(400), fontSize: 14, fontWeight: '400', color: C.sub },
  previewAck: {
    borderWidth: 1.5, borderColor: C.hairlineStrong, borderStyle: 'dashed', minHeight: L.interactiveMinDp, borderRadius: rad('button'),
    alignItems: 'center', justifyContent: 'center', opacity: 0.65,
  },
  previewAckText: { ...ty('pill'), color: C.sub },
});
