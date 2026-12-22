/**
 * Support levels observed in real email clients, applied on top of caniemail.
 *
 * caniemail is the base and stays the base. An entry here exists only where a
 * real-device screenshot contradicted it: the same probe email was rendered in
 * the real client and the cell below records what the screenshot showed. Each
 * entry carries its date and the device it was seen on, and becomes the cell's
 * note, so the support tables say where the answer came from.
 *
 * One probe run is one observation. Gmail in particular can differ by account
 * type (Google vs third-party accounts) and by app, so a webmail observation
 * says nothing about gmail-android or gmail-ios.
 *
 * Probes: emailens.dev apps/app/fidelity/out/acq-probes.ts, screenshots in
 * apps/app/fidelity/out/acq-v2 (run 2026-10-14).
 */
import type { SupportLevel } from "../types";

export interface Observation {
  level: SupportLevel;
  /** ISO date of the real-device run. */
  observed: string;
  /** The real client the screenshot came from. */
  source: string;
  /** What the screenshot showed. */
  note: string;
}

const RUN = "2026-10-14";
const seen = (level: SupportLevel, source: string, note: string): Observation => ({
  level,
  observed: RUN,
  source,
  note,
});

// The 2026-10-14 probe also showed Gmail web rendering box-shadow,
// text-shadow, visibility, align-items, @keyframes animations, gap and grid.
// On 2026-10-24 caniemail's own test files, sent unchanged, were stripped of
// them by real Gmail web in Chrome (two Google accounts) and of box-shadow and
// animation in Firefox, so that render was not real Gmail. Those rows were
// dropped; caniemail stands for Gmail web.
/** Probe sheets 20 to 22 on the new Outlook for Mac, 2026-10-27. */
const newOutlookMac = (level: SupportLevel, note: string): Observation => ({
  level,
  observed: "2026-10-27",
  source: "Emailens probe sheets 20-22, the new Outlook for Mac",
  note,
});

/** A flex-columns probe on Yahoo Mail web, our own seed inbox, 2026-10-27. */
const yahooWeb = (level: SupportLevel, note: string): Observation => ({
  level,
  observed: "2026-10-27",
  source: "Emailens probe, Yahoo Mail web (Chrome), real-device run E8fVpFwwLtL8",
  note,
});

/** The same probe on Gmail web, our own seed inbox, 2026-10-28. */
const gmailWeb = (level: SupportLevel, note: string): Observation => ({
  level,
  observed: "2026-10-28",
  source: "Emailens probe, Gmail web (Chrome), real-device run 1isFNBBaOyEo",
  note,
});

/** Probe sheets 20 and 22 through the Emailens webmail worker, our seed inboxes. */
const worker = (level: SupportLevel, source: string, note: string): Observation => ({
  level,
  observed: "2026-11-08",
  source: `Emailens probe sheets 20-22, ${source}, our own seed inbox`,
  note,
});

/** Gradients in the worker's new Outlook for Windows. */
const newOutlookWindows = (note: string): Observation => ({
  level: "supported",
  observed: "2026-12-17",
  source: "Emailens probe sheets 20 and 29, the new Outlook for Windows, opened from a local .eml",
  note,
});

/** What Proton web kept of 102 emails sent to our own seed inbox. */
const protonWeb = (level: SupportLevel, note: string): Observation => ({
  level,
  observed: "2026-11-09",
  source: "Emailens fidelity bench, Proton Mail web (Chrome), delivered DOM, our own seed inbox",
  note,
});

