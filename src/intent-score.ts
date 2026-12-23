import type { CheerioAPI } from "cheerio";
import * as csstree from "css-tree";
import type { AnyNode } from "domhandler";
import { parseColor } from "./color-utils";
import { loadHtml } from "./parse-html";
import { getCodeFix, getStyleSurvivalNote, getSuggestion } from "./fix-snippets";
import { CSS_SUPPORT, CSS_SUPPORT_NOTES } from "./rules/css-support";
import {
  detectAtRuleTargetingScope,
  detectSelectorListTargetingScope,
  inlineTargetingScope,
} from "./rules/targeting-matchers";
import { losesNothing, reached } from "./nothing-lost";
import { parseInlineStyle } from "./style-utils";
import { checkSize } from "./size-checker";
import { checkStyleSurvival } from "./style-survival";
import type { CSSWarning, Framework, Severity, VmlReport } from "./types";
import { checkVml } from "./vml-checker";
import { resolveMsoBranch } from "./vml-render";

/**
 * Turn the raw warning list into the one the compatibility score should see.
 *
 * A quirk costs its client a point when the author asked for something that
 * client drops and nothing on that element restores it. The same quirk with
 * the fallback in place stays on the list as info. Style-survival failures,
 * Gmail's 16 KB `<style>` ceiling, and a VML shape `checkVml` already rejects
 * are lost CSS too, so they join the same list, once per rule.
 */

const WORD = "outlook-windows-legacy";
const GMAIL = ["gmail-web", "gmail-android", "gmail-ios"];

const FILL_SHAPES = new Set(["v:rect", "v:roundrect", "v:shape", "v:background", "v:group"]);
const COVERED = "A fallback this client can see carries this.";
/** Uncovered border-radius in Outlook Classic: info, but still carries element advice. */
export const SQUARE_CORNERS =
  "Outlook Classic shows these corners square. Keep the radius for every other client; add a v:roundrect only where the rounded shape matters (a pill button, a round avatar).";

type Decision = "warning" | "info" | "skip";

interface StyleRule {
  selector: string;
  body: string;
}

