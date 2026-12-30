import type { CheerioAPI } from "cheerio";
import type { AnyNode } from "domhandler";
import { getStyleValue, parseInlineStyle, serializeStyle } from "./style-utils";

/**
 * Inline declarations a client can drop without the reader losing anything,
 * because of the element they sit on. A value that is a reset on any element
 * belongs in RESET_VALUES (analyze.ts); these need the element to tell.
 */

const PAINTS_IMAGE = /background(?:-image)?\s*:[^;}]*(?:url|gradient)\s*\(/i;
const ZERO = /^0[a-z%]*$/;

const bare = (value: string | null | undefined) =>
  (value ?? "").replace(/!\s*important/i, "").trim().toLowerCase();

type Check = ($: CheerioAPI, el: AnyNode, style: string, value: string) => boolean;

/** A sheet with any image counts: it may be this element's. */
const noImage: Check = ($, el, style) =>
  !PAINTS_IMAGE.test(style) &&
  $(el).attr("background") === undefined &&
  !$("style").toArray().some((sheet) => PAINTS_IMAGE.test($(sheet).text()));

const noText: Check = ($, el) => $(el).text().trim() === "";

type SheetRule = { selector: string; body: string };
const sheets = new WeakMap<CheerioAPI, SheetRule[]>();

/** The bodies of the <style> rules that match this element and set something `decl` names. */
function sheetBodies($: CheerioAPI, el: AnyNode, decl: RegExp): string[] {
  let rules = sheets.get($);
  if (!rules) {
    const css = $("style").toArray().map((sheet) => $(sheet).text()).join("\n");
    rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1].trim(), body: m[2] }));
    sheets.set($, rules);
  }
  return rules.filter(({ selector, body }) => {
    if (!decl.test(body)) return false;
    try {
      return $(el).is(selector);
    } catch {
      return true; // a selector we cannot read may be this element's
    }
  }).map(({ body }) => body);
}

const sheetSets = ($: CheerioAPI, el: AnyNode, decl: RegExp) => sheetBodies($, el, decl).length > 0;

const SIZE = /(?:^|[;\s])(?:(?:max-|min-)?(?:width|height))\s*:(?!\s*(?:auto|none))/i;
const EDGE = /(?:^|[;\s])(?:padding|border)(?:-(?:top|right|bottom|left))?(?:-width)?\s*:(?!\s*(?:0(?:px)?\s*(?:!\s*important\s*)?(?:;|$)|none))/i;

/** box-sizing only moves a box that has both a set size and padding or a border. */
const noSizedEdge: Check = ($, el, style) => {
  const sized = SIZE.test(style) || $(el).attr("width") !== undefined || sheetSets($, el, SIZE);
  return !sized || !(EDGE.test(style) || sheetSets($, el, EDGE));
};

const FONT_SIZE = /font-size\s*:\s*(\d+(?:\.\d+)?)px/gi;
/** A size FONT_SIZE cannot measure: the shorthand, or a unit other than px. */
const UNREAD_SIZE = /font\s*:|font-size\s*:(?!\s*(?:[\d.]+px|inherit))/i;

/**
 * `break-word` and `anywhere` act only on a word wider than its line. 240px is a phone's
 * text column with room to spare; 0.6em is a wide average letter.
 */
const noLongWord: Check = ($, el, style, value) => {
  if (!/^(?:break-word|anywhere)/.test(value)) return noText($, el, style, value);
  const sheet = sheetBodies($, el, /font(?:-size)?\s*:/i).join(";");
  if (UNREAD_SIZE.test(sheet)) return false;
  const sizes = [...`${sheet}${$.html(el)}`.matchAll(FONT_SIZE)].map((m) => Number(m[1]));
  const longest = Math.max(...$(el).text().split(/\s+/).map((word) => word.length));
  return longest * 0.6 * Math.max(16, ...sizes) <= 240;
};

/**
 * Yahoo rewrites height to min-height. The height attribute it keeps holds the
 * size, and so does min-height on an empty box; a table cell has no min-height.
 * Real Yahoo drew 167 of 171 such elements at real Gmail's size, and the four
 * it did not had no attribute (fidelity bench 2026-11-09).
 */
