import { useState, useEffect, useRef } from 'react';
import { motion } from 'framer-motion';
import {
  Settings as SettingsIcon, Volume2, VolumeX, Music, Vibrate, Sparkles, Smile, Meh, Angry,
  LogOut, Trash2, TriangleAlert, Minus, Check, Type, Eye, Smartphone,
  Cloud, CloudUpload, CloudOff, HardDrive, ArrowLeftRight,
} from 'lucide-react';
import { Switch } from "@/components/ui/switch";
import { useGameStore } from '../stores/gameStore';
import { supabase } from '../utils/supabaseClient';
import { useDialog } from '@/hooks/useDialog';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { DOUBLE_PRESS_MS, ignoreKeyRepeat } from '@/lib/keyRepeat';
import { SCRIM_PAD } from '@/lib/safeArea';
import { Medallion, DialogClose } from '@/components/ui/game-chrome';
import { describeReset } from '@/lib/resetSummary';
import HouseRulesPicker from './HouseRulesPicker';
import { readHouseRule } from '@/lib/houseRules';
import {
  useCloudSave, describeSaveStatus, formatSavedAt, switchToBackupSave, saveNow,
} from '@/lib/cloudSave';
import AccountData from '@/components/AccountData';
import PatreonLink from '@/components/PatreonLink';
import { PATREON_COPY } from '@/lib/patreon';
import { isInstalled, listenForInstall } from '@/lib/pwa';
import {
  browserCanPush, disablePushSubscription, enablePushSubscription, loadNotificationPrefs,
  needsHomeScreen, pushConfigured, releasePushForSignOut, saveNotificationPrefs,
} from '@/lib/push/client';
import { PUSH_NOTES, PUSH_NOTE_FALLBACK, pushNote } from '@/lib/push/copy';

// The save's state, as an icon beside its words (describeSaveStatus).
const SAVE_ICON = {
  saved: Cloud,
  pending: CloudUpload,
  saving: CloudUpload,
  checking: CloudUpload,
  offline: CloudOff,
};

// Shape of every full-width action here. Plain <button>s, not the shadcn
// Button: its bg-primary is a utility and would beat a component-layer
// material.
const ACTION = `flex h-11 w-full items-center justify-center gap-2 rounded-xl font-display font-bold ${FOCUS_OUTLINE}`;

// The shadcn Switch recoloured for the room: a brass track when on, a dark
// recessed one when off, the white thumb marking the state in both. These are
// utilities, so tailwind-merge swaps them for the component's own bg-primary /
// bg-input / ring colours rather than fighting them. A Switch carries no
// material, so its focus stays the component's ring.
const SWITCH =
  'border-white/15 data-[state=checked]:border-brass-300/60 data-[state=checked]:bg-brass-400 ' +
  'data-[state=unchecked]:bg-night-950 focus-visible:ring-brass-300 focus-visible:ring-offset-night-800';

const SectionHeading = ({ children, tone = 'text-plush-300' }) => (
  <h3 className={`label-caps mb-2.5 ${tone}`}>{children}</h3>
);

// Declared at module scope, NOT inside Settings.
//
// Defining a component inside a render creates a brand-new component TYPE on
// every render, so React unmounts the previous subtree and mounts a fresh one
// instead of updating it. That destroys the DOM node the user is interacting
// with: pressing Enter on a difficulty button re-rendered Settings, remounted
// all three buttons, and dropped focus to <body> — a keyboard user lost their
// place on every single toggle. (An axe audit can't see this; it inspects a
// static snapshot, not focus across interactions.)
//
// The icon tile steps aside below 360px, where the label and its description
// need the width more than the row needs the ornament.
//
// `htmlFor` names the row's control (a Switch's id): the row is then its
// <label>, so a tap anywhere on it — the words included — toggles the switch,
// not just the 44px track at its end. The control takes its name and
// description from the row's text (`${htmlFor}-label` / `-desc`), through
// aria-labelledby and aria-describedby. Spans throughout, since a label
// holds phrasing content only.
//
// `wide` gives the control a line of its own below sm: a fader squeezed in
// beside its words was 136px of travel on a phone 390 wide.
const SettingRow = ({ icon: Icon, label, description, htmlFor, wide = false, children }) => {
  const Row = htmlFor ? 'label' : 'div';
  return (
    <Row
      htmlFor={htmlFor}
      className={`flex items-center justify-between gap-3 rounded-xl px-3.5 py-3.5 sm:gap-4 sm:px-4 ${
        wide ? 'flex-wrap gap-y-1 sm:flex-nowrap ' : ''}${
        htmlFor ? 'cursor-pointer transition-colors hover:bg-white/[0.03]' : ''}`}
    >
      <span className="flex min-w-0 items-center gap-3">
        <span
          aria-hidden="true"
          className="hidden h-9 w-9 shrink-0 place-items-center rounded-lg bg-brass-400/10 ring-1 ring-inset ring-brass-300/25 min-[360px]:grid"
        >
          <Icon className="h-[18px] w-[18px] text-brass-300" strokeWidth={2} />
        </span>
        <span className="block min-w-0">
          <span id={htmlFor && `${htmlFor}-label`} className="block font-display font-bold leading-tight text-plush-100">{label}</span>
          {description && (
            <span id={htmlFor && `${htmlFor}-desc`} className="mt-0.5 block text-[13px] leading-snug text-plush-300">{description}</span>
          )}
        </span>
      </span>
      {children}
    </Row>
  );
};