export function applyIntent(
  html: string,
  warnings: CSSWarning[],
  framework?: Framework,
  parsedLiveDom?: CheerioAPI,
): CSSWarning[] {
  const wordHtml = /<!--\[if/i.test(html) ? resolveMsoBranch(html) : html;
  const vml = checkVml(html);
  const live$ = parsedLiveDom ?? loadHtml(html);
  // The intent checks only read these DOMs. Reuse the original live DOM when
  // there is no MSO branch instead of parsing the same HTML again.
  const word$ = wordHtml === html ? live$ : loadHtml(wordHtml);
  let next = adjustOutlook(word$, warnings, framework);
  next = adjustSharedLosses(html, next, framework);
  next = adjustBody(live$, next);
  return appendKillers(next, html, wordHtml, vml, framework);
}

type Bucket = "open" | "covered";

/**
 * A padding declaration with a value other than zero. Dropping padding:0 loses
 * nothing, and @react-email/body 0.3.0 writes it on every <body>.
 */
const nonZeroPadding = (style: string): boolean =>
  [...style.matchAll(/(?:^|[^-])padding(?:-(?:top|right|bottom|left))?\s*:\s*([^;]*)/gi)].some(
    ([, value]) => !/^(?:\s*0(?:px|em|rem|%|pt)?)+\s*(?:!important)?\s*$/i.test(value),
  );
type StyleTest = (style: string) => boolean;
const hit = (re: RegExp): StyleTest => (style) => re.test(style);

const LAYER_TOKEN = {
  image: null,
  position: /\b(?:center|top|bottom|left|right)\b|\b-?\d+(?:\.\d+)?(?:px|%|em|rem)\b/i,
  repeat: /\b(?:no-repeat|repeat-x|repeat-y|repeat|space|round)\b/i,
  origin: /\b(?:padding-box|border-box|content-box)\b/i,
} as const;

/** Longhand, or the same intent written inside `background:`. A bare url() is only an image. */
function backgroundLayer(kind: keyof typeof LAYER_TOKEN): StyleTest {
  const longhand = {
    image: /background-image\s*:|(?:^|[^-])background\s*:[^;]*\burl\s*\(/i,
    position: /background-position\s*:/i,
    repeat: /background-repeat\s*:/i,
    origin: /background-origin\s*:/i,
  }[kind];
  const token = LAYER_TOKEN[kind];
  return (style) => {
    if (longhand.test(style)) return true;
    if (!token) return false;
    return shorthandValues(style).some((value) => token.test(stripCalls(value)));
  };
}

function shorthandValues(style: string): string[] {
  return [...style.matchAll(/(?:^|[^-])background\s*:\s*([^;]+)/gi)].map((match) => match[1]);
}

function stripCalls(value: string): string {
  let next = value;
  for (let i = 0; i < 3; i++) {
    const stripped = next.replace(/[a-z-]+\([^()]*\)/gi, " ");
    if (stripped === next) break;
    next = stripped;
  }
  return next.replace(/#[0-9a-f]{3,8}\b/gi, " ");
}

/**
 * Outlook Classic reads the MSO branch. The new Outlook used to be handled here
 * too, on the belief that it shared Word's partial support; that belief came
 * from support data mapped to the wrong client (fixed 2026-10-14), and the new
 * Outlook is built on Outlook on the web, which has none of these quirks.
 */
function adjustOutlook(
  word$: CheerioAPI,
  warnings: CSSWarning[],
  framework?: Framework,
): CSSWarning[] {
  const wordRules = styleRules(word$, WORD);
  let next = warnings;
  const apply = (
    $: CheerioAPI,
    rules: StyleRule[],
    client: string,
    property: string,
    test: StyleTest,
    cover: (el: AnyNode, style: string) => boolean,
    message: string,
    createInfo: boolean,
  ) => {
    const buckets = classify($, rules, property, test, cover, client);
    // One disagreeing row is a lost intent even when every cell is a td.
    if (property === "padding" && rowPaddingDisagrees($)) {
      for (const key of buckets.keys()) buckets.set(key, "open");
    }
    next = applyBuckets(next, client, property, buckets, message, framework, createInfo);
  };
  const never = () => false;
  const wordFill = (el: AnyNode) => coveredByFill(word$, el);

  apply(word$, wordRules, WORD, "border-radius", hit(/border-radius\s*:/i), (el) => coveredByRoundrect(word$, el), "Outlook Classic drops this corner radius, and no v:roundrect covers it.", true);
  // Square corners are Outlook Classic's fallback, not breakage. As a warning,
  // agents told to fix warnings deleted the radius for every client instead.
  next = next.map((w) =>
    w.client === WORD && w.property === "border-radius" && w.severity === "warning"
      ? { ...w, severity: "info" as const, message: SQUARE_CORNERS }
      : w,
  );
  apply(word$, wordRules, WORD, "background-image", backgroundLayer("image"), wordFill, "Outlook Classic drops this background image, and no v:fill covers it.", true);
  apply(word$, wordRules, WORD, "background-position", backgroundLayer("position"), wordFill, "Outlook Classic drops background-position, and no v:fill covers it.", true);
  apply(word$, wordRules, WORD, "background-repeat", backgroundLayer("repeat"), wordFill, "Outlook Classic drops background-repeat, and no v:fill covers it.", true);
  apply(word$, wordRules, WORD, "background-origin", backgroundLayer("origin"), wordFill, "Outlook Classic drops background-origin, and no v:fill covers it.", true);
  apply(word$, wordRules, WORD, "linear-gradient", hit(/linear-gradient\s*\(/i), wordFill, "Outlook Classic drops this linear-gradient, and no v:fill covers it.", true);
  apply(word$, wordRules, WORD, "max-width", hit(/max-width\s*:(?!\s*none)/i), (el, style) => maxWidthCovered(word$, el, style), "Outlook Classic only honours max-width on a table. Wrap the element in a table with a fixed width.", true);
  apply(word$, wordRules, WORD, "min-width", hit(/min-width\s*:/i), (el, style) => minWidthCovered(word$, el, style), "Outlook Classic ignores min-width. Give the box a width, or put it in a cell with one.", true);
  apply(word$, wordRules, WORD, "padding", nonZeroPadding, (el) => paddingCovered(word$, el, true), "Outlook Classic drops this padding. Put it on a table cell, or set mso-padding-alt on one.", true);
  apply(word$, wordRules, WORD, "float", hit(/float\s*:(?!\s*none)/i), never, "Outlook Classic drops this float. The MSO branch needs a table with align.", true);
  apply(word$, wordRules, WORD, "display:flex", hit(/display\s*:\s*(?:inline-)?flex\b/i), never, "Outlook Classic receives this flex box. The MSO branch needs a table.", true);
  apply(word$, wordRules, WORD, "display:grid", hit(/display\s*:\s*(?:inline-)?grid\b/i), never, "Outlook Classic receives this grid box. The MSO branch needs a table.", true);

  return decide(next, WORD, "margin", marginDecision(word$, wordRules), "Outlook Classic drops this margin and nothing else is carrying the space.", framework);
}

/** [hit, property, note needle, message, suggestion, skip Word] */
type SharedLoss = [(live: string) => boolean, string, string, string, string, boolean];

const SHARED_LOSSES: SharedLoss[] = [
  [(live) => cssHas(live, /margin(?:-(?:top|right|bottom|left))?\s*:\s*([^;}]+)/gi, valueIsNegative), "margin", "negative", "This client drops a negative margin. Use padding on a parent cell instead.", "Negative margin is dropped. Use padding on a parent cell instead.", true],
  [(live) => /border-radius\s*:[^;}"'<]*\//i.test(live), "border-radius", "slash", "This client drops the elliptical border-radius slash syntax.", "Drop the / syntax. Use one radius, or longhands without a slash.", false],
  [(live) => /float\s*:\s*(?:inline-start|inline-end)\b/i.test(live), "float", "inline-start", "This client drops float: inline-start and inline-end.", "Use float: left or float: right.", false],
  [(live) => /display\s*:\s*inline-flex\b/i.test(live), "display:flex", "inline-flex", "This client drops display: inline-flex.", "Use display: flex, or a table.", false],
];

/** Losses that are the same on every client whose caniemail note names them. */
function adjustSharedLosses(html: string, warnings: CSSWarning[], framework?: Framework): CSSWarning[] {
  // Outlook-only conditional comments. Every other client reads the markup outside them.
  const live = html.replace(/<!--\[if(?![^\]]*!)[^\]]*(?:mso|vml)[^\]]*\]>[\s\S]*?<!\[endif\]-->/gi, "");
  return SHARED_LOSSES.reduce((next, [hit, property, needle, message, suggestion, skipOutlook]) => {
    if (!hit(live)) return next;
    return noteClients(property, needle).reduce((acc, client) => {
      if (skipOutlook && client === WORD) return acc;
      return decide(acc, client, property, "warning", message, framework, { createInfo: false, suggestion });
    }, next);
  }, warnings);
}

function noteClients(property: string, needle: string): string[] {
  const notes = CSS_SUPPORT_NOTES[property];
  if (!notes) return [];
  const needleLc = needle.toLowerCase();
  return Object.entries(notes)
    .filter(([, lines]) => lines.some((line) => line.toLowerCase().includes(needleLc)))
    .map(([id]) => id);
}

function cssHas(html: string, decl: RegExp, test: (value: string) => boolean): boolean {
  for (const match of html.matchAll(decl)) {
    if (test(match[1] ?? "")) return true;
  }
  return false;
}

function decide(
  warnings: CSSWarning[],
  client: string,
  property: string,
  decision: Decision,
  message: string,
  framework?: Framework,
  opts?: { createInfo?: boolean; suggestion?: string },
): CSSWarning[] {
  if (decision === "skip") return warnings;
  const createInfo = opts?.createInfo ?? true;
  const advice = fixFields(client, property, framework, opts?.suggestion ?? message);
  const has = warnings.some((w) => w.client === client && w.property === property);
  const text = decision === "info" ? COVERED : message;
  if (!has) {
    if (decision === "info" && !createInfo) return warnings;
    return [...warnings, { severity: decision, client, property, message: text, ...advice, suggestion: opts?.suggestion ?? advice.suggestion }];
  }
  return warnings.map((w) => {
    if (w.client !== client || w.property !== property) return w;
    return {
      ...w,
      severity: decision,
      message: decision === "info" ? COVERED : w.message,
      suggestion: opts?.suggestion ?? w.suggestion ?? advice.suggestion,
      ...(w.fix || !advice.fix ? {} : { fix: advice.fix }),
    };
  });
}

function fixFields(
  client: string,
  property: string,
  framework?: Framework,
  suggestion?: string,
): Pick<CSSWarning, "suggestion" | "fix" | "fixType" | "fixIsGenericFallback"> {
  const sug = getSuggestion(property, client, framework);
  const fix = getCodeFix(property, client, framework);
  return {
    suggestion: suggestion ?? sug.text,
    fixType: fix ? "structural" : "css",
    ...(fix ? { fix } : {}),
    ...(framework && sug.isGenericFallback ? { fixIsGenericFallback: true } : {}),
  };
}

/**
 * One bucket per finding selector. Inline findings use the same key as
 * `describeSelector` in analyze.ts. Stylesheet findings have no selector,
 * so they share "".
 *
 * ponytail: two elements with the same key stay one finding. The open one
 * wins, so the score still moves, and a consumer cannot tell them apart
 * until findings are split per element.
 */
function classify(
  $: CheerioAPI,
  rules: StyleRule[],
  property: string,
  test: StyleTest,
  cover: (el: AnyNode, style: string) => boolean,
  client: string,
): Map<string, Bucket> {
  const buckets = new Map<string, Bucket>();
  const mark = (key: string, open: boolean) => {
    if (open || buckets.get(key) === "open") buckets.set(key, "open");
    else if (!buckets.has(key)) buckets.set(key, "covered");
  };
  for (const el of $("[style]").toArray()) {
    if (!clientCanSee(inlineTargetingScope($(el)), client)) continue;
    const style = $(el).attr("style") ?? "";
    // Nothing to lose on an element that is not shown (a preheader).
    if (/(?:^|;)\s*display\s*:\s*none\b/i.test(style)) continue;
    if (!test(style) || losesNothing($, el, style, property)) continue;
    mark(elementKey($, el), !cover(el, style));
  }
  for (const rule of rules) {
    if (!test(rule.body)) continue;
    const nodes = reached($, rule.selector.split(","));
    if (nodes?.length === 0) continue;
    mark("", !nodes || nodes.some((el) => !cover(el, rule.body)));
  }
  return buckets;
}

function applyBuckets(
  warnings: CSSWarning[],
  client: string,
  property: string,
  buckets: Map<string, Bucket>,
  message: string,
  framework: Framework | undefined,
  createInfo: boolean,
): CSSWarning[] {
  if (buckets.size === 0) return warnings;
  const advice = fixFields(client, property, framework, message);
  const anyOpen = [...buckets.values()].some((bucket) => bucket === "open");
  let next = warnings.map((w) => {
    if (w.client !== client || w.property !== property) return w;
    // A finding with no selector is the whole property. One open element keeps it a warning.
    const bucket = w.selector
      ? buckets.get(w.selector)
      : buckets.get("") ?? (anyOpen ? "open" : "covered");
    if (!bucket) return w;
    const info = bucket === "covered";
    return { ...w, severity: info ? "info" as const : "warning" as const, message: info ? COVERED : message };
  });
  if (next.some((w) => w.client === client && w.property === property)) return next;
  const info = !anyOpen;
  if (info && !createInfo) return next;
  next = [...next, {
    severity: info ? "info" : "warning",
    client,
    property,
    message: info ? COVERED : message,
    suggestion: info ? COVERED : advice.suggestion,
    fixType: advice.fixType,
    ...(advice.fix ? { fix: advice.fix } : {}),
    ...(advice.fixIsGenericFallback ? { fixIsGenericFallback: true } : {}),
  }];
  return next;
}

function select($: CheerioAPI, selector: string): AnyNode[] {
  const sel = selector.replace(/::?[a-z-]+(\([^)]*\))?/gi, "").trim();
  if (!sel || sel.includes("@")) return [];
  try {
    return $(sel).toArray();
  } catch {
    return [];
  }
}

