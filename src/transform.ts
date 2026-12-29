import * as cheerio from "cheerio";
import * as csstree from "css-tree";
import type { AnyNode, Element, Text } from "domhandler";
import type { CSSWarning, Framework, TransformResult } from "./types";
import {
  CSS_SUPPORT,
  GMAIL_STRIPPED_PROPERTIES,
  OUTLOOK_WORD_UNSUPPORTED,
  STRUCTURAL_FIX_PROPERTIES,
} from "./rules/css-support";
import { getCodeFix, getSuggestion, isCodeFixGenericFallback } from "./fix-snippets";
import { parseInlineStyle, serializeStyle, splitStyleDeclarations } from "./style-utils";
import { backgroundShorthandColor } from "./color-utils";
import { downlevelCSS } from "./downlevel";
import { applyMsoHide, resolveMsoBranch, vmlToCss } from "./vml-render";
import { hideWordHiddenText } from "./word-hidden-text";
import { applyWordBoxModel, prepareWordSource } from "./word-layout";
import { MAX_HTML_SIZE } from "./constants";
import { shouldPreserveSelector, applyTargetingSimulation } from "./rules/targeting-matchers";
import { OBSERVED_OVERRIDES } from "./rules/observed-overrides";

// =============================================================================
// Shared helpers
// =============================================================================

/**
 * The one client whose renderer is Microsoft Word rather than a browser engine,
 * and so the only one that reads conditional comments and `mso-` properties.
 */
function isWordEngineClient(clientId: string): boolean {
  return clientId === "outlook-windows-legacy";
}

