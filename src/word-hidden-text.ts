import type { CheerioAPI } from "cheerio";
import type { Element } from "domhandler";
import { visibleTextNodes } from "./dom-text";
import { parseInlineStyle, serializeStyle } from "./style-utils";
import { matchedByWord, topLevelRules } from "./word-layout";

/**
 * Text Outlook Classic does not draw because its line-height is a bare number
 * above 0 and below 1. Measured in local Outlook (Microsoft 365, 2026-12-23,
 * probe sheets in word-hidden-text.test.ts): 0.5 to 0.99 draws nothing and
 * takes no height, inline, from a class or from the font shorthand; px, em and
 * % all draw. Zero hides text as well, but it is how spacers are written, so
 * it is left alone. Word
 * reads it per paragraph, so a link or a span never sets it, and a nested
 * table or a VML shape's label does not inherit it. The browser draws all of it, which is why a
 * "30% OFF" headline at 0.94 went unnoticed.
 */

/** Elements that run inside a paragraph, whatever their `display`. */
const INLINE = new Set([
  "a", "abbr", "b", "bdi", "bdo", "big", "cite", "code", "del", "em", "font", "i", "ins", "kbd", "label",
  "mark", "q", "s", "samp", "small", "span", "strike", "strong", "sub", "sup", "time", "tt", "u", "var",
]);
const READ = /^(?:line-height|mso-line-height-alt|font|font-size|display|visibility|mso-hide|max-height|opacity)$/;
const IMPORTANT = /\s*!\s*important\s*$/i;
/** Spaces and the invisible characters preheaders are padded with. */
const BLANK = /[\s\u00a0\u00ad\u034f\u061c\u180e\u2000-\u200f\u2028-\u202f\u205f-\u2064\ufeff]/g;

type Styles = (el: Element) => Map<string, string>;

export interface HiddenText {
  /** The paragraph, cell, heading or list item whose text is not drawn. */
  block: Element;
  text: string;
  /** The line-height as a number, and the px value that draws the same. */
  lineHeight: number;
  px: number | null;
}

/**
 * What each element takes from the stylesheet.
 * ponytail: the last matching rule wins, specificity unweighed, as in
 * word-layout's sheetSpacing.
 */
function sheetStyles($: CheerioAPI): Map<Element, Map<string, string>> {
  const sheet = new Map<Element, Map<string, string>>();
  $("style").each((_, block) => {
    for (const { selector, body } of topLevelRules($(block).html() ?? "")) {
      const rule = [...parseInlineStyle(body)].filter(([prop]) => READ.test(prop));
      if (!rule.length) continue;
      for (const one of selector.split(",")) {
        for (const el of matchedByWord($, one)) sheet.set(el, new Map([...(sheet.get(el) ?? []), ...rule]));
      }
    }
  });
  return sheet;
}

/** An element's declarations as Word reads them: matching rules, then inline. */
function wordStyles($: CheerioAPI): Styles {
  const sheet = sheetStyles($);
  const read = new Map<Element, Map<string, string>>();
  return (el) => {
    let styles = read.get(el);
    if (!styles) {
      const all = [...(sheet.get(el) ?? []), ...parseInlineStyle($(el).attr("style") ?? "")];
      const forced = all.filter(([, value]) => IMPORTANT.test(value));
      styles = new Map([...all, ...forced].map(([prop, value]) => [prop, value.replace(IMPORTANT, "").trim().toLowerCase()]));
      read.set(el, styles);
    }
    return styles;
  };
}

/** The line-height an element declares for Word, if it declares one. */
function declaredLineHeight(styles: Map<string, string>): string | undefined {
  const value =
    styles.get("mso-line-height-alt") ??
    styles.get("line-height") ??
    /\d(?:px|pt|em|rem|%)\s*\/\s*([\d.]+(?:px|pt|em|rem|%)?)(?=\s|$)/.exec(styles.get("font") ?? "")?.[1];
  return value === "inherit" ? undefined : value;
}

/** The bare number between 0 and 1 that hides a paragraph, or null when it draws. */
function hidingValue(value: string | undefined): number | null {
  return value !== undefined && /^0*\.\d*[1-9]\d*$/.test(value) ? Number(value) : null;
}

const parentOf = (node: { parent: unknown }) => {
  const parent = node.parent as Element | null;
  return parent?.type === "tag" ? parent : null;
};

function blockOf(node: { parent: unknown }): Element | null {
  let el = parentOf(node);
  while (el && INLINE.has(el.name)) el = parentOf(el);
  return el;
}

/** Word lays out a table, and a VML shape's label, without the line-height around it. */
const startsAfresh = (el: Element) => el.name === "table" || el.name.includes(":") || el.attribs["data-vml"] !== undefined;