const heightHeld: Check = ($, el, _style, value) => {
  const tag = el.type === "tag" ? el.name : "";
  if (parseFloat($(el).attr("height") ?? "") === parseFloat(value)) return true;
  if (tag === "img") return /^[01](?:px)?$/.test(value);
  // A percentage needs a sized box around it to be a percentage of.
  if (value.endsWith("%")) return !$(el).parents("[height], [style*=height]").length;
  return !/^(?:table|tr|td|th)$/.test(tag) && $(el).text().trim() === "" && !$(el).find("img, table").length;
};

const HEIGHT = /(?:^|[;\s])(?:max-)?height\s*:(?!\s*(?:auto|none))/i;
const ONE_LINE = /white-space\s*:\s*nowrap/i;

/** A box as tall as its content has nothing to clip. */
const noClip: Check = ($, el, style, value) =>
  /^(?:hidden|clip)\b/.test(value) && !HEIGHT.test(style) && !ONE_LINE.test(style) && $(el).attr("height") === undefined &&
  !sheetSets($, el, HEIGHT) && !sheetSets($, el, ONE_LINE);

const CHECKS: Record<string, Check> = {
  // Klaviyo and BEE write position, repeat and size on a wrapper that has only
  // a colour. Real Outlook Classic drew that colour edge to edge (g2, fidelity
  // bench 2026-11-09).
  "background-position": noImage,
  "background-repeat": noImage,
  "background-size": noImage,
  "background-origin": noImage,
  // MJML writes word-break on every cell, a picture's included.
  "word-break": noLongWord,
  "overflow-wrap": noLongWord,
  "word-wrap": noLongWord,
  "box-sizing": noSizedEdge,
  // CSS ignores border-spacing on collapsed borders, and cellspacing="0" is
  // the attribute form of a zero.
  "border-spacing": ($, el, style, value) =>
    bare(getStyleValue(style, "border-collapse")) === "collapse" ||
    (value.split(/\s+/).every((v) => ZERO.test(v)) && $(el).attr("cellspacing")?.trim() === "0"),
  // React Email writes the longhand beside a text-decoration that says the same.
  "text-decoration-line": (_$, _el, style, value) =>
    bare(getStyleValue(style, "text-decoration")).split(/\s+/).includes(value),
  height: heightHeld,
  overflow: noClip,
};