/** Same key analyze.ts stores on an inline finding. */
function elementKey($: CheerioAPI, el: AnyNode): string {
  if (el.type !== "tag") return "";
  const tag = ((el as { tagName?: string }).tagName ?? el.name).toLowerCase();
  const id = $(el).attr("id");
  if (id) return `${tag}#${id}`;
  const cls = $(el).attr("class");
  if (cls) return `${tag}.${cls.split(/\s+/)[0]}`;
  if ($(el).attr("href")) return `${tag}[href]`;
  return tag;
}

function clientCanSee(scope: readonly string[] | null, client: string): boolean {
  return scope === null || scope.includes(client);
}

function styleRules($: CheerioAPI, client: string): StyleRule[] {
  const rules: StyleRule[] = [];
  $("style").each((_, el) => {
    let ast: csstree.CssNode;
    try {
      ast = csstree.parse($(el).text());
    } catch {
      return;
    }
    const stack: Array<readonly string[] | null> = [];
    let atScope: readonly string[] | null = null;
    csstree.walk(ast, {
      enter(node: csstree.CssNode) {
        if (node.type === "Atrule") {
          // Outlook Classic never reads an @media block.
          if (client === WORD && node.name.toLowerCase() === "media") return csstree.walk.skip;
          const prelude = node.prelude ? csstree.generate(node.prelude) : "";
          stack.push(atScope);
          const own = prelude ? detectAtRuleTargetingScope(prelude) : null;
          if (own) atScope = own;
        }
        if (node.type !== "Rule") return;
        const selectors: string[] = [];
        if (node.prelude && node.prelude.type === "SelectorList") {
          node.prelude.children.forEach((child: csstree.CssNode) => {
            selectors.push(csstree.generate(child).trim());
          });
        }
        const scope = (selectors.length ? detectSelectorListTargetingScope(selectors) : null) ?? atScope;
        if (!clientCanSee(scope, client) || !node.block) return;
        rules.push({ selector: selectors.join(","), body: csstree.generate(node.block) });
      },
      leave(node: csstree.CssNode) {
        if (node.type === "Atrule") atScope = stack.pop() ?? null;
      },
    });
  });
  return rules;
}