// `difficulty`/`setDifficulty` were closed over when this lived inside the
// component; hoisting means they arrive as props instead.
//
// One key of the difficulty switch (.seg-on / .seg-off in the .seg-well).
// Selected, the label and icon are brass on the glass key (brass-200 9.4:1,
// the description plush-200 7.3:1); the others are plush-200 / plush-300 on
// the recessed well, both above 7:1. Each line sets its own colour, so the
// key's own text colour never shows.
const DifficultyButton = ({ value, label, description, icon: Icon, difficulty, setDifficulty }) => {
  const selected = difficulty === value;
  return (
    <button
      type="button"
      onClick={() => setDifficulty(value)}
      aria-pressed={selected}
      className={`flex min-w-0 flex-col items-center gap-1 rounded-lg px-1.5 py-2.5 text-center transition-colors ${FOCUS_OUTLINE} ${
        selected ? 'seg-on' : 'seg-off'
      }`}
    >
      <Icon aria-hidden="true" className={`h-5 w-5 ${selected ? 'text-brass-300' : 'text-plush-300'}`} strokeWidth={2.2} />
      <span className={`font-display font-extrabold leading-tight ${selected ? 'text-brass-200' : 'text-plush-200'}`}>{label}</span>
      <span className={`text-xs leading-tight ${selected ? 'text-plush-200' : 'text-plush-300'}`}>{description}</span>
    </button>
  );
};

