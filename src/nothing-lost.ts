import type { CheerioAPI } from "cheerio";
import type { AnyNode } from "domhandler";
import { getStyleValue } from "./style-utils";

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

const CHECKS: Record<string, Check> = {
  // Klaviyo and BEE write position, repeat and size on a wrapper that has only
  // a colour. Real Outlook Classic drew that colour edge to edge (g2, fidelity
  // bench 2026-11-09).
  "background-position": noImage,
  "background-repeat": noImage,
  "background-size": noImage,
  "background-origin": noImage,
  // MJML writes word-break on every cell, a picture's included.
  "word-break": noText,
  // CSS ignores border-spacing on collapsed borders, and cellspacing="0" is
  // the attribute form of a zero.
  "border-spacing": ($, el, style, value) =>
    bare(getStyleValue(style, "border-collapse")) === "collapse" ||
    (value.split(/\s+/).every((v) => ZERO.test(v)) && $(el).attr("cellspacing")?.trim() === "0"),
  // Yahoo turns height into min-height; an open pixel is 1x1 either way (20 of
  // 20 on real Yahoo web, fidelity bench 2026-11-09).
  height: (_$, el, _style, value) => el.type === "tag" && el.name === "img" && /^[01](?:px)?$/.test(value),
};

export function losesNothing($: CheerioAPI, el: AnyNode, style: string, prop: string): boolean {
  return CHECKS[prop]?.($, el, style, bare(getStyleValue(style, prop))) ?? false;
}