function tagName(el: AnyNode): string {
  return el.type === "tag" ? el.name.toLowerCase() : "";
}

/** A roundrect covers the control it wraps, or the control whose only content it is. */
function coveredByRoundrect($: CheerioAPI, el: AnyNode): boolean {
  if ($(el).parents().toArray().some((parent) => tagName(parent) === "v:roundrect")) return true;
  const children = $(el).children().toArray();
  if (!children.some((child) => tagName(child) === "v:roundrect")) return false;
  const text = $(el).contents().toArray().some((node) => node.type === "text" && node.data.trim() !== "");
  if (text) return false;
  return children.every((child) => {
    const name = tagName(child);
    return name === "v:roundrect" || name.startsWith("v:") || name.startsWith("w:") || name === "center";
  });
}

/** A fill covers the container it paints. A bare v:rect does not, and neither does a nested card. */
function coveredByFill($: CheerioAPI, el: AnyNode): boolean {
  if (tagName(el) === "v:background" || (FILL_SHAPES.has(tagName(el)) && shapePaints($, el))) return true;
  if ($(el).children().toArray().some((child) => shapePaints($, child))) return true;
  const parent = $(el).parent().get(0);
  const host = tagName(el) === "center" || tagName(el) === "v:textbox";
  return !!parent && host && shapePaints($, parent);
}