// The reset's two lists, deleted then kept (see describeReset). Inside the
// red confirmation panel; every line is text on that panel's dark red, with
// its own tone (red-100 / red-200 for what goes, emerald-200 for what stays).
const ResetSummary = ({ summary }) => (
  <div className="grid gap-3 text-sm leading-snug">
    <section aria-labelledby="reset-deletes">
      <h4 id="reset-deletes" className="label-caps mb-1.5 text-red-300">Deleted</h4>
      <ul className="space-y-1">
        {summary.deletes.map(({ label, after }) => (
          <li key={label} className="flex gap-2">
            <Minus aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-red-300" strokeWidth={2.4} />
            <span className="min-w-0 text-red-100">
              {label}
              {after && <span className="text-red-200">{` — ${after}`}</span>}
            </span>
          </li>
        ))}
      </ul>
    </section>
    <section aria-labelledby="reset-keeps">
      <h4 id="reset-keeps" className="label-caps mb-1.5 text-emerald-300">Kept</h4>
      <ul className="space-y-1">
        {summary.keeps.map((label) => (
          <li key={label} className="flex gap-2">
            <Check aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300" strokeWidth={2.6} />
            <span className="min-w-0 font-semibold text-emerald-100">{label}</span>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-red-100">{summary.note}</p>
    </section>
  </div>
);

const TEXT_SIZES = [
  { id: 'default', label: 'Default' },
  { id: 'large', label: 'Large' },
  { id: 'larger', label: 'Larger' },
];

// The install offer arrives later than the dialog, and only in browsers that
// have one. iOS never fires it; the share-sheet line is the way there.
const InstallBlock = () => {
  const [installed, setInstalled] = useState(() => isInstalled());
  const [offer, setOffer] = useState(null);
  useEffect(() => listenForInstall(setOffer), []);
  useEffect(() => {
    const onChange = () => setInstalled(isInstalled());
    window.addEventListener('visibilitychange', onChange);
    return () => window.removeEventListener('visibilitychange', onChange);
  }, []);
  const ios = typeof navigator !== 'undefined' && /iPad|iPhone|iPod/.test(navigator.userAgent);
  if (installed) {
    return <p className="text-sm text-plush-200">The bar is already on this home screen. Try explaining the icon.</p>;
  }
  return (
    <div>
      {offer ? (
        <button
          type="button"
          className={`${ACTION} btn-glass`}
          onClick={async () => {
            const outcome = await offer.prompt();
            if (outcome === 'accepted') setInstalled(true);
            // The prompt is one use. listenForInstall clears every offer,
            // this one included, so a second tap is not left looking live.
          }}
        >
          <Smartphone aria-hidden="true" className="h-4 w-4" strokeWidth={2.2} />
          Take the bar home
        </button>
      ) : (
        <p className="text-sm leading-snug text-plush-200">
          {ios
            ? 'Open the share menu and choose Add to Home Screen. Then the bar comes home with you.'
            : 'If the browser offers to install this site, take it. The icon is harder to explain than the habit.'}
        </p>
      )}
    </div>
  );
};

const PingSwitch = ({ id, label, description, checked, onChange, disabled }) => (
  <SettingRow icon={Smartphone} label={label} description={description} htmlFor={id}>
    <Switch
      checked={checked}
      onCheckedChange={onChange}
      disabled={disabled}
      id={id}
      aria-labelledby={`${id}-label`}
      aria-describedby={`${id}-desc`}
      className={SWITCH}
    />
  </SettingRow>
);

// Permission is asked here, on the tap, never when Settings opens.
const NotificationBlock = () => {
  const [prefs, setPrefs] = useState(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  // Why the account's choices could not be read, and how often it was asked.
  const [unread, setUnread] = useState('');
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    let dead = false;
    setUnread('');
    loadNotificationPrefs().catch(() => ({ ok: false, reason: 'failed' })).then((result) => {
      if (dead) return;
      if (result.ok === false) {
        setUnread(result.reason === 'unavailable' ? PUSH_NOTES.unavailable : 'The bar could not read your pings. Nothing has changed.');
        return;
      }
      setPrefs({
        enabled: Boolean(result.enabled),
        friendsOnline: result.friends_online !== false,
        challenges: result.challenges !== false,
        yourTurn: result.your_turn !== false,
        quietEnabled: result.quiet_enabled !== false,
        quietStart: result.quiet_start,
        quietEnd: result.quiet_end,
      });
    });
    return () => { dead = true; };
  }, [asked]);

  const write = async (next, subscribe) => {
    if (busy) return;
    setBusy(true);
    setNote('');
    try {
      if (subscribe && next.enabled) {
        if (needsHomeScreen()) {
          setNote(PUSH_NOTES.install);
          return;
        }
        // Each refusal has its own line (src/lib/push/copy.js): 'install' and
        // 'denied' from the browser, 'slow', 'missing' and 'unsupported' from
        // the account, and one for an answer this page has not heard of.
        let sub;
        try {
          sub = await enablePushSubscription();
        } catch (failure) {
          // A browser can refuse outright instead of answering: pushManager
          // .subscribe() rejects where the push service is off (Brave without
          // Google's, a private window), and a throw has no reason to look up.
          // Left alone it was an unhandled rejection, and the switch snapped
          // back without a word.
          console.error('Turning pings on failed:', failure);
          setNote(PUSH_NOTE_FALLBACK);
          return;
        }
        if (sub.ok === false) {
          setNote(pushNote(sub.reason));
          return;
        }
      }
      if (!next.enabled) await disablePushSubscription();
      const saved = await saveNotificationPrefs(next);
      if (saved.ok === false) {
        setNote(saved.reason === 'unavailable' ? PUSH_NOTES.unavailable : 'The bar could not save that.');
        return;
      }
      setPrefs(next);
    } finally {
      setBusy(false);
    }
  };

  if (!pushConfigured()) {
    return <p className="text-sm leading-snug text-plush-200">Pings are not switched on for this bar yet.</p>;
  }
  if (!prefs) {
    return (
      <div>
        <p role="status" className="text-sm leading-snug text-plush-200">{unread || 'Checking the bell.'}</p>
        {/* It stays while the next try is out, so a press does not take the
            focus away with it. */}
        {(unread || asked > 0) && (
          <button
            type="button"
            aria-disabled={!unread}
            onClick={() => { if (unread) setAsked((times) => times + 1); }}
            className={`${ACTION} btn-glass mt-2 aria-disabled:cursor-wait aria-disabled:opacity-60`}
          >
            Try again
          </button>
        )}
      </div>
    );
  }
  const home = needsHomeScreen();
  return (
    <div>
      {home && (
        <p className="mb-2 text-sm leading-snug text-plush-200">
          Add to Home Screen to get pings. Safari only rings an installed app.
        </p>
      )}
      {!browserCanPush() && !home && (
        <p className="mb-2 text-sm leading-snug text-plush-200">This browser does not take pings.</p>
      )}
      <div className="panel-glass rounded-xl">
        <PingSwitch
          id="ping-master"
          label="Pings"
          description="Off until you say so. Nothing asks on its own."
          checked={prefs.enabled}
          disabled={busy}
          onChange={(enabled) => write({ ...prefs, enabled }, true)}
        />
        <PingSwitch
          id="ping-online"
          label="They walked in"
          description="Once every few hours, not every time they blink."
          checked={prefs.enabled && prefs.friendsOnline}
          disabled={busy || !prefs.enabled}
          onChange={(friendsOnline) => write({ ...prefs, friendsOnline })}
        />
        <PingSwitch
          id="ping-challenge"
          label="Dares"
          description="A pal dares you, or accepts your friend request."
          checked={prefs.enabled && prefs.challenges}
          disabled={busy || !prefs.enabled}
          onChange={(challenges) => write({ ...prefs, challenges })}
        />
        {/* There is no "Your turn" row because nothing sends one: push_your_turn
            has no caller, so a switch for it promised a ping that never came.
            The choice itself stays in `prefs` and goes back to the account as it
            was read, so a player who had turned it off still has it off on the
            day a match sends it. Settings.pings.test.jsx fails, and says to add
            the row back, the moment the SQL does send one. */}
      </div>
      {note && <p role="status" className="mt-2 text-sm text-plush-200">{note}</p>}
    </div>
  );
};

// The number is for the eye: a screen reader has it from the input.
const Fader = ({ id, icon, label, description, value, onChange }) => {
  const percent = `${Math.round(value * 100)}%`;
  return (
    <SettingRow icon={icon} label={label} description={description} htmlFor={id} wide>
      <span className="flex w-full shrink-0 items-center gap-3 sm:w-auto">
        <input
          id={id}
          type="range"
          min="0"
          max="100"
          step="5"
          value={Math.round(value * 100)}
          onChange={(event) => onChange(Number(event.target.value) / 100)}
          className={`mixer-range min-w-0 flex-1 sm:w-32 sm:flex-none ${FOCUS_OUTLINE}`}
          style={{ '--fill': percent }}
          aria-labelledby={`${id}-label`}
          aria-describedby={`${id}-desc`}
          aria-valuetext={percent}
        />
        <span aria-hidden="true" className="w-11 shrink-0 text-right font-display text-sm font-bold tabular-nums text-brass-200">{percent}</span>
      </span>
    </SettingRow>
  );
};

// What a sign-out that did not happen owes the player who stayed: the push
// subscription releasePushForSignOut took. The permission is already granted,
// so this does not ask. Its answer is not said (the sign-out error is the one
// to read), and a failure is logged and goes no further, so it can never throw
// into the dialog.
const putPingsBack = async () => {
  try {
    await enablePushSubscription();
  } catch (error) {
    console.error('Putting pings back failed:', error);
  }
};

// Whether this device still holds a session, asked after a sign-out that
// answered an error. A session that cannot be read or refreshed is one that is
// still here, and so is one whose answer takes this long: with none left,
// supabase-js says so from storage, at once.
const SESSION_ANSWER_MS = 2000;
const stillSignedIn = async () => {
  let timer;
  try {
    const { data, error } = await Promise.race([
      supabase.auth.getSession(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('no answer')), SESSION_ANSWER_MS); }),
    ]);
    return !!data?.session || !!error;
  } catch {
    return true;
  } finally {
    clearTimeout(timer);
  }
};