/** The value a paragraph draws with: its own or the nearest one up to its table. */
function paragraphHides(block: Element, styles: Styles): number | null {
  for (let el: Element | null = block; el; el = parentOf(el)) {
    const value = INLINE.has(el.name) ? undefined : declaredLineHeight(styles(el));
    if (value !== undefined) return hidingValue(value);
    if (startsAfresh(el)) return null;
  }
  return null;
}

/** The author's own hiding, as preheaders do it: nothing is lost there. */
function hiddenByAuthor(el: Element, styles: Styles): boolean {
  for (let at: Element | null = el; at; at = parentOf(at)) {
    const css = styles(at);
    if (
      css.get("display") === "none" ||
      css.get("visibility") === "hidden" ||
      css.get("mso-hide") === "all" ||
      /^0(?:px)?$/.test(css.get("max-height") ?? "") ||
      Number(css.get("opacity") ?? 1) === 0 ||
      at.attribs.hidden !== undefined
    )
      return true;
  }
  return false;
}

/** The px font size text draws at, when the nearest declared one is in px. */
function fontSizeOf(el: Element, styles: Styles): number | null {
  for (let at: Element | null = el; at; at = parentOf(at)) {
    const size = styles(at).get("font-size") ?? /(?:^|\s)([\d.]+\w+)\s*(?:\/|\s)/.exec(styles(at).get("font") ?? "")?.[1];
    if (size === undefined) continue;
    const zero = /^0\D*$/.test(size);
    const px = /^([\d.]+)px$/.exec(size)?.[1];
    return zero ? 0 : px ? Number(px) : null;
  }
  return null;
}

/**
 * A picture on the line gives it height, and the text beside it comes back:
 * all of it next to a 48px one, a sliver next to a 24px one (probe 2026-12-23;
 * a real email's "4.6" beside its stars, 2026-11-09).
 * ponytail: any picture counts, so a small one's lost text goes unreported.
 */
const holdsPicture = ($: CheerioAPI, block: Element) =>
  $(block).find("img").toArray().some((img) => blockOf(img) === block);

/** Every paragraph with visible text, and the value that hides it, if one does. */
function paragraphs($: CheerioAPI, styles: Styles) {
  const found = new Map<Element, { text: string; hides: number | null; size: number | null }>();
  for (const node of visibleTextNodes($)) {
    const text = (node.data as string).replace(BLANK, " ").trim();
    const parent = parentOf(node);
    const block = blockOf(node);
    if (!text || !parent || !block || hiddenByAuthor(parent, styles)) continue;
    const size = fontSizeOf(parent, styles);
    // 0 and 1px type is a spacer or a preheader, not something to read.
    if (size !== null && size <= 1) continue;
    const seen = found.get(block);
    if (seen) seen.text += ` ${text}`;
    else found.set(block, { text, hides: holdsPicture($, block) ? null : paragraphHides(block, styles), size });
  }
  return found;
}

export function findWordHiddenText($: CheerioAPI): HiddenText[] {
  const hidden: HiddenText[] = [];
  for (const [block, { text, hides, size }] of paragraphs($, wordStyles($))) {
    if (hides === null) continue;
    const px = size === null ? null : Math.round(size * hides);
    hidden.push({ block, text: text.replace(/\s+/g, " "), lineHeight: hides, px });
  }
  return hidden;
}

function addStyle($: CheerioAPI, el: Element, props: Record<string, string>): void {
  const style = parseInlineStyle($(el).attr("style") ?? "");
  for (const [prop, value] of Object.entries(props)) style.set(prop, value);
  $(el).attr("style", serializeStyle(style));
}

/**
 * Draw the preview the way Word does. The preview shell turns every value left
 * in this range into hidden text (design/shell.ts), so a value Word does not
 * act on is taken out here, and one it does act on stays on its paragraph.
 */
export function hideWordHiddenText($: CheerioAPI): void {
  const styles = wordStyles($);
  const hidden = new Map<Element, number>();
  const drawn: Element[] = [];
  for (const [block, { hides }] of paragraphs($, styles)) {
    if (hides === null) drawn.push(block);
    else hidden.set(block, hides);
  }
  // Read before writing: `styles` holds the author's values.
  const unread = ($("body *").toArray() as Element[]).filter(
    (el) => !hidden.has(el) && hidingValue(declaredLineHeight(styles(el))) !== null,
  );
  for (const el of unread) {
    addStyle($, el, { "line-height": INLINE.has(el.name) ? "inherit" : "normal", visibility: "inherit" });
  }
  for (const [block, value] of hidden) {
    const inside = drawn.filter((el) => $.contains(block, el));
    // The shell flattens everything inside a value it hides; a paragraph Word
    // draws in there keeps its height.
    addStyle($, block, { "line-height": inside.length ? "0" : String(value), visibility: "hidden" });
    for (const el of inside) {
      const own = declaredLineHeight(styles(el)) !== undefined;
      addStyle($, el, { visibility: "visible", ...(own ? {} : { "line-height": "normal" }) });
    }
  }
}