function shapePaints($: CheerioAPI, el: AnyNode): boolean {
  const name = tagName(el);
  if (name === "v:fill" || name === "v:background") return true;
  if (!FILL_SHAPES.has(name) || name === "v:group") return false;
  return $(el).find("*").toArray().some((node) => tagName(node) === "v:fill");
}

/**
 * Word ignores max-width, so the width has to come from somewhere it reads.
 * $ is the MSO branch, so a ghost table from an `[if mso]` comment is a real
 * element here. Covered when the box is a table, an image with a width
 * attribute (Word sizes it from that), or when a table or cell of the same
 * width wraps it (a hybrid column's ghost `<td width>`) or is its first child
 * (Cerberus's container, which opens the ghost table inside the div).
 */
function maxWidthCovered($: CheerioAPI, el: AnyNode, style: string): boolean {
  const tag = tagName(el);
  if (tag === "table") return true;
  if (tag === "img" && pxLength($(el).attr("width") ?? "") !== null) return true;
  const want = pxLength(/max-width\s*:\s*([^;]+)/i.exec(style)?.[1] ?? "");
  if (want === null) return false;
  const sized = (node: AnyNode) => pxLength($(node).attr("width") ?? "") === want;
  if ($(el).parents("table, td, th").toArray().some(sized)) return true;
  const first = $(el).children().first();
  return first.is("table") && sized(first[0]);
}

/** A hybrid column's floor: Word ignores min-width, a ghost cell at least as wide holds it. */
function minWidthCovered($: CheerioAPI, el: AnyNode, style: string): boolean {
  const value = /min-width\s*:\s*([^;]+)/i.exec(style)?.[1] ?? "";
  // Word reads width:100%, so min-width:100% beside it adds nothing.
  if (/^100%/.test(value.trim())) return fullWidth($, el);
  const want = pxLength(value);
  if (want === null) return false;
  const own = pxLength($(el).attr("width") ?? "");
  if (own !== null && own >= want) return true;
  return $(el)
    .parents("table, td, th")
    .toArray()
    .some((node) => (pxLength($(node).attr("width") ?? "") ?? 0) >= want);
}

function pxLength(value: string): number | null {
  const match = value.trim().match(/^(\d+(?:\.\d+)?)(?:px)?$/i);
  return match ? Number(match[1]) : null;
}