/** Check if a selector contains pseudo-classes or pseudo-elements. */
function hasPseudoSelector(selector: string): boolean {
  // Match :pseudo or ::pseudo, but not bare : in attribute selectors like [attr:value]
  // This catches :hover, :focus, :nth-of-type, :not(), ::before, ::after, etc.
  return /(?<![[\w])::?[a-z][\w-]*(?:\(|(?=[^(]))/i.test(selector);
}

/** Add !important to all declarations in an at-rule AST node. */
function addImportantToDeclarations(node: csstree.CssNode): void {
  csstree.walk(node, {
    visit: "Declaration",
    enter(decl: csstree.CssNode) {
      if (decl.type !== "Declaration") return;
      if (decl.important) return;
      decl.important = true;
    },
  });
}

/** Inline <style> blocks into elements using css-tree. Returns non-inlinable CSS. */
const isImportant = (value: string) => /!important/i.test(value);

/** Declarations as a map where a later one replaces an earlier one, unless only the earlier is !important. */
function cascade(into: Map<string, string>, declText: string): Map<string, string> {
  for (const part of splitStyleDeclarations(declText)) {
    const i = part.indexOf(":");
    if (i < 0) continue;
    const prop = part.slice(0, i).trim().toLowerCase();
    const value = part.slice(i + 1).trim();
    if (!prop) continue;
    const kept = into.get(prop);
    if (kept !== undefined && isImportant(kept) && !isImportant(value)) continue;
    // Re-inserted, so the property moves to the end: order decides between a
    // shorthand and its longhands.
    into.delete(prop);
    into.set(prop, value);
  }
  return into;
}

/**
 * What an element was given: by its own style attribute and by stylesheet
 * rules. Kept apart because the two do not cascade as one list. Within each,
 * the last declaration wins, which is what every client measured does with a
 * property written twice (Emailens probe sheet 04-typography c14-c18, Gmail
 * included). Between them the attribute wins, unless only the rule is
 * !important.
 *
 * Merging them as one list, first value kept, got both halves wrong: an
 * author's `font-size:16px;font-size:10px` rendered at 16px, and the first
 * matching rule beat every later one.
 * ponytail: rules apply in source order, not by specificity. Add specificity
 * if an email turns up where it changes the result.
 */
interface Inlined {
  author: Map<string, string>;
  sheet: Map<string, string>;
}

function mergeInline(state: Inlined, declText: string): string {
  cascade(state.sheet, declText);
  const out = new Map(state.sheet);
  for (const [prop, value] of state.author) {
    const fromSheet = out.get(prop);
    if (fromSheet !== undefined && isImportant(fromSheet) && !isImportant(value)) continue;
    out.delete(prop);
    out.set(prop, value);
  }
  return serializeStyle(out);
}

interface InlineRule {
  selector: string;
  /** specificity(): ids x 10000 + classes x 100 + types */
  weight: number;
  declText: string;
  /** The client's own rule, not the email's. */
  client?: true;
}

/** Whether two declaration lists set a property in common. */
function sameProperty(a: string, b: string): boolean {
  const props = (d: string) => d.split(";").map((p) => p.split(":")[0].trim().toLowerCase());
  const mine = new Set(props(b));
  return props(a).some((p) => p && mine.has(p));
}

/**
 * A client's own link colour (Gmail web's #15c), as the rule it is. Measured
 * in real Gmail web (emailens fidelity bench, 2026-11-09): it beat an email's
 * `a{color}` (0,0,1) and lost to `.logo a{color}` (0,1,1), so it weighs just
 * under one class and one type. A bare `mailto:` loses its target in Gmail,
 * and the rule misses it; `#` keeps it.
 * ponytail: the weight is bracketed by those two observations, not known.
 */
function linkRule(color: string): InlineRule {
  return { selector: 'a[href]:not([href="mailto:"])', weight: 100.5, declText: `color: ${color}`, client: true };
}

/** ponytail: any rule of the email's wins; the real rule's weight is unmeasured. */
const NO_UNDERLINE_RULE: InlineRule = { selector: "a[href]", weight: 0, declText: "text-decoration: none", client: true };

/**
 * A selector's CSS specificity as one sortable number: ids, then classes and
 * attributes, then types. Pseudo-classes and pseudo-elements never reach it:
 * a rule with one is kept as a rule, not inlined.
 * ponytail: a part count over 99 would carry into the next rank.
 */
function specificity(selector: csstree.CssNode): number {
  let ids = 0;
  let classes = 0;
  let types = 0;
  csstree.walk(selector, (node) => {
    if (node.type === "IdSelector") ids++;
    else if (node.type === "ClassSelector" || node.type === "AttributeSelector") classes++;
    else if (node.type === "TypeSelector" && node.name !== "*") types++;
  });
  return ids * 10_000 + classes * 100 + types;
}

/**
 * `keepFontFace` is false for a client that ignores @font-face (Gmail): its
 * preview must not load a web font the real inbox never shows.
 * `clientRules` are the client's own stylesheet, cascaded with the email's.
 */
function inlineStyles($: cheerio.CheerioAPI, keepFontFace = true, clientRules: InlineRule[] = []): string {
  const styleBlocks: string[] = [];
  $("style").each((_, el) => {
    styleBlocks.push($(el).text());
  });

  if (styleBlocks.length === 0 && clientRules.length === 0) return "";

  const preserved: string[] = [];
  const inlined = new WeakMap<object, Inlined>();
  // One entry per selector of each rule: applied by weight, then source order.
  // The client's rules come first, so the email wins a tie.
  const rules: InlineRule[] = [...clientRules];
  // The email's rules kept as rules (client targeting such as `u + .body a`).
  const kept: InlineRule[] = [];

  for (const block of styleBlocks) {
    let ast: csstree.CssNode;
    try {
      ast = csstree.parse(block, { parseCustomProperty: true });
    } catch {
      continue;
    }

    // Collect non-inlinable at-rules (@media, @supports, @keyframes)
    csstree.walk(ast, {
      visit: "Atrule",
      enter(node: csstree.CssNode) {
        if (node.type !== "Atrule") return;
        const name = node.name.toLowerCase();
        if (name === "font-face" && !keepFontFace) {
          node.block = null;
          return this.skip;
        }
        if (name === "media" || name === "supports" || name === "keyframes" || name === "-webkit-keyframes" || name === "font-face") {
          // Add !important to declarations inside @media/@supports so they override inline styles
          if (name === "media" || name === "supports") {
            addImportantToDeclarations(node);
          }
          preserved.push(csstree.generate(node));
          // The second walk visits every Rule, including ones inside this at-rule.
          // Drop the block after preserving it so @media heroes are not inlined.
          node.block = null;
          return this.skip;
        }
      },
    });

    // Inline regular rules and collect pseudo-selector rules
    csstree.walk(ast, {
      visit: "Rule",
      enter(node: csstree.CssNode) {
        if (node.type !== "Rule" || node.prelude.type !== "SelectorList") return;

        const declarations = csstree.generate(node.block);
        const declText = declarations.slice(1, -1).trim();
        if (!declText) return;

        const selectorText = csstree.generate(node.prelude);

        const isClientTargeting = shouldPreserveSelector(selectorText);

        if (hasPseudoSelector(selectorText) || isClientTargeting) {
          preserved.push(csstree.generate(node));
          // Kept as a rule, it still outweighs the client's own (below).
          if (!hasPseudoSelector(selectorText))
            node.prelude.children.forEach((selector) => {
              kept.push({ selector: csstree.generate(selector), weight: specificity(selector), declText });
            });
          return;
        }

        node.prelude.children.forEach((selector) => {
          rules.push({ selector: csstree.generate(selector), weight: specificity(selector), declText });
        });
      },
    });
  }

  // Array.prototype.sort is stable: equal weights keep source order.
  for (const { selector, declText, weight, client } of rules.sort((a, b) => a.weight - b.weight)) {
    try {
      $(selector).each((_, el) => {
        // Inlined, the client's rule would outrank the email's kept rules;
        // in the client a heavier one setting the same property wins.
        if (client && kept.some((k) => k.weight > weight && sameProperty(k.declText, declText) && $(el).is(k.selector)))
          return;
        let state = inlined.get(el);
        if (!state) {
          state = { author: cascade(new Map(), $(el).attr("style") || ""), sheet: new Map() };
          inlined.set(el, state);
        }
        $(el).attr("style", mergeInline(state, declText));
      });
    } catch {
      // Invalid selector for cheerio, skip
    }
  }

  return preserved.join("\n");
}

/** Build a CSSWarning with framework-aware suggestion + fix + fallback flag. */
function makeWarning(
  base: Omit<CSSWarning, "suggestion" | "fix" | "fixIsGenericFallback" | "fixType">,
  prop: string,
  clientId: string,
  framework?: Framework,
): CSSWarning {
  const sug = getSuggestion(prop, clientId, framework);
  const fix = getCodeFix(prop, clientId, framework);
  const isFallback = framework && (
    (sug?.isGenericFallback) ||
    (fix && isCodeFixGenericFallback(prop, clientId, framework))
  );
  return {
    ...base,
    ...(sug ? { suggestion: sug.text } : {}),
    ...(fix ? { fix } : {}),
    ...(isFallback ? { fixIsGenericFallback: true } : {}),
    fixType: STRUCTURAL_FIX_PROPERTIES.has(prop) ? "structural" : "css",
  };
}

/** Detect animation/transition usage in inline styles and <style> blocks. */
function detectAnimations($: cheerio.CheerioAPI): boolean {
  let found = false;

  $("[style]").each((_, el) => {
    const style = $(el).attr("style") || "";
    const props = parseInlineStyle(style);
    props.forEach((_, prop) => {
      if (
        prop === "animation" || prop === "transition" ||
        prop.startsWith("animation-") || prop.startsWith("transition-")
      ) {
        found = true;
      }
    });
  });

  if (!found) {
    $("style").each((_, el) => {
      try {
        const ast = csstree.parse($(el).text());
        csstree.walk(ast, {
          enter(node: csstree.CssNode) {
            if (node.type === "Declaration") {
              const prop = node.property.toLowerCase();
              if (prop === "animation" || prop === "transition" ||
                  prop.startsWith("animation-") || prop.startsWith("transition-")) {
                found = true;
              }
            }
          },
        });
      } catch { /* skip unparseable CSS */ }
    });
  }

  return found;
}

// =============================================================================
// Data-driven client config
// =============================================================================

interface ClientTransformConfig {
  id: string;
  /**
   * The client's own colour for links, from a rule that outranks an email's
   * tag and class rules but not an inline colour or !important.
   */
  linkColor?: string;
  /** The client underlines no link the email leaves unstyled. */
  noLinkUnderline?: boolean;
  /** CSS properties stripped from inline styles */
  strippedProperties: Set<string>;
  /** How stripped properties are treated: "strip" removes them, "info" just warns */
  stripMode: "strip" | "info";
  /** Custom value-level checks (e.g., display:grid but not display:flex) */
  valueStrips?: Array<{ prop: string; pattern: RegExp }>;
  /** Whether to inline <style> blocks and remove them */
  inlineAndStripStyles: boolean;
  /** Whether to strip <link rel="stylesheet"> */
  stripExternalStylesheets: boolean;
  /** Whether to strip <form> elements */
  stripForms: boolean;
  /** Keep forms but remove where they submit: `action`, `formaction`, and
   *  `type="email"` on inputs (real Yahoo web, 2026-10-29). */
  dropFormActions?: boolean;
  /** Whether to strip <svg> elements */
  stripSvg: boolean;
  /** Whether to remove the legacy `background` attribute. The Word engine paints
   *  no background image by either route, which is the entire reason the VML
   *  bulletproof pattern exists; a browser preview honours the attribute, so
   *  leaving it in draws a hero the real client cannot draw. */
  stripBackgroundAttribute?: boolean;
  /** Remove animations from <style> blocks as well as inline: @keyframes rules
   *  and `animation*` declarations. For clients that keep the <style> block but
   *  do not run its animations (Outlook.com, Microsoft 365, Word); the inline
   *  strip alone left a class-applied animation running in the preview. */
  stripStyleAnimations?: boolean;
  /** Drop a `text-decoration` that names more than a line (`underline wavy
   *  #d33`), inline and in <style> blocks. Observed on real Apple Mail, iPhone,
   *  Outlook for Mac and Outlook 2016 (2026-10-14): the whole declaration is
   *  ignored, so no line is drawn at all, not a plain one. */
  dropTextDecorationShorthand?: boolean;
  /** Style rules the client drops from <style> blocks, matched on the
   *  selector text. A rule goes whole, as a real sanitiser does. */
  dropSelectors?: RegExp;
  /** At-rules the client drops from <style> blocks, matched on the rule's
   *  head as written, "@media screen" or "@supports (display:block)". */
  dropAtRules?: RegExp;
  /** The width, in CSS px, @media width conditions are evaluated at when it
   *  is not the layout's: a client that shows the email in a pane of a wider
   *  window. A block false there goes; one true is unwrapped, so it applies
   *  in a preview laid out at the pane's width (see mediaAtWidth). */
  mediaWidth?: number;
  /** Properties the client ignores in <style> blocks and inline, matched on
   *  the name, keeping earlier declarations (strippedProperties collapses a
   *  style attribute to one value per property, so it cannot). */
  dropProperties?: RegExp;
  /** Declarations the client ignores wherever they are, matched on
   *  "property:value" as written ("position:relative", "width:calc(...)").
   *  Earlier declarations of the same property stay, because the real client
   *  keeps them: `width:0;width:calc(...)` renders 0 wide, not full width. */
  dropValues?: RegExp;
  /** Values the client drops from a `background-image` written inline, but not
   *  from one in a <style> rule. Applied before the rules are inlined.
   *  `why` completes "<client> drops". */
  dropInlineBackgroundImage?: { value: RegExp; why: string };
  /** The client ignores background-size, as a property and as the `/ size`
   *  part of a background shorthand, and paints the image at its own size. */
  dropBackgroundSize?: boolean;
  /** The client drops a whole <style> block when one of its @media queries is
   *  a comma-separated list (`screen and (max-width:600px), print`). */
  dropCommaMediaBlocks?: boolean;
  /** Nested rules the client ignores (CSS nesting), with their declarations. */
  dropNesting?: boolean;
  /** Elements the client removes, as a CSS selector ("picture source"). */
  dropElements?: string;
  /** Attributes the client removes from every element, matched on the name. */
  dropAttributes?: RegExp;
  /** A <p>, <div> or <span> whose only content is &nbsp; is drawn empty, so a
   *  spacer collapses to its explicit height (0 without one). */
  emptyNbspBlocks?: boolean;
  /** The client turns a bare email address in the text into a mailto link,
   *  drawn in its own link colour. */
  autolinkEmails?: { color: string; underline: boolean };
  /** Additional checks to run (animation detection, dark mode hints, etc.) */
  additionalChecks?: (
    $: cheerio.CheerioAPI,
    clientId: string,
    html: string,
    framework?: Framework,
  ) => CSSWarning[];
}

// -- Shared additional check functions --

function gmailAdditionalChecks(
  $: cheerio.CheerioAPI,
  clientId: string,
  _html: string,
  framework?: Framework,
): CSSWarning[] {
  const warnings: CSSWarning[] = [];

  // Check for @font-face (must happen before style removal, called pre-strip)
  let hasAtFontFace = false;
  $("style").each((_, el) => {
    try {
      const ast = csstree.parse($(el).text());
      csstree.walk(ast, {
        enter(node: csstree.CssNode) {
          if (node.type === "Atrule" && node.name === "font-face") {
            hasAtFontFace = true;
          }
        },
      });
    } catch { /* skip unparseable CSS */ }
  });
  if (hasAtFontFace) {
    warnings.push(makeWarning({
      severity: "warning",
      client: clientId,
      property: "@font-face",
      message: "Gmail does not support custom web fonts.",
    }, "@font-face", clientId, framework));
  }

  return warnings;
}

function gmailPostChecks(
  $: cheerio.CheerioAPI,
  clientId: string,
  _html: string,
  framework?: Framework,
): CSSWarning[] {
  const warnings: CSSWarning[] = [];

  // Remove MSO conditional comments
  $("*")
    .contents()
    .filter(function () {
      return this.type === "comment";
    })
    .each(function () {
      const commentText = (this as unknown as { data: string }).data || "";
      if (commentText.includes("<style") || commentText.includes("[if mso]") || commentText.includes("[if gte mso")) {
        $(this).remove();
      }
    });

  const styleSug = getSuggestion("<style>:partial", clientId, framework);
  warnings.push({
    severity: "info",
    client: clientId,
    property: "<style>",
    message: "Gmail partially supports <style> blocks (head only, 16KB limit). Inlining recommended for safety.",
    suggestion: styleSug.text,
  });

  return warnings;
}

function outlookWindowsAdditionalChecks(
  $: cheerio.CheerioAPI,
  clientId: string,
  _html: string,
  framework?: Framework,
): CSSWarning[] {
  const warnings: CSSWarning[] = [];

  if ($("[style*='border-radius']").length > 0) {
    warnings.push(makeWarning({
      severity: "warning",
      client: clientId,
      property: "border-radius",
      message: "Outlook Classic ignores border-radius. Buttons and containers will have sharp corners.",
    }, "border-radius", clientId, framework));
  }

  if ($("[style*='max-width']").not("table").length > 0) {
    warnings.push(makeWarning({
      severity: "warning",
      client: clientId,
      property: "max-width",
      message: "Outlook Classic ignores max-width except on tables.",
    }, "max-width", clientId, framework));
  }

  const hasDivLayout =
    $("div[style*='display']").length > 0 ||
    $("div[style*='flex']").length > 0 ||
    $("div[style*='grid']").length > 0;

  if (hasDivLayout) {
    warnings.push(makeWarning({
      severity: "error",
      client: clientId,
      property: "display:flex",
      message: "Outlook Classic uses Microsoft Word for rendering. Flexbox and Grid layouts will break.",
    }, "display:flex", clientId, framework));
  }

  if (
    $("[style*='background-image']").length > 0 ||
    $("[style*='background:']").filter((_, el) =>
      ($(el).attr("style") || "").includes("url(")
    ).length > 0
  ) {
    warnings.push(makeWarning({
      severity: "warning",
      client: clientId,
      property: "background-image",
      message: "Outlook Classic requires VML for background images.",
    }, "background-image", clientId, framework));
  }

  return warnings;
}

function appleMailAdditionalChecks(
  $: cheerio.CheerioAPI,
  clientId: string,
): CSSWarning[] {
  const warnings: CSSWarning[] = [];

  const imgsWithTransparentBg = $("img").filter((_, el) => {
    const src = $(el).attr("src") || "";
    return src.endsWith(".png") || src.endsWith(".svg");
  });

  if (imgsWithTransparentBg.length > 0) {
    warnings.push({
      severity: "info",
      client: clientId,
      property: "dark-mode",
      message: "PNG/SVG images with transparent backgrounds may become invisible in Apple Mail dark mode.",
      suggestion: "Add a white background or padding around images, or use dark-mode-friendly image variants.",
    });
  }

  return warnings;
}

function yahooAdditionalChecks(
  $: cheerio.CheerioAPI,
  clientId: string,
  _html: string,
  framework?: Framework,
): CSSWarning[] {
  const warnings: CSSWarning[] = [];

  warnings.push({
    severity: "info",
    client: clientId,
    property: "class",
    message: "Yahoo Mail rewrites CSS class names with a prefix. Class-based selectors in <style> blocks will still work but the names change.",
  });

  if (
    $("[style*='background']").filter((_, el) =>
      ($(el).attr("style") || "").includes("url(")
    ).length > 0
  ) {
    warnings.push(makeWarning({
      severity: "warning",
      client: clientId,
      property: "background-image",
      message: "Yahoo Mail has inconsistent support for CSS background images.",
    }, "background-image", clientId, framework));
  }

  return warnings;
}

function thunderbirdAdditionalChecks(
  $: cheerio.CheerioAPI,
  clientId: string,
): CSSWarning[] {
  if (detectAnimations($)) {
    return [{
      severity: "info",
      client: clientId,
      property: "animation",
      message: "Thunderbird does not support CSS animations or transitions.",
    }];
  }
  return [];
}

function heyAdditionalChecks(
  _$: cheerio.CheerioAPI,
  clientId: string,
  html: string,
): CSSWarning[] {
  const warnings: CSSWarning[] = [];

  if (!html.includes("prefers-color-scheme")) {
    warnings.push({
      severity: "info",
      client: clientId,
      property: "dark-mode",
      message: "HEY Mail supports @media (prefers-color-scheme: dark). Consider adding dark mode styles.",
      suggestion: "Add a @media (prefers-color-scheme: dark) block to optimize for HEY's audience.",
    });
  }

  return warnings;
}

function superhumanAdditionalChecks(
  $: cheerio.CheerioAPI,
  clientId: string,
  html: string,
): CSSWarning[] {
  const warnings: CSSWarning[] = [];

  if (detectAnimations($)) {
    warnings.push({
      severity: "info",
      client: clientId,
      property: "animation",
      message: "Superhuman may honor OS-level 'reduce motion' preferences, disabling animations.",
      suggestion: "Use @media (prefers-reduced-motion: reduce) to provide static fallbacks.",
    });
  }

  warnings.push({
    severity: "info",
    client: clientId,
    property: "<style>",
    message: "Superhuman uses Chromium rendering with excellent CSS support. Flexbox, Grid, CSS variables, and modern properties all work.",
  });

  return warnings;
}

// =============================================================================
// Per-client configurations (declarative data)
// =============================================================================

const EMPTY_SET: Set<string> = new Set();
const OUTLOOK_WEB_STRIPPED = new Set(["position", "transform", "animation", "transition"]);
// No opacity: the worker probes (2026-11-08, sheets 20-22) and the fidelity
// bench's DOM judge (2026-11-09) saw Yahoo web and Android apply it, as
// caniemail says. Yahoo iOS is unmeasured and keeps the old strip
// (YAHOO_IOS_STRIPPED, grandfathered in engine.test.ts).
const YAHOO_STRIPPED = new Set(["position", "box-shadow", "transform", "animation", "transition"]);
// Removed by Yahoo and Gmail web (stored DOM of calendly-help, fidelity bench
// 2026-11-09), and by Outlook Classic and the Outlook and Gmail Android apps
// (probe sheet 29, 2026-12-17):
// "gradient text" that keeps a real `color` falls back to it.
const TEXT_FILL = /^-webkit-text-fill-color$/i;
// Small caps came out as plain letters in Yahoo on the web, Yahoo for Android
// and Outlook Classic (twice), from a class and inline alike; Gmail, the other
// Outlooks, Apple Mail and Proton drew them (run 3MdPFAawAWMn, 2026-12-26).
// Gmail for iOS did not either, but that capture dropped the email's whole
// <style>, so it may be the account's kind: not modelled.
const TEXT_FILL_AND_SMALL_CAPS = /^(?:-webkit-text-fill-color|font-variant-caps)$/i;
const GRADIENT = /(?:linear|radial)-gradient\(/i;
// Yahoo drops an inline `background-image:url('...')`, web and Android alike:
// text a client was meant to hide under that picture showed in 4 captures of
// each (2026-12-30), and AliExpress's 600x64 cell computed `none` in Yahoo web,
// its url in Gmail and Proton (fidelity bench, 2026-11-09). A `background`
// attribute paints. A url without quotes has no capture and is kept.
const YAHOO_QUOTED_BACKGROUND = {
  value: /url\(\s*['"]/i,
  why: "an inline background-image whose url is in quotes. Set the picture with the background attribute of the table or cell.",
};
const YAHOO_IOS_STRIPPED = new Set([...YAHOO_STRIPPED, "opacity"]);
// Real Yahoo web drops box-shadow (0 of 6 kept, fidelity bench 2026-11-09).
// It drops the flex item sizing (`flex`, `flex-basis`) and keeps display:flex
// and width: a 34% label column collapsed to a letter wide (2026-10-27,
// src/rules/observed-overrides.ts).
const YAHOO_WEB_STRIPPED = new Set([
  ...YAHOO_STRIPPED,
  "flex",
  "flex-basis",
  // A width:100% + padding + border-box CTA came out 566px in a 534px column
  // (J9vFS4nm_LGl, 2026-10-30): box-sizing is ignored, as caniemail lists.
  "box-sizing",
]);

// Real Gmail web drops the same flex item sizing (2026-10-28,
// src/rules/observed-overrides.ts). The apps are unobserved.
const GMAIL_WEB_STRIPPED = new Set([...GMAIL_STRIPPED_PROPERTIES, "flex", "flex-basis"]);

const CLIENT_CONFIGS: Record<string, ClientTransformConfig> = {
  "gmail-web": {
    id: "gmail-web",
    dropProperties: TEXT_FILL,
    // 324 of 458 links with no inline colour came out #15c in real Gmail web
    // (emailens fidelity bench, 2026-11-09); its weight: see linkRule().
    linkColor: "#15c",
    // caniemail's set. A 2026-10-14 render said Gmail web kept box-shadow,
    // text-shadow, visibility, animation, gap and grid; caniemail's own tests in
    // real Gmail web (Chrome and Firefox, 2026-10-24) did not, and the <style>
    // came back without its @keyframes.
    strippedProperties: GMAIL_WEB_STRIPPED,
    stripMode: "strip",
    stripStyleAnimations: true,
    // An inline linear-gradient survived in an independent real Gmail inbox
    // (fidelity baseline 2026-10-13). radial-gradient is unobserved and keeps
    // the strip.
    valueStrips: [
      { prop: "display", pattern: /grid/ },
      { prop: "background", pattern: /radial-gradient/ },
    ],
    inlineAndStripStyles: true,
    stripExternalStylesheets: true,
    stripForms: true,
    stripSvg: true,
    additionalChecks: gmailAdditionalChecks,
    // Bare addresses become links: real-device run C93iCoVV5yas, 2026-11-03.
    autolinkEmails: { color: "#1155cc", underline: true },
  },
  "gmail-android": {
    id: "gmail-android",
    // Links with a colour but no text-decoration drew no line in two real
    // captures (runs 3MdPFAawAWMn and Iq8tWeakQBo0, 2026-12); Yahoo's app, on the
    // same phone, underlined them.
    noLinkUnderline: true,
    dropProperties: TEXT_FILL,
    strippedProperties: GMAIL_STRIPPED_PROPERTIES,
    stripMode: "strip",
    valueStrips: [
      { prop: "display", pattern: /grid/ },
      { prop: "background", pattern: /radial-gradient/ },
    ],
    // The app draws a linear-gradient in the `background` shorthand and drops
    // one in an inline `background-image` (probe sheet 29, 2026-12-17; caniemail
    // note 3 says the same). Radial is unmeasured and keeps the old strip.
    dropInlineBackgroundImage: {
      value: /linear-gradient\(/i,
      why: "a gradient in an inline background-image. Write it in the background shorthand.",
    },
    inlineAndStripStyles: true,
    stripExternalStylesheets: true,
    stripForms: true,
    stripSvg: true,
    additionalChecks: gmailAdditionalChecks,
    // Bare addresses become links: real-device run C93iCoVV5yas, 2026-11-03.
    autolinkEmails: { color: "#1155cc", underline: false },
  },
  "gmail-ios": {
    id: "gmail-ios",
    strippedProperties: GMAIL_STRIPPED_PROPERTIES,
    stripMode: "strip",
    valueStrips: [
      { prop: "display", pattern: /grid/ },
      { prop: "background", pattern: /linear-gradient|radial-gradient/ },
    ],
    inlineAndStripStyles: true,
    stripExternalStylesheets: true,
    stripForms: true,
    stripSvg: true,
    additionalChecks: gmailAdditionalChecks,
  },
  "outlook-windows": {
    id: "outlook-windows",
    strippedProperties: OUTLOOK_WEB_STRIPPED,
    stripMode: "strip",
    stripStyleAnimations: true,
    // @media reads the window, not the reading pane: of 27 emails with a
    // max-width query firing at 620, the worker's new Outlook drew none
    // mobile (bench 2026-11-09). 766 is that read window, 957 px at 125%.
    mediaWidth: 766,
    inlineAndStripStyles: false,
    stripExternalStylesheets: true,
    stripForms: false,
    stripSvg: false,
  },
  "outlook-windows-legacy": {
    id: "outlook-windows-legacy",
    dropProperties: TEXT_FILL_AND_SMALL_CAPS,
    // Bare addresses become links: real-device run C93iCoVV5yas, 2026-11-03.
    autolinkEmails: { color: "blue", underline: true },
    strippedProperties: OUTLOOK_WORD_UNSUPPORTED,
    stripMode: "strip",
    valueStrips: [
      // Gradients and image URLs alike: the Word engine paints neither. Only
      // VML does, and vmlToCss runs after this pass, so a hero built the
      // bulletproof way keeps the background this strip would otherwise take.
      { prop: "background", pattern: /linear-gradient|radial-gradient|url\(/ },
      { prop: "background-image", pattern: /linear-gradient|radial-gradient|url\(/ },
    ],
    // The same in <style> blocks: a `.mh-cta{background-image:radial-gradient}`
    // rule drew a magenta box in the sim where real Outlook Classic drew no
    // fill (real-device capture of preview J9vFS4nm_LGl, 2026-11-06).
    // ponytail: background-image only; a `background:` shorthand in <style>
    // still draws (it may carry the fallback colour Word keeps). Split it like
    // backgroundShorthandColor when a capture shows one.
    // A shorthand that opens with a gradient goes whole, with a colour after it,
    // and an earlier background stays. `color:transparent` is no colour to Word:
    // see wordAutoColor in word-layout.ts (both: probe sheet 29, 2026-12-17).
    dropValues:
      /^background-image:.*(?:linear-gradient|radial-gradient|url)\(|^background:(?:linear|radial)-gradient\(|^color:transparent$/i,
    inlineAndStripStyles: false,
    stripExternalStylesheets: false,
    stripForms: false,
    stripSvg: false,
    stripBackgroundAttribute: true,
    stripStyleAnimations: true,
    dropTextDecorationShorthand: true,
    additionalChecks: outlookWindowsAdditionalChecks,
  },
  "outlook-web": {
    id: "outlook-web",
    strippedProperties: OUTLOOK_WEB_STRIPPED,
    stripMode: "strip",
    stripStyleAnimations: true,
    inlineAndStripStyles: false,
    stripExternalStylesheets: false,
    stripForms: false,
    stripSvg: false,
  },
  "outlook-ios": {
    id: "outlook-ios",
    // As on Android: a background-image listing a picture and a gradient drew
    // neither, the colour under them showing (2 captures, 2026-12-30).
    dropValues: GRADIENT,
    strippedProperties: OUTLOOK_WEB_STRIPPED,
    stripMode: "strip",
    inlineAndStripStyles: false,
    stripExternalStylesheets: false,
    stripForms: false,
    stripSvg: false,
  },
  "outlook-android": {
    id: "outlook-android",
    dropProperties: TEXT_FILL,
    // A declaration holding a gradient goes whole, inline and in <style>, with
    // any colour in the same shorthand; an earlier background stays (probe
    // sheets 20, 21 and 29, 2026-12-17; caniemail agrees).
    dropValues: GRADIENT,
    strippedProperties: OUTLOOK_WEB_STRIPPED,
    stripMode: "strip",
    inlineAndStripStyles: false,
    stripExternalStylesheets: false,
    stripForms: false,
    stripSvg: false,
  },
  "outlook-macos": {
    id: "outlook-macos",
    // Bare addresses become links: real-device run C93iCoVV5yas, 2026-11-03.
    autolinkEmails: { color: "#0068da", underline: true },
    dropTextDecorationShorthand: true,
    // The new Outlook for Mac (caniemail 16.80), measured with probe sheet
    // 20-features on a real install, 2026-10-27, and matching caniemail's
    // 16.80 column: it drops these selectors, @supports, gradients, var(),
    // calc()/min()/max()/clamp() (minmax() too), transform and inline SVG,
    // in <style> blocks and inline alike. It keeps :first-child, :last-child,
    // combinators, attribute selectors, rgba(), opacity, flex and grid.
    // Sheet 21 settled the two open cases: a media query with only a type
    // (@media all, @media screen) is dropped and one with a condition is kept,
    // and [data-*] selectors fail because the attribute does not survive,
    // while [class~=], [align=] work. Until engine 0.16.9 the sync read the
    // 2016 app's results instead.
    // Sheet 22 (coverage, 2026-10-27) found the rest, each matching caniemail
    // 16.80: text-shadow, filter, clip-path, animation and @keyframes,
    // :nth-of-type, nesting, logical properties and sizes, conic gradients,
    // repeat(), hsl() and the modern colour functions, <picture> sources and
    // srcset; position only as sticky; gap only as column-gap; and the
    // "type selectors only" pseudo-classes (td:first-child works,
    // a.cta:link does not).
    strippedProperties: new Set(["transition", "transform"]),
    stripMode: "strip",
    stripStyleAnimations: true,
    dropSelectors:
      /:nth-child|:nth-last-child|:nth-of-type|:nth-last-of-type|:not\(|:has\(|\[data-|::?before|::?after|(?:[.#][\w-]+|\])(?:\[[^\]]*\])*:(?:first-child|last-child|first-of-type|last-of-type|only-child|only-of-type|link|visited|checked|hover|focus|active|target)/,
    dropAtRules: /^@supports\b|^@media\s+(?:only\s+)?[a-z]+\s*$|^@media\b.*[<>=]/i,
    dropValues:
      /minmax\(|repeat\(|conic-gradient\(|linear-gradient\(|radial-gradient\(|var\(|calc\(|min\(|max\(|clamp\(|\b(?:hsla?|hwb|lab|lch|oklab|oklch|color)\(|^position:\s*(?:relative|absolute|fixed)/,
    dropProperties:
      /^(?:transform|transition(?:-[a-z-]+)?|animation(?:-[a-z-]+)?|text-shadow|filter|clip-path|gap|row-gap|(?:padding|margin|border|inset)-(?:inline|block)(?:-[a-z-]+)?|(?:min-|max-)?(?:inline|block)-size)$/,
    dropNesting: true,
    dropElements: "picture source",
    dropAttributes: /^srcset$/,
    inlineAndStripStyles: false,
    stripExternalStylesheets: true,
    stripForms: false,
    stripSvg: true,
  },
  "apple-mail-macos": {
    id: "apple-mail-macos",
    // Bare addresses become links: real-device run C93iCoVV5yas, 2026-11-03.
    autolinkEmails: { color: "#0068da", underline: true },
    dropTextDecorationShorthand: true,
    strippedProperties: EMPTY_SET,
    stripMode: "strip",
    inlineAndStripStyles: false,
    stripExternalStylesheets: false,
    stripForms: false,
    stripSvg: false,
    additionalChecks: appleMailAdditionalChecks,
  },
  "apple-mail-ios": {
    id: "apple-mail-ios",
    dropTextDecorationShorthand: true,
    strippedProperties: EMPTY_SET,
    stripMode: "strip",
    inlineAndStripStyles: false,
    stripExternalStylesheets: false,
    stripForms: false,
    stripSvg: false,
    additionalChecks: appleMailAdditionalChecks,
  },
  "yahoo-mail": {
    id: "yahoo-mail",
    dropProperties: TEXT_FILL_AND_SMALL_CAPS,
    strippedProperties: YAHOO_WEB_STRIPPED,
    stripMode: "strip",
    // An inline font-family naming a quoted font is dropped whole; <style>
    // keeps it (2026-10-28, analyze.ts step 7).
    valueStrips: [{ prop: "font-family", pattern: /['"]/ }],
    dropInlineBackgroundImage: YAHOO_QUOTED_BACKGROUND,
    // A radial-gradient button drew as its flat background-color, inline and
    // from <style> alike (real-device capture of preview J9vFS4nm_LGl,
    // 2026-10-30). Linear goes the same way, inline and from <style> (probe
    // sheets 20 and 21, 2026-11-08); caniemail agrees on both.
    dropValues: GRADIENT,
    // Real Yahoo web drew foodpanda's `url(...) center / cover` logos at their
    // 236px and its `0% 0% / 100% 100%` coupon at the picture's own size,
    // cropped to the cell (emailens agreement run, 2026-10-28): the size inside
    // the shorthand is ignored. Written on its own it holds (AliExpress,
    // fidelity bench 2026-11-09).
    dropBackgroundSize: true,
    // A <style> with a comma-separated media query list is dropped whole: a
    // probe on real Yahoo web lost the block for `screen and
    // (max-device-width:600px), screen and (max-width:600px)` and for two
    // max-width conditions, and kept one with max-device-width alone
    // (emailens real-device run IY_C34Eh_aJ5, 2026-10-29). john-lewis's whole
    // stylesheet went that way: full-width layout, square cards, links for
    // buttons, the desktop hero still hidden.
    dropCommaMediaBlocks: true,
    inlineAndStripStyles: false,
    stripExternalStylesheets: false,
    stripForms: false,
    // Six forms sent to our Yahoo seed lost `action` and `formaction`, every
    // kind (absolute, relative, empty), and `type="email"`; Yahoo added
    // target="_blank" (emailens probe fidelity/probes/yahoo-forms.ts, 2026-10-29).
    dropFormActions: true,
    stripSvg: false,
    additionalChecks: yahooAdditionalChecks,
  },
  "yahoo-mail-android": {
    id: "yahoo-mail-android",
    dropProperties: TEXT_FILL_AND_SMALL_CAPS,
    // Both gradients dropped inline (probe sheet 20, 2026-11-08). <style> is
    // taken from Yahoo web.
    dropValues: GRADIENT,
    // As on the web: a button in 'IBM Plex Mono','Courier New',monospace drew
    // in Roboto (4 captures, 2026-12-30).
    valueStrips: [{ prop: "font-family", pattern: /['"]/ }],
    dropInlineBackgroundImage: YAHOO_QUOTED_BACKGROUND,
    strippedProperties: YAHOO_STRIPPED,
    stripMode: "strip",
    inlineAndStripStyles: false,
    stripExternalStylesheets: false,
    stripForms: false,
    stripSvg: false,
    additionalChecks: yahooAdditionalChecks,
  },
  "yahoo-mail-ios": {
    id: "yahoo-mail-ios",
    strippedProperties: YAHOO_IOS_STRIPPED,
    stripMode: "strip",
    inlineAndStripStyles: false,
    stripExternalStylesheets: false,
    stripForms: false,
    stripSvg: false,
    additionalChecks: yahooAdditionalChecks,
  },
  "samsung-mail": {
    id: "samsung-mail",
    strippedProperties: new Set(["box-shadow", "transform", "animation", "transition", "opacity"]),
    stripMode: "info",
    inlineAndStripStyles: false,
    stripExternalStylesheets: false,
    stripForms: false,
    stripSvg: false,
  },
  "thunderbird": {
    id: "thunderbird",
    strippedProperties: EMPTY_SET,
    stripMode: "strip",
    inlineAndStripStyles: false,
    stripExternalStylesheets: false,
    stripForms: false,
    stripSvg: false,
    additionalChecks: thunderbirdAdditionalChecks,
  },
  "hey-mail": {
    id: "hey-mail",
    strippedProperties: new Set(["transform", "animation", "transition"]),
    stripMode: "strip",
    valueStrips: [
      { prop: "position", pattern: /fixed|sticky/ },
    ],
    inlineAndStripStyles: false,
    stripExternalStylesheets: true,
    stripForms: true,
    stripSvg: false,
    additionalChecks: heyAdditionalChecks,
  },
  // ponytail: strip sets below are data-driven from caniemail (the same source
  // as CSS_SUPPORT), not hand-guessed; no manual re-verification debt.
  "protonmail": {
    id: "protonmail",
    // caniemail: strips animation + external stylesheets + forms. It says
    // box-shadow and transform work; real Proton web removes them from a mixed
    // inline style (observed-overrides.ts).
    strippedProperties: new Set(["animation"]),
    stripMode: "strip",
    inlineAndStripStyles: false,
    stripExternalStylesheets: true,
    stripForms: true,
    stripSvg: false,
    // Real Proton web drew 9 of 9 &nbsp;-only <p>/<div><span> spacers at no
    // height (real-device runs _YHEeChhj-3_, Z2Hn_aEsftuG; preview ckKDNoBCeSKz).
    emptyNbspBlocks: true,
  },
  "aol": {
    id: "aol",
    // The same renderer as Yahoo web, and real AOL drew john-lewis as Yahoo
    // did (buttons as plain links, square cards: emailens.dev's earlier Yahoo
    // and AOL captures). The comma-list probe itself ran on Yahoo only.
    dropCommaMediaBlocks: true,
    // caniemail: restrictive; drops animation, box-shadow, opacity, transform,
    // external stylesheets, and SVG. Forms are kept.
    strippedProperties: new Set(["animation", "box-shadow", "opacity", "transform"]),
    stripMode: "strip",
    inlineAndStripStyles: false,
    stripExternalStylesheets: true,
    stripForms: false,
    stripSvg: true,
  },
  "fastmail": {
    id: "fastmail",
    // caniemail: renders modern CSS but strips external stylesheets, forms, SVG.
    strippedProperties: EMPTY_SET,
    stripMode: "strip",
    inlineAndStripStyles: false,
    stripExternalStylesheets: true,
    stripForms: true,
    stripSvg: true,
  },
  "superhuman": {
    id: "superhuman",
    strippedProperties: EMPTY_SET,
    stripMode: "strip",
    inlineAndStripStyles: false,
    stripExternalStylesheets: true,
    stripForms: true,
    stripSvg: false,
    additionalChecks: superhumanAdditionalChecks,
  },
};

/**
 * A real device's verdict on a plain property wins over the strip sets
 * above: observed "unsupported" is stripped, observed "supported" never is.
 * The same records feed CSS_SUPPORT through the sync, so the preview and the
 * analysis cannot tell two stories (transform-agrees-with-data.test.ts).
 */
const PLAIN_PROPERTY = /^[a-z][a-z-]*$/;
export function applyObservations(
  observations: typeof OBSERVED_OVERRIDES,
  configs: Record<string, { strippedProperties: Set<string> }>,
): void {
  for (const [property, byClient] of Object.entries(observations)) {
    if (!PLAIN_PROPERTY.test(property)) continue;
    for (const [clientId, o] of Object.entries(byClient)) {
      const config = configs[clientId];
      if (!config || o.level === "partial") continue;
      const strip = new Set(config.strippedProperties);
      if (o.level === "unsupported") strip.add(property);
      else strip.delete(property);
      config.strippedProperties = strip;
    }
  }
}
applyObservations(OBSERVED_OVERRIDES, CLIENT_CONFIGS);

/**
 * A client loads a web font only as CSS_SUPPORT says it does. Each config used
 * to say it again by hand, and the ones that did not drew the font where the
 * real client fell back (web-fonts-follow-support.test.ts has the devices).
 * Word's fonts are word-layout.ts's, which reads the @font-face rules.
 */
function applyWebFontSupport(configs: Record<string, ClientTransformConfig>): void {
  for (const [clientId, config] of Object.entries(configs)) {
    if (isWordEngineClient(clientId)) continue;
    const ignores = (feature: string) => CSS_SUPPORT[feature][clientId] === "unsupported";
    if (ignores("<link>")) config.stripExternalStylesheets = true;
    const rules = ["@font-face", "@import"].filter(ignores).map((rule) => `^${rule}\\b`);
    if (config.dropAtRules) rules.push(config.dropAtRules.source);
    if (rules.length > 0) config.dropAtRules = new RegExp(rules.join("|"), "i");
  }
}
applyWebFontSupport(CLIENT_CONFIGS);

/** A text-decoration value that is only line keywords (`underline`, `none`...). */
const TEXT_DECORATION_LINE = /^(?:none|underline|overline|line-through|blink)(?:\s+(?:underline|overline|line-through|blink))*\s*(?:!important)?$/i;
const isLineOnly = (value: string) => TEXT_DECORATION_LINE.test(value.trim());

/**
 * Remove animations from every <style> block: @keyframes rules and
 * `animation*` declarations. Returns whether anything was removed.
 */
/** The warnings for what a client's drops remove from the author's CSS. */
function dropWarnings(
  html: string,
  config: ClientTransformConfig,
  clientId: string,
  framework?: Framework,
): CSSWarning[] {
  return applyStyleDrops(cheerio.load(html), config).map((what) =>
    makeWarning({
      severity: "warning",
      client: clientId,
      property: what,
      message: `${clientId} ignores ${what}.`,
    }, what, clientId, framework),
  );
}

/**
 * The email as a client with drops receives it: its drops applied to the
 * author's own CSS, before the downlevel pass. Downlevel resolves var() and
 * rewrites colours for every client, which would hand such a client CSS it
 * never sees: the new Outlook for Mac drops `var()` that downlevel had already
 * replaced. Returns the source unchanged for every other client.
 */
function hasDrops(config: ClientTransformConfig): boolean {
  return Boolean(
    config.dropSelectors || config.dropAtRules || config.dropValues || config.dropProperties ||
      config.dropNesting || config.dropElements || config.dropAttributes || config.mediaWidth,
  );
}

/**
 * Whether an @media prelude matches a screen `width` CSS px wide. Null when
 * it asks anything but the media type and min-/max-width in px: those are
 * not this function's call, and the block is left for the browser.
 */
export function mediaAtWidth(prelude: string, width: number): boolean | null {
  let any = false;
  for (const query of prelude.toLowerCase().split(",")) {
    const words = query.replace(/\([^)]*\)/g, " ").trim().split(/\s+/).filter(Boolean);
    if (words.some((w) => !["only", "screen", "all", "print", "and"].includes(w))) return null;
    let match = !words.includes("print");
    for (const f of query.matchAll(/\(([^)]*)\)/g)) {
      const m = /^\s*(min|max)-width\s*:\s*([\d.]+)px\s*$/.exec(f[1]);
      if (!m) return null;
      const px = Number(m[2]);
      if (m[1] === "min" ? width < px : width > px) match = false;
    }
    any ||= match;
  }
  return any;
}

function prepareDropSource(html: string, config: ClientTransformConfig): string {
  if (!hasDrops(config)) return html;
  const $ = cheerio.load(html);
  return applyStyleDrops($, config).length > 0 ? $.html() : html;
}

/**
 * Apply a client's selector, at-rule and value drops to <style> blocks and
 * inline styles. Returns a label for each kind of thing it dropped, for the
 * warnings.
 */
function applyStyleDrops($: cheerio.CheerioAPI, config: ClientTransformConfig): string[] {
  const { dropSelectors, dropAtRules, dropValues, dropProperties, dropNesting, dropElements, dropAttributes } = config;
  if (!hasDrops(config)) return [];
  const dropped = new Set<string>();
  if (dropElements) {
    const els = $(dropElements);
    if (els.length > 0) {
      els.remove();
      dropped.add(`<${dropElements.split(/\s+/).pop()}>`);
    }
  }
  if (dropAttributes) {
    $("*").each((_, el) => {
      for (const name of Object.keys((el as { attribs?: Record<string, string> }).attribs ?? {})) {
        if (dropAttributes.test(name)) {
          $(el).removeAttr(name);
          dropped.add(`[${name}]`);
        }
      }
    });
  }
  /** Returns whether a declaration was dropped. */
  const dropDeclarations = (ast: csstree.CssNode): boolean => {
    if (!dropValues && !dropProperties) return false;
    let changed = false;
    csstree.walk(ast, {
      visit: "Declaration",
      enter(node, item, list) {
        if (node.type !== "Declaration" || !list || !item) return;
        if (dropProperties?.test(node.property)) {
          list.remove(item);
          dropped.add(node.property);
          changed = true;
          return;
        }
        const m = dropValues
          ? `${node.property}:${csstree.generate(node.value)}`.match(dropValues)
          : null;
        if (m) {
          list.remove(item);
          dropped.add(m[0].replace(/\($/, "()"));
          changed = true;
        }
      },
    });
    return changed;
  };
  $("style").each((_, el) => {
    let ast: csstree.CssNode;
    try {
      ast = csstree.parse($(el).text(), { parseCustomProperty: true });
    } catch {
      return;
    }
    csstree.walk(ast, {
      enter(node: csstree.CssNode, item: csstree.ListItem<csstree.CssNode>, list: csstree.List<csstree.CssNode>) {
        if (!list || !item) return;
        const head =
          node.type === "Atrule"
            ? `@${node.name}${node.prelude ? ` ${csstree.generate(node.prelude)}` : ""}`
            : "";
        const atWidth =
          config.mediaWidth && node.type === "Atrule" && node.name === "media" && node.prelude
            ? mediaAtWidth(csstree.generate(node.prelude), config.mediaWidth)
            : null;
        if (dropAtRules && node.type === "Atrule" && dropAtRules.test(head)) {
          list.remove(item);
          dropped.add(`@${node.name}`);
        } else if (atWidth === false) {
          list.remove(item);
          dropped.add("@media (width)");
        } else if (atWidth === true && node.type === "Atrule" && node.block) {
          list.insertList(node.block.children, item);
          list.remove(item);
        } else if (dropSelectors && node.type === "Rule") {
          const m = csstree.generate(node.prelude).match(dropSelectors);
          if (m) {
            list.remove(item);
            dropped.add(m[0]);
          }
        }
      },
    });
    if (dropNesting) {
      csstree.walk(ast, {
        visit: "Rule",
        enter(node: csstree.CssNode) {
          if (node.type !== "Rule") return;
          node.block.children.forEach((child, item, list) => {
            if (child.type === "Rule" || child.type === "Raw") {
              list.remove(item);
              dropped.add("CSS nesting");
            }
          });
        },
      });
    }
    dropDeclarations(ast);
    $(el).text(csstree.generate(ast));
  });
  if (dropValues || dropProperties) {
    $("[style]").each((_, el) => {
      const style = $(el).attr("style") || "";
      let ast: csstree.CssNode;
      try {
        ast = csstree.parse(style, { context: "declarationList", parseCustomProperty: true });
      } catch {
        return;
      }
      // An untouched style keeps its own text: re-serialising it rewrote
      // `url(x) no-repeat` as `url(x)no-repeat` on every element.
      if (dropDeclarations(ast)) $(el).attr("style", csstree.generate(ast));
    });
  }
  return [...dropped];
}

/** Returns whether an inline background-image was dropped. */
function dropInlineBackgroundImages($: cheerio.CheerioAPI, pattern: RegExp): boolean {
  let dropped = false;
  $("[style*='background-image' i]").each((_, el) => {
    const props = parseInlineStyle($(el).attr("style") || "");
    if (!pattern.test(props.get("background-image") ?? "")) return;
    props.delete("background-image");
    $(el).attr("style", serializeStyle(props));
    dropped = true;
  });
  return dropped;
}

function stripStyleBlockAnimations($: cheerio.CheerioAPI): boolean {
  let removed = false;
  $("style").each((_, el) => {
    const css = $(el).text();
    if (!/animation|keyframes/i.test(css)) return;
    let ast: csstree.CssNode;
    try {
      ast = csstree.parse(css, { parseCustomProperty: true });
    } catch {
      return;
    }
    csstree.walk(ast, {
      visit: "Atrule",
      enter(node, item, list) {
        if (node.type === "Atrule" && /^(?:-webkit-)?keyframes$/i.test(node.name) && list && item) {
          list.remove(item);
          removed = true;
        }
      },
    });
    csstree.walk(ast, {
      visit: "Declaration",
      enter(node, item, list) {
        if (node.type === "Declaration" && /^(?:-webkit-)?animation(?:-|$)/i.test(node.property) && list && item) {
          list.remove(item);
          removed = true;
        }
      },
    });
    $(el).text(csstree.generate(ast));
  });
  return removed;
}

/**
 * Drop a text-decoration that names more than a line, inline and in <style>
 * blocks. Returns whether anything was dropped.
 */
function dropTextDecorationShorthands($: cheerio.CheerioAPI): boolean {
  let dropped = false;
  $("[style]").each((_, el) => {
    const props = parseInlineStyle($(el).attr("style") || "");
    const value = props.get("text-decoration");
    if (value === undefined || isLineOnly(value)) return;
    props.delete("text-decoration");
    $(el).attr("style", serializeStyle(props));
    dropped = true;
  });
  $("style").each((_, el) => {
    const css = $(el).text();
    if (!/text-decoration/i.test(css)) return;
    let ast: csstree.CssNode;
    try {
      ast = csstree.parse(css, { parseCustomProperty: true });
    } catch {
      return;
    }
    csstree.walk(ast, {
      visit: "Declaration",
      enter(node, item, list) {
        if (node.type !== "Declaration" || node.property.toLowerCase() !== "text-decoration" || !list || !item) return;
        const value = csstree.generate(node.value) + (node.important ? " !important" : "");
        if (isLineOnly(value)) return;
        list.remove(item);
        dropped = true;
      },
    });
    $(el).text(csstree.generate(ast));
  });
  return dropped;
}

// =============================================================================
// Shared transform engine
// =============================================================================

const EMAIL_ADDRESS = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const NO_AUTOLINK = new Set(["a", "script", "style", "title", "textarea", "head"]);

function autolinkEmails($: cheerio.CheerioAPI, link: { color: string; underline: boolean }): void {
  const style = `color:${link.color};text-decoration:${link.underline ? "underline" : "none"}`;
  const walk = (node: AnyNode): void => {
    if (node.type === "text") {
      const text = (node as Text).data;
      if (!EMAIL_ADDRESS.test(text)) return;
      EMAIL_ADDRESS.lastIndex = 0;
      const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      let out = "";
      let at = 0;
      for (const m of text.matchAll(EMAIL_ADDRESS)) {
        out += `${escape(text.slice(at, m.index))}<a href="mailto:${m[0]}" style="${style}">${m[0]}</a>`;
        at = m.index + m[0].length;
      }
      $(node).replaceWith(out + escape(text.slice(at)));
      return;
    }
    if (node.type === "tag" && NO_AUTOLINK.has((node as Element).name)) return;
    if ("children" in node) for (const child of [...(node as Element).children]) walk(child);
  };
  for (const body of $("body").toArray()) walk(body);
}

function applyTransform(
  html: string,
  config: ClientTransformConfig,
  framework?: Framework,
): TransformResult {
  return applyTransformDom(cheerio.load(html), html, config, framework);
}

/** Apply a client's mutations to an already-parsed, client-owned DOM. */
function applyTransformDom(
  $: cheerio.CheerioAPI,
  html: string,
  config: ClientTransformConfig,
  framework?: Framework,
): TransformResult {
  const warnings: CSSWarning[] = [];
  const clientId = config.id;

  // 1a. Pre-strip additional checks (e.g., Gmail @font-face detection)
  if (config.additionalChecks && config.inlineAndStripStyles) {
    warnings.push(...config.additionalChecks($, clientId, html, framework));
  }

  // The structure a client builds around the email (Gmail's `<u></u><div
  // class=body>`), before inlining: the cascade below must see what the
  // email's targeting rules will match in the client.
  applyTargetingSimulation($, clientId);

  // 1a'. Inline background images the client drops, before a <style> rule's
  // own is inlined among them.
  const inlineBackground = config.dropInlineBackgroundImage;
  if (inlineBackground && dropInlineBackgroundImages($, inlineBackground.value)) {
    warnings.push(makeWarning({
      severity: "warning",
      client: clientId,
      property: "background-image",
      message: `${clientId} drops ${inlineBackground.why}`,
    }, "background-image", clientId, framework));
  }

  // 1b. Inline + strip <style> if needed
  if (config.inlineAndStripStyles) {
    const preserved = inlineStyles(
      $,
      CSS_SUPPORT["@font-face"]?.[clientId] !== "unsupported",
      [
        ...(config.linkColor ? [linkRule(config.linkColor)] : []),
        ...(config.noLinkUnderline ? [NO_UNDERLINE_RULE] : []),
      ],
    );
    $("style").remove();
    if (preserved.trim()) {
      const head = $("head");
      if (head.length > 0) {
        head.append(`<style>${preserved}</style>`);
      } else {
        // If no <head>, prepend to body
        $("body").prepend(`<style>${preserved}</style>`);
      }
    }
  }

  // 2. Strip external stylesheets
  if (config.stripExternalStylesheets) {
    if ($("link[rel='stylesheet']").length > 0) {
      warnings.push(makeWarning({
        severity: "error",
        client: clientId,
        property: "<link>",
        message: `${clientId} does not load external stylesheets.`,
      }, "<link>", clientId, framework));
      $("link[rel='stylesheet']").remove();
    }
  }

  // 3. Strip forms
  if (config.stripForms && $("form").length > 0) {
    warnings.push(makeWarning({
      severity: "error",
      client: clientId,
      property: "<form>",
      message: `${clientId} removes form elements.`,
    }, "<form>", clientId, framework));
    $("form").each((_, el) => {
      $(el).replaceWith($(el).html() || "");
    });
  }

  // 3a. &nbsp;-only spacers drawn empty. ponytail: leaf elements only; a
  // nested wrapper collapses with its emptied child.
  if (config.emptyNbspBlocks) {
    $("p, div, span").each((_, el) => {
      const $el = $(el);
      if ($el.children().length === 0 && /^[\s ]* [\s ]*$/.test($el.text())) $el.empty();
    });
  }

  // 3a'. Bare email addresses become links. ponytail: addresses only; bare
  // URLs and phone numbers wait for a capture that shows what each client does.
  if (config.autolinkEmails) autolinkEmails($, config.autolinkEmails);

  // 3b. Forms kept, with nowhere to submit to.
  if (config.dropFormActions && $("form").length > 0) {
    warnings.push(makeWarning({
      severity: "error",
      client: clientId,
      property: "<form>",
      message: `${clientId} removes the form's action and any formaction, so it cannot submit to your server. Link to a landing page instead.`,
    }, "<form>", clientId, framework));
    $("form").removeAttr("action").attr("target", "_blank");
    $("[formaction]").removeAttr("formaction");
    $('input[type="email" i]').removeAttr("type");
  }

  // 4. Strip SVG
  if (config.stripSvg && $("svg").length > 0) {
    warnings.push(makeWarning({
      severity: "error",
      client: clientId,
      property: "<svg>",
      message: `${clientId} does not support inline SVG elements.`,
    }, "<svg>", clientId, framework));
    $("svg").each((_, el) => {
      $(el).replaceWith('<img alt="[SVG not supported]" />');
    });
  }

  // 4b. Remove the legacy `background` attribute.
  //
  // Observed rather than assumed: Simon's Outlook 2019 capture of exactly this
  // markup (27 Aug) shows the hero band with no image at all. The warning for
  // this has always fired; only the render disagreed, which is the specific
  // complaint that opened the thread. The style-level half is handled by
  // valueStrips above.
  if (config.stripBackgroundAttribute) {
    $("[background]").each((_, el) => {
      $(el).removeAttr("background");
    });
  }

  // 4b'. A <style> block whose @media list has a comma goes whole.
  if (config.dropCommaMediaBlocks) {
    $("style").each((_, el) => {
      const css = ($(el).html() ?? "").replace(/\/\*[\s\S]*?\*\//g, "");
      const lists = [...css.matchAll(/@media\b([^{]*)\{/gi)].some((m) => m[1].includes(","));
      if (!lists) return;
      $(el).remove();
      warnings.push(makeWarning({
        severity: "warning",
        client: clientId,
        property: "@media",
        message: `${clientId} drops this whole <style> block: one of its @media queries is a comma-separated list. Split it into one @media rule per condition.`,
      }, "@media", clientId, framework));
    });
  }

  // 4c. Selectors, at-rules and values the client drops, in <style> blocks
  // and inline.
  for (const what of applyStyleDrops($, config)) {
    warnings.push(makeWarning({
      severity: "warning",
      client: clientId,
      property: what,
      message: `${clientId} ignores ${what}.`,
    }, what, clientId, framework));
  }

  // 4d. background-size, alone and inside the background shorthand.
  if (config.dropBackgroundSize) {
    // url(...) first, so a path like /600/400.jpg is never read as a size.
    const SIZE = /url\([^)]*\)|\s*\/\s*(?:cover|contain|auto|[\d.]+(?:px|%|em|rem|vw|vh)?)(?:\s+(?:auto|[\d.]+(?:px|%|em|rem|vw|vh)?))?/gi;
    // Only the shorthand's size: background-size on its own holds (AliExpress,
    // 29 photos fitted in real Yahoo web, fidelity bench 2026-11-09).
    const unsize = (css: string) =>
      css.replace(/(background\s*:[^;}]*)/gi, (decl) =>
        decl.replace(SIZE, (m) => (m.startsWith("url(") ? m : "")),
      );
    let dropped = false;
    $("[style]").each((_, el) => {
      const style = $(el).attr("style") || "";
      const next = unsize(style);
      if (next !== style) {
        dropped = true;
        $(el).attr("style", next);
      }
    });
    $("style").each((_, el) => {
      const css = $(el).html() ?? "";
      const next = unsize(css);
      if (next !== css) {
        dropped = true;
        $(el).html(next);
      }
    });
    if (dropped) {
      warnings.push(makeWarning({
        severity: "warning",
        client: clientId,
        property: "background-size",
        message: `${clientId} ignores background-size: the image is drawn at its own size.`,
      }, "background-size", clientId, framework));
    }
  }

  // 5. Strip/warn about unsupported CSS properties (shared loop)
  if (config.strippedProperties.size > 0 || (config.valueStrips && config.valueStrips.length > 0)) {
    $("[style]").each((_, el) => {
      const style = $(el).attr("style") || "";
      const props = parseInlineStyle(style);
      const removed: string[] = [];

      props.forEach((value, prop) => {
        // Word honours max-width on a table and nowhere else (probe
        // outlook-max-width, 2026-10-31; caniemail says the same).
        if (prop === "max-width" && clientId === "outlook-windows-legacy" && $(el).is("table")) return;

        // Check stripped properties
        if (config.strippedProperties.has(prop)) {
          if (config.stripMode === "strip") {
            removed.push(prop);
            props.delete(prop);
          } else {
            warnings.push(makeWarning({
              severity: "info",
              client: clientId,
              property: prop,
              message: `${clientId} has limited support for "${prop}".`,
            }, prop, clientId, framework));
          }
          return;
        }

        // Check value-level strips
        for (const vs of config.valueStrips ?? []) {
          if (prop === vs.prop && vs.pattern.test(value)) {
            removed.push(prop);
            // A `background` shorthand can name a solid colour behind the layer
            // being removed, and that colour is precisely the author's fallback
            // for a client that cannot paint the image. Word paints it. Dropping
            // the whole declaration would render white where Outlook renders the
            // fallback, which is a new wrong picture rather than a missing one.
            const fallback =
              prop === "background" ? backgroundShorthandColor(value) : null;
            if (fallback) props.set(prop, fallback);
            else props.delete(prop);
            return;
          }
        }
      });

      if (removed.length > 0) {
        $(el).attr("style", serializeStyle(props));
        for (const prop of removed) {
          warnings.push(makeWarning({
            severity: "warning",
            client: clientId,
            property: prop,
            message: `${clientId} strips "${prop}" from styles.`,
          }, prop, clientId, framework));
        }
      }
    });
  }

  // 5b. Animations that live in <style> blocks, for clients that keep the
  // block but never run them.
  if (config.stripStyleAnimations && stripStyleBlockAnimations($)) {
    warnings.push(makeWarning({
      severity: "warning",
      client: clientId,
      property: "animation",
      message: `${clientId} does not run CSS animations.`,
    }, "animation", clientId, framework));
  }

  // 5c. A text-decoration with a style or colour in it is ignored whole.
  if (config.dropTextDecorationShorthand && dropTextDecorationShorthands($)) {
    warnings.push(makeWarning({
      severity: "warning",
      client: clientId,
      property: "text-decoration",
      message: `${clientId} ignores a text-decoration that sets a style or colour; no line is drawn.`,
    }, "text-decoration", clientId, framework));
  }

  // 6. Gmail-specific post-strip checks (MSO comments, partial style info)
  if (config.inlineAndStripStyles) {
    warnings.push(...gmailPostChecks($, clientId, html, framework));
  }

  // 7. Run additional checks (non-Gmail, or non-pre-strip)
  if (config.additionalChecks && !config.inlineAndStripStyles) {
    warnings.push(...config.additionalChecks($, clientId, html, framework));
  }

  // Word honours several properties on some elements only. After the strip
  // pass, so it sees what that pass left.
  if (isWordEngineClient(clientId)) {
    hideWordHiddenText($);
    applyWordBoxModel($);
  }

  return { clientId, html: $.html(), warnings };
}

// =============================================================================
// Public API
// =============================================================================

export function transformForClient(
  html: string,
  clientId: string,
  framework?: Framework,
): TransformResult {
  if (!html || !html.trim()) {
    return { clientId, html: html || "", warnings: [] };
  }
  if (html.length > MAX_HTML_SIZE) {
    throw new Error(`HTML input exceeds ${MAX_HTML_SIZE / 1024}KB limit.`);
  }

  const config = CLIENT_CONFIGS[clientId];
  if (!config) {
    return {
      clientId,
      html,
      warnings: [
        {
          severity: "info",
          client: clientId,
          property: "unknown",
          message: `No transformation rules available for client "${clientId}".`,
        },
      ],
    };
  }

  // The Word engine is the only client that reads conditional comments, so it
  // is the only one whose preview is built from the Outlook branch rather than
  // the fallback. Doing this for any other client would render markup they
  // never see.
  const wordEngine = isWordEngineClient(clientId) && /<!--\[if/i.test(html);
  const branch = wordEngine ? resolveMsoBranch(html) : html;
  // Before the downlevel pass, which would turn these into colours Word reads.
  const source = isWordEngineClient(clientId) ? prepareWordSource(branch) : branch;
  const dropSource = prepareDropSource(source, config);

  // Downlevel once per transformForClient call
  const downleveled = downlevelCSS(dropSource);
  const result = applyTransform(downleveled, config, framework);
  // What the drops removed before downlevel is reported like the rest.
  if (dropSource !== source) result.warnings.unshift(...dropWarnings(source, config, clientId, framework));

  // Translate AFTER the strip pass, never before. The CSS a shape becomes
  // (border-radius, inline-flex) describes what Outlook genuinely draws via
  // VML, but those are the same properties the Word strip set removes from
  // author CSS. Translating first would hand the stripper its own output and
  // leave every rounded button square.
  if (wordEngine) result.html = vmlToCss(result.html);
  // Deliberately NOT gated on `wordEngine`, which only means "this email has an
  // Outlook branch to resolve". An email can hide its preheader with
  // mso-hide:all and carry no conditional comment at all.
  if (isWordEngineClient(clientId)) result.html = standardsMode(applyMsoHide(result.html));
  return result;
}

/**
 * Word has no quirks mode, and the Word layout pass is measured against a
 * browser in standards mode: in quirks mode a line made only of inline
 * elements loses the block's line-height. A Beefree newsletter with no
 * doctype (preview guYL7gkFIgOm, run 2zHY5TVR71vV, 2026-11-06) drew 27px
 * lines in real Outlook Classic and 21px in the quirks-mode sim.
 */
function standardsMode(html: string): string {
  return /^\s*(?:<!--[\s\S]*?-->\s*)*<!doctype/i.test(html) ? html : `<!DOCTYPE html>${html}`;
}

export function transformForAllClients(html: string, framework?: Framework): TransformResult[] {
  if (!html || !html.trim()) {
    return Object.keys(CLIENT_CONFIGS).map((clientId) => ({
      clientId, html: html || "", warnings: [],
    }));
  }
  if (html.length > MAX_HTML_SIZE) {
    throw new Error(`HTML input exceeds ${MAX_HTML_SIZE / 1024}KB limit.`);
  }

  // Downlevel once, reuse for all clients
  const downleveled = downlevelCSS(html);

  // The Word engine needs a different source, not a different transform: it is
  // the only client that reads conditional comments, so its preview is built
  // from the Outlook branch while everyone else keeps the fallback. Computed
  // once, and only when the email actually has an Outlook branch to resolve.
  const hasOutlookBranch = /<!--\[if/i.test(html);
  // It also loses the colour formats Word cannot parse before the downlevel
  // pass rewrites them, which gives it its own source even with no branch.
  const wordRaw = prepareWordSource(hasOutlookBranch ? resolveMsoBranch(html) : html);
  const ownWordSource = wordRaw !== html;
  const outlookSource = ownWordSource ? downlevelCSS(wordRaw) : downleveled;
  // Parse each source once; clients clone the tree instead of reparsing it.
  const baseDom = cheerio.load(downleveled);
  const outlookDom = ownWordSource ? cheerio.load(outlookSource) : baseDom;

  const clientIds = Object.keys(CLIENT_CONFIGS);
  const lastClientForSource = new Map<cheerio.CheerioAPI, string>();
  for (const clientId of clientIds) {
    const sourceDom = isWordEngineClient(clientId) && ownWordSource ? outlookDom : baseDom;
    lastClientForSource.set(sourceDom, clientId);
  }

  return clientIds.map((clientId) => {
    const config = CLIENT_CONFIGS[clientId];
    const wordEngine = isWordEngineClient(clientId) && hasOutlookBranch;
    const ownSource = isWordEngineClient(clientId) && ownWordSource;
    // The drops start from the client's own source: the Word engine's branch
    // and colours, like transformForClient.
    const raw = ownSource ? wordRaw : html;
    const dropSource = prepareDropSource(raw, config);
    let result: TransformResult;
    if (dropSource !== raw) {
      // Its own source, like the Word engine's: see prepareDropSource.
      const own = downlevelCSS(dropSource);
      result = applyTransformDom(cheerio.load(own), own, config, framework);
      result.warnings.unshift(...dropWarnings(raw, config, clientId, framework));
    } else {
      const source = ownSource ? outlookSource : downleveled;
      const parsedDom = ownSource ? outlookDom : baseDom;
      // Each transform mutates an isolated DOM. The last client using a source
      // can safely take ownership of its pristine tree instead of cloning it.
      const clientDom = lastClientForSource.get(parsedDom) === clientId
        ? parsedDom
        : cheerio.load(parsedDom.root().clone().toArray()[0]);
      result = applyTransformDom(clientDom, source, config, framework);
    }
    // See transformForClient: translation must follow the strip pass, and
    // mso-hide is not gated on there being an Outlook branch.
    if (wordEngine) result.html = vmlToCss(result.html);
    if (isWordEngineClient(clientId)) result.html = standardsMode(applyMsoHide(result.html));
    return result;
  });
}