const Settings = ({ onClose }) => {
  // The whole store: the reset confirmation is worded from the live save.
  const store = useGameStore();
  const {
    soundEnabled, setSoundEnabled,
    musicOn, setMusicOn,
    musicVolume, setMusicVolume,
    sfxVolume, setSfxVolume,
    masterVolume, setMasterVolume,
    audioMuted, setAudioMuted,
    hapticsEnabled, setHapticsEnabled,
    textSize, setTextSize,
    colorblindSafe, setColorblindSafe,
    animationsEnabled, setAnimationsEnabled,
    difficulty, setDifficulty,
    resetProgress,
  } = store;

  const [houseRule, setHouseRule] = useState(readHouseRule);
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [resetConfirmText, setResetConfirmText] = useState('');
  const resetButtonRef = useRef(null);
  const refocusReset = useRef(false);

  // Arming and cancelling each swap the focused button for something else,
  // and focus fell to <body> both ways — the next Tab then restarted at the
  // top of the dialog. Arming focuses the RESET field (autoFocus, below);
  // cancelling hands focus back to the button that armed it.
  useEffect(() => {
    if (!showResetConfirm && refocusReset.current) {
      refocusReset.current = false;
      resetButtonRef.current?.focus();
    }
  }, [showResetConfirm]);

  const cancelReset = () => {
    refocusReset.current = true;
    setShowResetConfirm(false);
    setResetConfirmText('');
  };

  const [signingOut, setSigningOut] = useState(false);

  // Where the save is (src/lib/cloudSave.js), and the other saves from when two
  // did not match. `switched` is said once a switch has happened.
  const cloud = useCloudSave();
  // Every phase but these reaches the account (offline and checking
  // included: the reset is sent once the account can be reached).
  const onAccount = !['off', 'unavailable', 'too-large'].includes(cloud.phase);
  const resetSummary = describeReset(store, undefined, { onAccount });
  const [switched, setSwitched] = useState('');
  const switchedAt = useRef(0);
  const handleSwitch = ({ id, level }) => {
    // The list changes under the finger: the second click of a double-click
    // would switch again, to whichever save is in that place by then.
    if (Date.now() - switchedAt.current < DOUBLE_PRESS_MS) return;
    const several = cloud.backups.length > 1;
    if (!switchToBackupSave(id)) return;
    switchedAt.current = Date.now();
    setSwitched(`Switched to the Level ${level} save. The one you had is ${several ? 'listed here now' : 'now the other save'}.`);
  };

  const dialogRef = useDialog(onClose);

  const handleReset = () => {
    if (resetConfirmText === 'RESET') {
      resetProgress();
      setShowResetConfirm(false);
      setResetConfirmText('');
      onClose();
    }
  };

  const [signOutError, setSignOutError] = useState(null);

  const handleSignOut = async () => {
    setSigningOut(true);
    setSignOutError(null);
    // Send the last few seconds of play to the account first. Not reaching
    // it does not hold up signing out: the save stays on this device, and is
    // put aside rather than wiped if another account signs in here.
    await saveNow({ timeoutMs: 4000 });
    // The browser goes to whoever signs in here next, so this account's pings
    // must not stay on it: let the push subscription go while the session is
    // still live (the account's row is deleted as the player, which needs it).
    // Bounded, and a failure or a hang never holds up signing out: staying
    // signed in on a shared device is the worse of the two.
    let released = false;
    try {
      ({ released } = await releasePushForSignOut());
    } catch (failure) {
      console.error('Letting go of pings failed:', failure);
    }
    // This device only: the player's other devices stay signed in. supabase-js
    // ends every session of the account unless it is told otherwise.
    //
    // The auth listener (hooks/useSupabaseAuth) nulls the session on sign-out,
    // which drops the app back to the Auth screen automatically.
    const { error } = await supabase.auth.signOut({ scope: 'local' });
    // An error is not yet a session: when the server cannot be reached,
    // supabase-js answers the error and has dropped the session from this
    // device all the same, which is a sign-out. Where one does remain (it could
    // not be read or refreshed), closing the dialog would report a success and
    // hand the next person on a shared device a live session, so that fails
    // loudly and keeps the dialog open.
    const stillIn = !!error && await stillSignedIn();
    setSigningOut(false);
    if (stillIn) {
      console.error('Sign-out failed:', error);
      setSignOutError("Couldn't sign out — check your connection and try again. You are still signed in.");
      // The player stays, so what the release took goes back. Not awaited: the
      // error above must not wait on a push service, and is the one to read.
      if (released) putPingsBack();
      return;
    }
    onClose();
  };


  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label="Settings"
      // The scrim scrolls and the panel centres with my-auto (not
      // items-center: a centred flex item taller than its box overflows at
      // both ends). Inside the panel only the settings list scrolls.
      className={`fixed inset-0 z-50 dialog-scrim flex items-start justify-center overflow-y-auto ${SCRIM_PAD}`}
    >
      <motion.div
        initial={{ opacity: 0, y: 24 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
        className="relative my-auto flex max-h-[calc(100dvh-1.5rem)] w-full max-w-lg flex-col overflow-hidden rounded-2xl dialog-panel sm:max-h-[calc(100dvh-3rem)]"
      >
        {/* Amber light over the bar, pooled behind the title. */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-32 bg-[radial-gradient(ellipse_60%_100%_at_50%_0%,rgba(251,191,36,0.1),transparent_70%)]"
        />

        <div className="relative flex items-center gap-3 border-b border-white/[0.06] px-4 pb-4 pt-4 sm:px-6 sm:pt-5">
          <Medallion icon={SettingsIcon} />
          <h2 className="min-w-0 flex-1 font-display text-2xl font-extrabold leading-none text-brass-gradient sm:text-3xl">
            Settings
          </h2>
          <DialogClose label="Close settings" onClick={onClose} />
        </div>

        <div className="relative min-h-0 flex-1 space-y-6 overflow-y-auto px-4 py-5 sm:px-6">
          <section>
            <SectionHeading>Audio</SectionHeading>
            <div className="panel-glass rounded-xl">
              <SettingRow icon={Volume2} label="Sound Effects" description="Slaps, thuds, and noises you’ll deny." htmlFor="setting-sound">
                <Switch
                  checked={soundEnabled}
                  onCheckedChange={setSoundEnabled}
                  id="setting-sound"
                  aria-labelledby="setting-sound-label"
                  aria-describedby="setting-sound-desc"
                  className={SWITCH}
                />
              </SettingRow>
              <div className="border-t border-white/[0.06]">
                <SettingRow icon={Music} label="Music" description="The house band, playing a slow dance you can deny later. It waits until you touch the room." htmlFor="setting-music">
                  <Switch
                    checked={musicOn}
                    onCheckedChange={setMusicOn}
                    id="setting-music"
                    aria-labelledby="setting-music-label"
                    aria-describedby="setting-music-desc"
                    className={SWITCH}
                  />
                </SettingRow>
              </div>
              <div className="border-t border-white/[0.06]">
                <SettingRow icon={VolumeX} label="Mute" description="Kills the band and the slaps. The neighbours were never the point. Remembered on this phone." htmlFor="setting-mute">
                  <Switch
                    checked={audioMuted}
                    onCheckedChange={setAudioMuted}
                    id="setting-mute"
                    aria-labelledby="setting-mute-label"
                    aria-describedby="setting-mute-desc"
                    className={SWITCH}
                  />
                </SettingRow>
              </div>
              <div className="border-t border-white/[0.06]">
                <SettingRow icon={Vibrate} label="Haptics" description="A short buzz on a hit, a KO, or a reward. Quiet when the phone asks for less motion. Some phones stay quiet." htmlFor="setting-haptics">
                  <Switch
                    checked={hapticsEnabled}
                    onCheckedChange={setHapticsEnabled}
                    id="setting-haptics"
                    aria-labelledby="setting-haptics-label"
                    aria-describedby="setting-haptics-desc"
                    className={SWITCH}
                  />
                </SettingRow>
              </div>
              <div className="border-t border-white/[0.06]">
                <Fader id="setting-master-volume" icon={Volume2} label="Master volume" description="The whole bar, band and slaps together. Mute still wins." value={masterVolume} onChange={setMasterVolume} />
              </div>
              <div className="border-t border-white/[0.06]">
                <Fader id="setting-sfx-volume" icon={Volume2} label="Effects volume" description="How hard the slaps land, from a tap to a smack. The other noises follow." value={sfxVolume} onChange={setSfxVolume} />
              </div>
              <div className="border-t border-white/[0.06]">
                <Fader id="setting-music-volume" icon={Music} label="Music volume" description="The band can sit in the corner, or right in your ear, breathing on your neck." value={musicVolume} onChange={setMusicVolume} />
              </div>
            </div>
          </section>

          <section>
            <SectionHeading>Visual</SectionHeading>
            <div className="panel-glass rounded-xl">
              <SettingRow icon={Sparkles} label="Animations" description="Shakes and flashes. Off if you are hungover, and off when the phone asks for less motion." htmlFor="setting-animations">
                <Switch
                  checked={animationsEnabled}
                  onCheckedChange={setAnimationsEnabled}
                  id="setting-animations"
                  aria-labelledby="setting-animations-label"
                  aria-describedby="setting-animations-desc"
                  className={SWITCH}
                />
              </SettingRow>
            </div>
          </section>

          <section>
            <SectionHeading>Text size</SectionHeading>
            <div className="seg-well grid grid-cols-3 gap-1" role="group" aria-label="Text size" aria-describedby="setting-text-size-desc">
              {TEXT_SIZES.map(({ id, label }) => {
                const selected = textSize === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setTextSize(id)}
                    aria-pressed={selected}
                    className={`flex h-11 min-w-0 items-center justify-center gap-1.5 rounded-lg px-1 font-display font-extrabold ${FOCUS_OUTLINE} ${selected ? 'seg-on text-brass-200' : 'seg-off text-plush-200'}`}
                  >
                    <Type aria-hidden="true" className={`h-4 w-4 ${selected ? 'text-brass-300' : 'text-plush-300'}`} strokeWidth={2.2} />
                    {label}
                  </button>
                );
              })}
            </div>
            <p id="setting-text-size-desc" className="mt-2 px-1 text-[13px] leading-snug text-plush-300">How close you like it. The writing on every screen grows with it.</p>
            <div className="panel-glass mt-3 rounded-xl">
              <SettingRow icon={Eye} label="Colour-safe rarities" description="Shapes and colours that stay apart if green and red look the same to you. The cards do not get any more innocent." htmlFor="setting-cb">
                <Switch
                  checked={colorblindSafe}
                  onCheckedChange={setColorblindSafe}
                  id="setting-cb"
                  aria-labelledby="setting-cb-label"
                  aria-describedby="setting-cb-desc"
                  className={SWITCH}
                />
              </SettingRow>
            </div>
          </section>

          <section>
            <SectionHeading>Pings</SectionHeading>
            <NotificationBlock />
          </section>

          <section>
            <SectionHeading>Take it home</SectionHeading>
            <div className="panel-glass rounded-xl px-3.5 py-3.5 sm:px-4">
              <InstallBlock />
            </div>
          </section>

          <section>
            <SectionHeading>AI Difficulty</SectionHeading>
            {/* One recessed well, the chosen key raised out of it. Each key is
                still its own aria-pressed button. */}
            <div className="seg-well grid grid-cols-3 gap-1">
              <DifficultyButton difficulty={difficulty} setDifficulty={setDifficulty} value="easy" label="Easy" description="Loose. Swings wild." icon={Smile} />
              <DifficultyButton difficulty={difficulty} setDifficulty={setDifficulty} value="normal" label="Normal" description="Two in. Picks his cards." icon={Meh} />
              <DifficultyButton difficulty={difficulty} setDifficulty={setDifficulty} value="hard" label="Hard" description="Sober. Reads you." icon={Angry} />
            </div>
          </section>

          <section>
            <SectionHeading>House rules</SectionHeading>
            <HouseRulesPicker rule={houseRule} onChange={setHouseRule} />
          </section>

          {/* The developer's Patreon (lib/patreon.js), always here, whatever
              the till: after the game's own settings, before the account's,
              and never in the Danger Zone. */}
          <section data-patreon="settings">
            <SectionHeading>{PATREON_COPY.settingsHeading}</SectionHeading>
            <div className="panel-glass rounded-xl px-3.5 py-3.5 sm:px-4">
              <p data-patreon-facts="" className="text-sm leading-snug text-plush-200">{PATREON_COPY.facts}</p>
              <PatreonLink surface="settings" className="mt-3 w-full" />
            </div>
          </section>

          <section>
            <SectionHeading>Account</SectionHeading>
            {/* Where the progress is kept, said as it is: on the account once
                it has it, on this device until then, and on this device only
                where the backend has no cloud saves. Sign-up says the same
                (Auth.jsx). */}
            <div className="panel-glass mb-3 rounded-xl">
              <SettingRow
                icon={SAVE_ICON[cloud.phase] ?? HardDrive}
                label="Your progress"
                description={describeSaveStatus(cloud)}
              />
              {cloud.backups.length > 0 && (
                <div className="border-t border-white/[0.06] px-3.5 py-3.5 sm:px-4">
                  <div className="font-display font-bold leading-tight text-plush-100">
                    {cloud.backups.length > 1 ? 'Other saves on this device' : 'Other save on this device'}
                  </div>
                  {/* Keyed by place, not by save: a switch changes what is in
                      each place, and the button that was pressed keeps the focus. */}
                  {cloud.backups.map((other, place) => (
                    <div key={place} className={place > 0 ? 'mt-3.5' : 'mt-0.5'}>
                      <div id={`other-save-${place}`} className="text-[13px] leading-snug text-plush-300">
                        Level {other.level} · {other.cards} cards · kept {formatSavedAt(other.savedAt)}
                      </div>
                      <button
                        type="button"
                        onClick={() => handleSwitch(other)}
                        onKeyDown={ignoreKeyRepeat}
                        aria-describedby={`other-save-${place}`}
                        className={`${ACTION} btn-glass ${cloud.backups.length > 1 ? 'mt-1.5' : 'mt-3'}`}
                      >
                        <ArrowLeftRight aria-hidden="true" className="h-4 w-4" strokeWidth={2.2} />
                        Switch to this save
                      </button>
                    </div>
                  ))}
                  <p className="mt-2 text-xs leading-snug text-plush-300">
                    {cloud.backups.length > 1
                      ? 'Your current save takes its place here, so you can switch back.'
                      : 'Your current save becomes the other one, so you can switch back.'}
                  </p>
                </div>
              )}
              {/* Mounted throughout, so the switch is announced when it lands. */}
              <p role="status" className={switched ? 'border-t border-white/[0.06] px-3.5 py-2.5 text-xs font-semibold text-emerald-200 sm:px-4' : 'sr-only'}>
                {switched}
              </p>
            </div>
            <button
              type="button"
              onClick={handleSignOut}
              disabled={signingOut}
              className={`${ACTION} btn-glass disabled:cursor-wait disabled:opacity-60`}
            >
              <LogOut aria-hidden="true" className="h-4 w-4" strokeWidth={2.2} />
              {signingOut ? 'Signing out…' : 'Sign Out'}
            </button>
            {signOutError && (
              <p role="alert" className="mt-2 text-xs text-amber-300">{signOutError}</p>
            )}
          </section>

          <AccountData />

          <section className="border-t border-white/[0.06] pt-5">
            <SectionHeading tone="text-red-300">Danger Zone</SectionHeading>
            {!showResetConfirm ? (
              // A plain button (no material), so its focus may be a ring —
              // in red, the zone's own colour.
              <button
                ref={resetButtonRef}
                type="button"
                onClick={() => setShowResetConfirm(true)}
                className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-red-950/40 font-display font-bold text-red-200 ring-1 ring-inset ring-red-400/40 transition-colors hover:bg-red-900/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300"
              >
                <Trash2 aria-hidden="true" className="h-4 w-4" strokeWidth={2.2} />
                Reset All Progress
              </button>
            ) : (
              <div className="rounded-xl bg-red-950/40 p-4 ring-1 ring-inset ring-red-400/40">
                {/* What goes and what stays, in this player's numbers. It
                    said only "This will delete ALL progress", which was
                    wrong both ways: it hid that bought gems were deleted
                    (they no longer are), and it now keeps several things. */}
                <p className="mb-3 flex gap-2 text-sm font-semibold text-red-100">
                  <TriangleAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-red-300" strokeWidth={2.2} />
                  <span>
                    Resetting can&apos;t be undone.
                    {/* While the account keeps this save, the reset goes to
                        it too (see describeReset). */}
                    {resetSummary.account && <span data-reset-account="" className="mt-1 block">{resetSummary.account}</span>}
                  </span>
                </p>
                <ResetSummary summary={resetSummary} />
                <p className="mb-2 mt-4 text-sm text-red-100">
                  Type &quot;RESET&quot; to confirm.
                </p>
                <input
                  type="text"
                  value={resetConfirmText}
                  onChange={(e) => setResetConfirmText(e.target.value)}
                  placeholder="Type RESET"
                  aria-label="Type RESET to confirm the reset"
                  autoFocus
                  className="mb-3 h-11 w-full rounded-xl bg-night-950/80 px-3 font-semibold tracking-[0.12em] text-white ring-1 ring-inset ring-red-400/40 shadow-[inset_0_2px_4px_rgba(0,0,0,0.4)] placeholder:font-normal placeholder:tracking-normal placeholder:text-plush-300 focus:outline-none focus:ring-2 focus:ring-red-300"
                />
                <div className="flex gap-2">
                  {/* White on red-600 is 4.8:1; disabled, it is exempt. Plain
                      fill, no material, so a red ring for focus. */}
                  <button
                    type="button"
                    onClick={handleReset}
                    disabled={resetConfirmText !== 'RESET'}
                    className="flex h-11 flex-1 items-center justify-center rounded-xl bg-red-600 font-display font-bold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.2)] transition-colors hover:bg-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300 focus-visible:ring-offset-2 focus-visible:ring-offset-night-900 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-red-600"
                  >
                    Confirm Reset
                  </button>
                  <button
                    type="button"
                    onClick={cancelReset}
                    className={`${ACTION} btn-glass flex-1`}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </section>
        </div>

        <div className="relative border-t border-white/[0.06] px-4 py-3 text-center sm:px-6">
          <p className="label-caps text-plush-400">v1.0 · Know your limit</p>
        </div>
      </motion.div>
    </div>
  );
};

export default Settings;