function paddingCovered($: CheerioAPI, el: AnyNode, msoAlt: boolean): boolean {
  const tag = tagName(el);
  if (tag === "td" || tag === "th") return true;
  // React Email's button: Word gets its width from mso-font-width spacers.
  if ($(el).find('i[style*="mso-font-width"]').length) return true;
  if (!msoAlt) return false;
  return $(el).parents("td, th").toArray().some((cell) =>
    /mso-padding-alt\s*:/i.test($(cell).attr("style") ?? ""),
  );
}

function rowPaddingDisagrees($: CheerioAPI): boolean {
  let disagrees = false;
  $("tr").each((_, row) => {
    const values = new Set<string>();
    $(row).children("td, th").each((__, cell) => {
      const value = verticalPadding($(cell).attr("style") ?? "");
      if (value !== null) values.add(value);
    });
    if (values.size > 1) disagrees = true;
  });
  return disagrees;
}

function verticalPadding(style: string): string | null {
  const top = style.match(/(?:^|;)\s*padding-top\s*:\s*([^;]+)/i);
  const bottom = style.match(/(?:^|;)\s*padding-bottom\s*:\s*([^;]+)/i);
  if (top || bottom) {
    const above = top?.[1]?.trim() ?? "";
    const below = bottom?.[1]?.trim() ?? "";
    return above === below ? above || below : `${above}/${below}`;
  }
  const all = style.match(/(?:^|;)\s*padding\s*:\s*([^;]+)/i);
  if (!all) return null;
  const parts = all[1].trim().split(/\s+/);
  if (parts.length === 1 || parts.length === 2) return parts[0];
  return `${parts[0]}/${parts[2]}`;
}

function marginDecision($: CheerioAPI, rules: StyleRule[]): Decision {
  let relevant = false;
  let problem = false;
  const note = (style: string, el: AnyNode | null, selector?: string) => {
    for (const decl of style.matchAll(/margin(?:-(?:top|right|bottom|left))?\s*:\s*([^;]+)/gi)) {
      const value = decl[1].trim();
      if (value.split(/\s+/).every((part) => /^(0|0px|0%)$/i.test(part))) continue;
      const negative = valueIsNegative(value);
      const auto = /\bauto\b/i.test(value);
      const onSpanOrBody = el
        ? tagName(el) === "span" || tagName(el) === "body"
        : !!selector && isSpanOrBody(selector);
      if (!negative && !auto && !onSpanOrBody) continue;
      relevant = true;
      if (negative) {
        problem = true;
        continue;
      }
      if (auto) {
        if (el ? !centered($, el) : !selectorCentered($, selector ?? "")) problem = true;
        continue;
      }
      const carried = el
        ? tagName(el) === "body" ? documentHasPaddedCell($) : paddedCell($, el)
        : selectorCarried($, selector ?? "");
      if (!carried) problem = true;
    }
  };
  $("[style]").each((_, el) => note($(el).attr("style") ?? "", el));
  for (const rule of rules) note(rule.body, null, rule.selector);
  if (!relevant) return "skip";
  return problem ? "warning" : "info";
}

