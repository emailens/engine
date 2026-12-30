import type { CheerioAPI } from "cheerio";
import type { Element } from "domhandler";
import { parseInlineStyle } from "./style-utils";

/**
 * Yahoo drops an inline `background-image:url('...')`, web and Android alike:
 * text a client was meant to hide under that picture showed in 4 captures of
 * each (2026-12-30), and AliExpress's 600x64 cell computed `none` in Yahoo web,
 * its url in Gmail and Proton (fidelity bench, 2026-11-09). A `background`
 * attribute and the shorthand paint. A url without quotes has no capture and is
 * kept; so is Yahoo on iPhone.
 */
export const QUOTED_URL = /url\(\s*['"]/i;
export const QUOTED_URL_CLIENTS = ["yahoo-mail", "yahoo-mail-android"] as const;

/** Only these paint a `background` attribute. */
const PAINTS_ATTRIBUTE = /^(?:body|table|thead|tbody|tfoot|tr|td|th)$/;

/** The picture an inline background-image names in quotes, if any. */
const quotedUrl = (style: Map<string, string>) =>
  style.get("background-image")?.match(/url\(\s*(['"])\s*(.+?)\s*\1/i)?.[2];

const drawnAnyway = ($: CheerioAPI, el: Element, style: Map<string, string>) =>
  (PAINTS_ATTRIBUTE.test(el.name) && Boolean($(el).attr("background")?.trim())) ||
  /url\(/i.test(style.get("background") ?? "");

/** The elements whose picture is gone in Yahoo, with nothing else drawing one. */
export function quotedPicturesLost($: CheerioAPI): Array<{ el: Element; url: string }> {
  return $<Element, string>("[style*='background-image' i]")
    .toArray()
    .flatMap((el) => {
      const style = parseInlineStyle($(el).attr("style") ?? "");
      const url = quotedUrl(style);
      return url && !drawnAnyway($, el, style) ? [{ el, url }] : [];
    });
}