export const OBSERVED_OVERRIDES: Record<string, Record<string, Observation>> = {
  // Email Geeks #email-code, 2026-10-29: "Yahoo strips action and formaction".
  // Six forms sent to our Yahoo seed; the delivered HTML had neither.
  "<form>": {
    "yahoo-mail": {
      level: "unsupported",
      observed: "2026-10-29",
      source: "Emailens probe, Yahoo Mail web (Chrome), our own seed inbox",
      note: "The form is kept but its `action` is removed (absolute, relative and empty alike), and so is `formaction` on a button; Yahoo adds `target=\"_blank\"`. The form cannot reach your server: link to a landing page instead. `type=\"email\"` is also dropped from inputs; `method`, text, radio and submit inputs are kept.",
    },
  },
  // display:flex holds and so does width; the item sizing does not. A label
  // column at `flex:0 0 34%` beside a paragraph collapsed to a letter wide.
  flex: {
    "yahoo-mail": yahooWeb(
      "unsupported",
      "The `flex` shorthand is dropped: an item at `flex:0 0 34%` shrank to its narrowest, breaking words letter by letter. Size flex items with `width` (and `flex-shrink:0`), or use a table.",
    ),
    "gmail-web": gmailWeb(
      "unsupported",
      "The `flex` shorthand is dropped: an item at `flex:0 0 34%` lost its 34% and sized to its content. `width:34%` on the same item held, and so did a table.",
    ),
  },
  "flex-basis": {
    "yahoo-mail": yahooWeb(
      "unsupported",
      "Dropped, with flex-grow and flex-shrink beside it: the item sized to its content instead of 34%. `width:34%` on the same item held.",
    ),
    "gmail-web": gmailWeb(
      "unsupported",
      "Dropped, with flex-grow and flex-shrink beside it: the item sized to its content instead of 34%. `width:34%` on the same item held.",
    ),
  },
  // caniemail 16.80 says not supported; plain track lists are kept and the
  // functions dropped, twice over two runs.
  "grid-template-columns": {
    "outlook-macos": newOutlookMac(
      "partial",
      "Plain track sizes work (`300px 300px`, `1fr 1fr`); a value with `repeat()` or `minmax()` is dropped, so the grid falls back to one column.",
    ),
  },
  // Sheet 20 case 30: an orange block at visibility:hidden over a green cell
  // stayed orange. Gmail web, on the same sheet, hid it.
  visibility: {
    "yahoo-mail": worker(
      "unsupported",
      "Yahoo Mail web (Chrome)",
      "An element at `visibility:hidden` stayed visible. Use `display:none` (or remove the element) to hide it.",
    ),
    "yahoo-mail-android": worker(
      "unsupported",
      "the Yahoo Mail Android app",
      "An element at `visibility:hidden` stayed visible. Use `display:none` (or remove the element) to hide it.",
    ),
    "outlook-android": worker(
      "unsupported",
      "the Outlook Android app",
      "An element at `visibility:hidden` stayed visible. Use `display:none` (or remove the element) to hide it.",
    ),
    protonmail: protonWeb(
      "partial",
      "Partial. Removed from an inline style that also holds other properties (0 of 22 kept). Use `display:none` to hide an element.",
    ),
  },
  "box-shadow": {
    // The 2026-10-14 probe drew one, on a provider device since found not to be
    // real webmail. Our own Yahoo inbox removed it, as caniemail says.
    "yahoo-mail": {
      level: "unsupported",
      observed: "2026-11-09",
      source: "Emailens fidelity bench, Yahoo Mail web (Chrome), delivered DOM, our own seed inbox",
      note: "Removed from the delivered email: 0 of 6 inline box-shadows kept, in 4 emails.",
    },
    protonmail: protonWeb(
      "partial",
      "Partial. Removed from an inline style that also holds other properties (0 of 6 kept). A style made only of it is left as written.",
    ),
  },
  // Sheet 22 case 13: a green text-shadow drew in Gmail and Outlook Android,
  // not in either Yahoo.
  "text-shadow": {
    protonmail: protonWeb(
      "partial",
      "Partial. Removed from an inline style that also holds other properties (0 of 6 kept). A style made only of it is left as written.",
    ),
    "yahoo-mail": worker(
      "unsupported",
      "Yahoo Mail web (Chrome)",
      "A green text-shadow did not draw; the text rendered plain.",
    ),
    "yahoo-mail-android": worker(
      "unsupported",
      "the Yahoo Mail Android app",
      "A green text-shadow did not draw; the text rendered plain.",
    ),
    "outlook-web": seen(
      "supported",
      "Emailens real-device probe, Outlook.com (Chrome)",
      "A red text-shadow rendered behind bold text.",
    ),
    "outlook-android": worker(
      "supported",
      "the Outlook Android app",
      "A green text-shadow drew behind the text.",
    ),
  },
  // Sheet 29 (2026-12-17) and sheet 20: caniemail marks both unsupported.
  "linear-gradient": {
    "outlook-windows": newOutlookWindows(
      "A linear-gradient drew in the `background` shorthand and in `background-image`, and clipped to text.",
    ),
  },
  "radial-gradient": {
    "outlook-windows": newOutlookWindows(
      "A radial-gradient drew in `background-image`.",
    ),
  },
  // foodpanda's logos and coupon on real Yahoo Mail web (2026-10-28): drawn
  // at their natural size, the size written inside the `background` shorthand
  // ignored (yahoo-background-size.test.ts). Written on its own it holds:
  // AliExpress's 29 product photos drew fitted (fidelity bench, 2026-11-09).
  "background-size": {
    "yahoo-mail": {
      level: "partial",
      observed: "2026-11-09",
      source: "Emailens real-device checks, Yahoo Mail web (Chrome): foodpanda campaign (2026-10-28), AliExpress (2026-11-09)",
      note: "Partial. Ignored inside the background shorthand (`background: url() 0 0 / cover`): the image draws at its natural size. The background-size property written on its own works.",
    },
  },
  // caniemail says unsupported; the declaration was delivered every time.
  "min-height": {
    protonmail: protonWeb("supported", "Kept in 4 of 4 inline declarations, across 4 emails."),
  },
  "text-decoration": {
    // caniemail says unsupported; `none` and `underline` alike were kept.
    protonmail: protonWeb("supported", "Kept in 552 of 552 inline declarations, across 75 emails."),
    "apple-mail-macos": seen(
      "partial",
      "Emailens real-device probe, Apple Mail (macOS)",
      "The multi-value shorthand `text-decoration: underline wavy #d33` was dropped whole: no line at all. A single line value works; style and colour need -webkit-text-decoration.",
    ),
    "apple-mail-ios": seen(
      "partial",
      "Emailens real-device probe, Apple Mail (iPhone 13)",
      "The multi-value shorthand `text-decoration: underline wavy #d33` was dropped whole: no line at all. A single line value works; style and colour need -webkit-text-decoration.",
    ),
    "outlook-macos": seen(
      "partial",
      // The legacy app (Outlook 2019 for Mac). Not yet re-checked on the new
      // Outlook for Mac, which the outlook-macos column now describes.
      "Emailens real-device probe, Outlook 2019 for Mac (legacy app)",
      "The multi-value shorthand `text-decoration: underline wavy #d33` was dropped whole: no line at all. A single line value works; style and colour need -webkit-text-decoration.",
    ),
  },
};

/** The note an overridden cell carries. */
export function observationNote(o: Observation): string {
  return `Observed ${o.observed} (${o.source}): ${o.note}`;
}