/** `span` or `body` as an element, not a class like `.body-copy`. */
function isSpanOrBody(selector: string): boolean {
  return /(?:^|[\s,>+~])(?:span|body)(?=$|[\s,.#:[>+~])/i.test(selector);
}

function selectorCarried($: CheerioAPI, selector: string): boolean {
  const nodes = select($, selector);
  if (nodes.length === 0) return false;
  return nodes.every((el) => tagName(el) === "body" ? documentHasPaddedCell($) : paddedCell($, el));
}

function valueIsNegative(value: string): boolean {
  return value.trim().split(/\s+/).some((part) => /^-\d/.test(part));
}

function centered($: CheerioAPI, el: AnyNode): boolean {
  if (($(el).attr("align") ?? "").toLowerCase() === "center") return true;
  return $(el).parents("[align]").toArray().some((parent) =>
    ($(parent).attr("align") ?? "").toLowerCase() === "center",
  );
}

function selectorCentered($: CheerioAPI, selector: string): boolean {
  let nodes: AnyNode[];
  try {
    nodes = $(selector).toArray();
  } catch {
    return false;
  }
  return nodes.length > 0 && nodes.every((el) => centered($, el));
}

function paddedCell($: CheerioAPI, el: AnyNode): boolean {
  return $(el).parents("td, th").toArray().some((cell) => cellIsPadded($, cell));
}

function documentHasPaddedCell($: CheerioAPI): boolean {
  return $("td, th").toArray().some((cell) => cellIsPadded($, cell));
}

function cellIsPadded($: CheerioAPI, cell: AnyNode): boolean {
  const style = $(cell).attr("style") ?? "";
  return /(?:^|[^-])padding(?:-(?:top|right|bottom|left))?\s*:/i.test(style)
    || /mso-padding-alt\s*:/i.test(style)
    || $(cell).attr("padding") !== undefined;
}

const BODY_CLIENTS = Object.entries(CSS_SUPPORT["<body>"] ?? {})
  .filter(([, level]) => level === "unsupported" || level === "partial")
  .map(([id]) => id);

function adjustBody($: CheerioAPI, warnings: CSSWarning[]): CSSWarning[] {
  if (!bodyBackgroundLost($)) return warnings;
  const extra: CSSWarning[] = [];
  for (const client of BODY_CLIENTS) {
    if (warnings.some((w) => w.client === client && w.property === "body-background")) continue;
    // `<body>` already costs this client a point. A second property would charge the same loss twice.
    if (warnings.some((w) => w.client === client && w.property === "<body>" && w.severity !== "info")) continue;
    extra.push({
      severity: "warning",
      client,
      property: "body-background",
      message: "This client replaces <body>, so a background that exists only there is lost. Repeat it on a full-width wrapper table.",
      suggestion: "Repeat the background on a full-width wrapper table.",
      fixType: "structural",
    });
  }
  return extra.length ? [...warnings, ...extra] : warnings;
}

/** Every client draws an email on white, so a white body is there anyway. */
function isWhite(value: string): boolean {
  const c = parseColor(value);
  return !!c && c.a === 1 && c.r === 255 && c.g === 255 && c.b === 255;
}

function bodyBackgroundLost($: CheerioAPI): boolean {
  const body = $("body").first();
  const declared = backgroundsOf(body.attr("style") ?? "");
  const bgcolor = body.attr("bgcolor");
  const background = body.attr("background");
  if (bgcolor) declared.push(bgcolor);
  if (background) declared.push(background);
  $("style").each((_, el) => {
    for (const rule of $(el).text().split("}")) {
      const at = rule.indexOf("{");
      if (at === -1) continue;
      const selector = rule.slice(0, at);
      if (!/(?:^|[\s,])body\b/i.test(selector)) continue;
      if (ruleCoversWrapper($, selector)) continue;
      declared.push(...backgroundsOf(rule.slice(at + 1)));
    }
  });
  const values = [...new Set(declared.map(normalise).filter((value) => value && !isWhite(value)))];
  if (values.length === 0) return false;
  return values.some((value) => !wrapperRepeats($, value));
}

/**
 * Does this rule also paint a full-width wrapper? `body, .wrapper { background: … }`
 * repeats the background itself. Only the rightmost compound of each part is
 * matched: `[data-ogsc] .wrapper` targets an attribute the client adds, which
 * the source never has.
 */
function ruleCoversWrapper($: CheerioAPI, selector: string): boolean {
  return selector.split(",").some((part) => {
    if (/(?:^|\s)body\b/i.test(part)) return false;
    const subject = part.trim().split(/[\s>+~]+/).pop() ?? "";
    return select($, subject).some((el) => fullWidth($, el));
  });
}

function backgroundsOf(style: string): string[] {
  const found: string[] = [];
  for (const match of style.matchAll(/background(?:-color|-image)?\s*:\s*([^;]+)/gi)) {
    found.push(match[1]);
  }
  return found;
}

function wrapperRepeats($: CheerioAPI, value: string): boolean {
  let repeats = false;
  const rules = styleRules($, GMAIL[0]).filter((rule) => narrows(rule.body));
  $("table, td, th, div").each((_, el) => {
    if (!(tagName(el) === "div" ? wrapsMessage($, el, rules) : fullWidth($, el))) return;
    const candidates = [
      ...backgroundsOf($(el).attr("style") ?? ""),
      $(el).attr("bgcolor") ?? "",
      $(el).attr("background") ?? "",
    ];
    if (candidates.some((candidate) => normalise(candidate) === value)) repeats = true;
  });
  return repeats;
}

/** Values that leave a block as wide as its parent, in the flow and shown. */
const KEEPS_FULL_WIDTH: Record<string, RegExp> = {
  width: /^(?:100%|auto)?$/i,
  "max-width": /^(?:100%|none)?$/i,
  float: /^(?:none)?$/i,
  position: /^(?:static|relative)?$/i,
  display: /^(?:block)?$/i,
  "margin-left": /^(?:0[a-z%]*|auto)?$/i,
  "margin-right": /^(?:0[a-z%]*|auto)?$/i,
};

/** Does this style make a block narrower than its parent, move it or hide it? */
function narrows(style: string): boolean {
  const css = parseInlineStyle(style.replace(/^{|}$/g, ""));
  const read = (prop: string) => (css.get(prop) ?? "").replace(/!\s*important/i, "").trim();
  const [top, right = top, , left = right] = read("margin").split(/\s+/);
  return (
    [left, right].some((side) => !KEEPS_FULL_WIDTH["margin-left"].test(side)) ||
    Object.entries(KEEPS_FULL_WIDTH).some(([prop, keeps]) => !keeps.test(read(prop)))
  );
}

/**
 * A `<div>` is as wide as its parent, so one that wraps the whole message
 * repeats the body's background. Real Gmail, Yahoo and Proton drew it across
 * the message column for three senders (fidelity bench 2026-11-09).
 */
function wrapsMessage($: CheerioAPI, el: AnyNode, narrowing: StyleRule[]): boolean {
  for (let node = $(el); node.length && !node.is("body"); node = node.parent()) {
    if (!node.is("div, center")) return false;
    if (narrows(node.attr("style") ?? "")) return false;
    if (narrowing.some((rule) => select($, rule.selector).includes(node[0]))) return false;
    if (node.siblings().toArray().some((sibling) => !rendersNothing($, sibling))) return false;
  }
  return true;
}

/** Hidden, or no text and no picture bigger than an open pixel. */
function rendersNothing($: CheerioAPI, el: AnyNode): boolean {
  if ($(el).is("style, script") || /display\s*:\s*none/i.test($(el).attr("style") ?? "")) return true;
  if ($(el).text().trim() !== "") return false;
  return $(el).find("img").add($(el).filter("img")).toArray()
    .every((img) => Number($(img).attr("width") || Infinity) <= 1);
}

/** `width:100%` itself, not max-width or min-width. */
const FULL_WIDTH = /(?:^|[;\s])width\s*:\s*100%/i;

function fullWidth($: CheerioAPI, el: AnyNode): boolean {
  const width = ($(el).attr("width") ?? "").trim();
  const style = $(el).attr("style") ?? "";
  if (width === "100%" || FULL_WIDTH.test(style)) return true;
  if (tagName(el) !== "td" && tagName(el) !== "th") return false;
  return $(el).parents("table").toArray().some((table) => {
    const tableWidth = ($(table).attr("width") ?? "").trim();
    return tableWidth === "100%" || FULL_WIDTH.test($(table).attr("style") ?? "");
  });
}

function normalise(value: string): string {
  return value.trim().toLowerCase().replace(/!important/g, "").replace(/['"]/g, "").replace(/\s+/g, "");
}

function appendKillers(
  warnings: CSSWarning[],
  html: string,
  wordHtml: string,
  vml: VmlReport,
  framework?: Framework,
): CSSWarning[] {
  const extra: CSSWarning[] = [];
  const seen = new Set(warnings.map((w) => `${w.client}:${w.property}`));
  const push = (client: string, property: string, severity: Severity, message: string) => {
    const key = `${client}:${property}`;
    if (seen.has(key)) return;
    seen.add(key);
    extra.push({
      severity,
      client,
      property,
      message,
      suggestion: getStyleSurvivalNote(property, framework) ?? message,
      fixType: "css",
    });
  };

  const liveIssues = checkStyleSurvival(html).issues;
  const wordIssues = wordHtml === html ? liveIssues : checkStyleSurvival(wordHtml).issues;
  for (const issue of liveIssues) {
    for (const client of issue.clients) {
      if (client === WORD) continue;
      push(client, issue.rule, issue.severity, issue.message);
    }
  }
  for (const issue of wordIssues) {
    for (const client of issue.clients) {
      if (client !== WORD) continue;
      push(client, issue.rule, issue.severity, issue.message);
    }
  }
  for (const issue of checkSize(html).issues) {
    if (issue.rule !== "gmail-style-truncated") continue;
    for (const client of GMAIL) push(client, issue.rule, issue.severity, issue.message);
  }
  for (const issue of vml.issues) {
    if (issue.rule === "vml-arcsize-range") continue;
    if (!/v:(?:roundrect|fill|background)\b/i.test(issue.message)) continue;
    push(WORD, issue.rule, issue.severity, issue.message);
  }
  return extra.length ? [...warnings, ...extra] : warnings;
}