const TEMPLATED = /\{\{|\{%|<%|\*\||%%|\$\{/;

/** Could an element we cannot see carry this selector's class or id? */
function mayBeHidden($: CheerioAPI, selectors: string[]): boolean {
  if ($("[class], [id]").toArray().some((el) => TEMPLATED.test(`${$(el).attr("class")} ${$(el).attr("id")}`))) return true;
  // Outlook's own markup sits in conditional comments.
  const comments = ($.html().match(/<!--\[if[\s\S]*?-->/gi) ?? []).join("\n");
  return (selectors.join(" ").match(/[.#][\w-]+/g) ?? []).some((name) => comments.includes(name.slice(1)));
}

/**
 * The elements a style rule reaches; null when that cannot be told: a selector
 * cheerio cannot read, or a name only a comment or a template holds. A state (`:hover`) is dropped: the element
 * is still there to have it.
 */
export function reached($: CheerioAPI, selectors: string[]): AnyNode[] | null {
  const found: AnyNode[] = [];
  for (const selector of selectors) {
    const plain = selector.replace(/::?[a-z-]+(?:\([^)]*\))?/gi, "").trim();
    if (!plain) return null;
    try {
      found.push(...$(plain).toArray());
    } catch {
      return null;
    }
  }
  return found.length || !mayBeHidden($, selectors) ? found : null;
}

/** `losesNothing` for a rule: true when no element it reaches loses by it. */
export function ruleLosesNothing($: CheerioAPI, els: AnyNode[], body: string, prop: string): boolean {
  if (!CHECKS[prop]) return false;
  return els.every((el) => {
    const inline = parseInlineStyle($(el).attr("style") ?? "");
    inline.delete(prop);
    return losesNothing($, el, `${body};${serializeStyle(inline)}`, prop);
  });
}

/** Yahoo web's own stack is "Helvetica Neue", Helvetica, Arial, sans-serif. */
const YAHOO_FONT = /^(?:helvetica neue|helvetica|arial|sans-serif)$/;
/** Fonts a reader may have: a stack that names one first is drawn in it. */
const INSTALLED = new RegExp(
  "^(?:-apple-system|blinkmacsystemfont|system-ui|ui-.*|segoe ui.*|sf .*|roboto.*|calibri|cambria|candara|constantia|corbel|" +
    "georgia|times.*|courier.*|consolas|menlo|monaco|verdana|tahoma|geneva|trebuchet.*|lucida.*|impact|arial .+|helvetica .+|" +
    "palatino.*|book antiqua|garamond|baskerville|didot|futura|optima|avenir.*|gill sans.*|century gothic|franklin gothic.*|" +
    "comic sans ms|brush script.*|copperplate.*|serif|monospace|cursive|fantasy)$",
);

/**
 * The Android app's own font is Roboto, which a phone also draws for Arial,
 * Helvetica and Verdana (shell.ts, DRAWS_ARIAL_AS_ROBOTO). The rest of its
 * fonts are few: Segoe UI, Impact and Consolas fall through to the next name.
 */
const ROBOTO = /^(?:roboto|helvetica neue|helvetica|arial|verdana|tahoma|system-ui|sans-serif)$/;
const ON_ANDROID = /^(?:georgia|times.*|palatino|baskerville|courier.*|monaco|serif|monospace|cursive|fantasy)$/;

const YAHOO_FONTS = {
  "yahoo-mail": { own: YAHOO_FONT, others: INSTALLED },
  "yahoo-mail-android": { own: ROBOTO, others: ON_ANDROID },
} satisfies Record<string, { own: RegExp; others: RegExp }>;
export type YahooFontClient = keyof typeof YAHOO_FONTS;

const MONOSPACE = /^(?:courier.*|consolas|menlo|monaco|lucida (?:console|sans typewriter)|sf ?mono.*|ui-monospace|monospace)$/;
/** The browser draws these in monospace when no font is set. */
const MONOSPACE_TAGS = new Set(["code", "pre", "kbd", "samp", "tt"]);

/** What a stack is drawn in: Yahoo's own font, a monospace one, or another. */
function yahooDraws(stack: string, client: YahooFontClient): "own" | "monospace" | "other" {
  const { own, others } = YAHOO_FONTS[client];
  const names = stack.split(",").map((name) => bare(name).replace(/["']/g, "").trim());
  const first = names.find((name) => own.test(name) || others.test(name)) ?? "";
  if (own.test(first)) return "own";
  return MONOSPACE.test(first) ? "monospace" : "other";
}

/** What the text gets once its own stack is dropped, from the nearest that says. */
function yahooFallsTo($: CheerioAPI, el: AnyNode, client: YahooFontClient): ReturnType<typeof yahooDraws> {
  for (const node of [el, ...$(el).parents().toArray()]) {
    const stack = getStyleValue($(node).attr("style") ?? "", "font-family");
    if (stack && !/["']/.test(stack)) return yahooDraws(stack, client);
    if (MONOSPACE_TAGS.has($(node).prop("tagName")?.toLowerCase() ?? "")) return "monospace";
  }
  return "own";
}

/**
 * Yahoo, web and Android, drops an inline stack that quotes a name. No web font
 * loads there, so a stack that falls to Arial or Helvetica looks the same
 * without it: 49 of 49 'Open Sans', 23 of 23 'Nunito' (fidelity bench
 * 2026-11-09). Once dropped, the text inherits, so what it inherits has to
 * agree: a code block kept its monospace in both (2026-12-23).
 */
export function yahooFontSame($: CheerioAPI, el: AnyNode, client: YahooFontClient): boolean {
  const own = yahooDraws(getStyleValue($(el).attr("style") ?? "", "font-family") ?? "", client);
  return own !== "other" && own === yahooFallsTo($, el, client);
}

export function losesNothing($: CheerioAPI, el: AnyNode, style: string, prop: string): boolean {
  return CHECKS[prop]?.($, el, style, bare(getStyleValue(style, prop))) ?? false;
}
