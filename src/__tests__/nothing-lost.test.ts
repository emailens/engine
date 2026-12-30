import { yahooFontSame } from "../nothing-lost";
import * as cheerio from "cheerio";
import { describe, expect, test } from "bun:test";
import { analyzeEmail } from "../index";

/**
 * Declarations a client drops without the reader losing anything. All six
 * shapes come from one Klaviyo sale email (2026-12-22) that rendered whole
 * everywhere and still scored 61. MJML, HubSpot and Klaviyo write most of them.
 */
const WORD = "outlook-windows-legacy";
const page = (body: string, head = "", bodyAttrs = "") =>
  `<!DOCTYPE html><html><head>${head}</head><body${bodyAttrs}>${body}</body></html>`;
const severity = (html: string, property: string, client: string) =>
  analyzeEmail(html).find((w) => w.property === property && w.client === client)?.severity;

describe("a body background repeated on a full-width div", () => {
  // Real Gmail, Yahoo and Proton drew the wrapper div across the whole message
  // column (796, 742 and 894px) for three senders built this way (fidelity
  // bench 2026-11-09: deepgram, centercode, g2).
  const BODY = ` style="background-color:#F6F6F6"`;
  const lost = (body: string, head = "") => severity(page(body, head, BODY), "body-background", "gmail-web");
  const content = `<table width="600"><tr><td>Hi</td></tr></table>`;

  test("is not lost, beside a hidden preheader and an open pixel", () => {
    expect(
      lost(
        `<div style="display:none">Preheader</div>` +
          `<div style="background-color:#f6f6f6"><div style="padding-top:10px">${content}</div></div>` +
          `<img src="https://example.com/o.gif" width="1" height="1">`,
      ),
    ).toBeUndefined();
  });

  test("still counts when the div does not cover the message", () => {
    const bg = "background-color:#f6f6f6";
    expect(lost(`<div style="${bg};max-width:600px">${content}</div>`)).toBe("warning");
    expect(lost(`<div class="c" style="${bg}">${content}</div>`, `<style>.c{max-width:600px}</style>`)).toBe("warning");
    expect(lost(`<div style="width:600px"><div style="${bg}">${content}</div></div>`)).toBe("warning");
    expect(lost(`<div style="${bg}">Header</div><p>Rest of the email</p>`)).toBe("warning");
    expect(lost(`<div style="${bg};display:none">Preheader</div>${content}`)).toBe("warning");
    expect(lost(`<div style="${bg};margin:0 40px">${content}</div>`)).toBe("warning");
    expect(lost(`<div style="background-color:#ffffff">${content}</div>`)).toBe("warning");
    expect(lost(`<table width="600"><tr><td><div style="${bg}">${content}</div></td></tr></table>`)).toBe("warning");
    expect(lost(`<div style="${bg}">Header</div><img src="https://example.com/hero.png" width="">`)).toBe("warning");
  });
});

describe("background placement with no image to place", () => {
  const TRIO = "background-position:left top;background-repeat:repeat;background-size:auto";
  const props = ["background-position", "background-repeat", "background-size"];

  test("is not a finding: real Outlook Classic drew g2's wrapper whole", () => {
    const html = page(`<div style="${TRIO};background-color:#F6F6F6">Hi</div>`);
    for (const p of props) expect(severity(html, p, WORD), p).toBeUndefined();
  });

  test("still counts once an image is there, inline, as an attribute or from a sheet", () => {
    const inline = page(`<div style="${TRIO};background-image:url(a.png)">Hi</div>`);
    const attr = page(`<table><tr><td background="a.png" style="${TRIO}">Hi</td></tr></table>`);
    const sheet = page(`<div class="h" style="${TRIO}">Hi</div>`, `<style>.h{background:url(a.png)}</style>`);
    for (const html of [inline, attr, sheet])
      for (const p of props) expect(severity(html, p, WORD), p).toBe("warning");
  });
});

describe("rules inside @media", () => {
  const css = `.a .b{max-height:0;overflow:hidden;padding:10px;max-width:100%}`;
  const body = `<div class="x a"><div class="b">Hi</div></div>`;
  const props = ["max-height", "overflow", "padding", "max-width", "outlook-first-class-descendants"];

  test("are not Outlook Classic's: it never reads the block", () => {
    const html = page(body, `<style>@media only screen and (max-width:480px){${css}}</style>`);
    for (const p of props) expect(severity(html, p, WORD), p).toBeUndefined();
    expect(severity(html, "@media", WORD)).toBe("info");
  });

  test("count outside it, and still count for the clients that read it", () => {
    const html = page(body, `<style>${css}</style>`);
    for (const p of props) expect(severity(html, p, WORD), p).toBe("warning");
    const blend = page(`<p class="m">Hi</p>`, `<style>@media (max-width:480px){.m{mix-blend-mode:screen}}</style>`);
    expect(severity(blend, "mix-blend-mode", "yahoo-mail")).toBe("warning");
    expect(severity(blend, "mix-blend-mode", WORD)).toBeUndefined();
  });
});

describe("border-spacing that spaces nothing", () => {
  const table = (attrs: string) => page(`<table ${attrs}><tr><td>Hi</td></tr></table>`);
  test("collapsed borders, or a zero the cellspacing attribute repeats", () => {
    for (const attrs of [
      `cellspacing="0" style="border-collapse:collapse;border-spacing:0px"`,
      `cellspacing="0" style="border-spacing:0"`,
      `style="border-collapse:collapse;border-spacing:8px"`,
    ]) {
      expect(severity(table(attrs), "border-spacing", WORD), attrs).toBeUndefined();
      expect(severity(table(attrs), "border-spacing", "outlook-macos"), attrs).toBeUndefined();
    }
  });
  test("a real gap, or a zero only the CSS carries, still counts", () => {
    expect(severity(table(`style="border-spacing:0"`), "border-spacing", WORD)).toBe("warning");
    expect(severity(table(`cellspacing="0" style="border-spacing:8px"`), "border-spacing", WORD)).toBe("warning");
  });
});

describe("Yahoo's height becomes min-height", () => {
  const img = (style: string) => page(`<img src="https://example.com/a.gif" style="${style}">`);
  test("which leaves an open pixel at 1x1, as real Yahoo drew 20 of them", () => {
    expect(severity(img("height:1px !important;width:1px !important"), "height", "yahoo-mail")).toBeUndefined();
  });
  test("but not a picture, nor a 1px box that can grow", () => {
    expect(severity(img("height:40px"), "height", "yahoo-mail")).toBe("warning");
    expect(severity(page(`<div style="height:1px">Hi</div>`), "height", "yahoo-mail")).toBe("warning");
  });
});

describe("word-break with no words", () => {
  test("a cell holding only a picture has nothing to break", () => {
    const cell = (inner: string) => page(`<table><tr><td style="word-break:break-word">${inner}</td></tr></table>`);
    for (const client of ["yahoo-mail", WORD]) {
      expect(severity(cell(`<img src="https://example.com/a.png" alt="Sale">`), "word-break", client)).toBeUndefined();
      expect(severity(cell("https://example.com/a/link/too/long/for/its/line"), "word-break", client)).toBe("warning");
    }
  });
});

test("Yahoo web drops a quoted stack above too, so the one above that decides", () => {
  const same = (outer: string) => {
    const $ = cheerio.load(
      `<div style="font-family:${outer}"><div style="font-family:'Lora',Georgia"><p style="font-family:'Open Sans',Arial">Hi</p></div></div>`,
    );
    return yahooFontSame($, $("p")[0], "yahoo-mail");
  };
  expect(same("Arial")).toBe(true);
  expect(same("Georgia")).toBe(false);
});

// Shapes from a launch email whose design real Gmail, Outlook and Apple Mail
// all kept while Yahoo's score sat 12 points down (2026-12-24).
describe("declarations a second look clears", () => {
  test("a white body: the clients' own canvas is white", () => {
    for (const white of ["#fff", "#FFFFFF", "white", "rgb(255, 255, 255)"]) {
      const html = page("<p>Hi</p>", "", ` style="background-color: ${white}"`);
      expect(severity(html, "body-background", "gmail-web"), white).toBeUndefined();
    }
    expect(severity(page("<p>Hi</p>", "", ` style="background-color:#fffffe"`), "body-background", "gmail-web")).toBe("warning");
    const image = page("<p>Hi</p>", "", ` style="background:#fff url(https://example.com/a.png)"`);
    expect(severity(image, "body-background", "gmail-web")).toBe("warning");
  });

  test("overflow-wrap:anywhere acts on long words only, like break-word", () => {
    const link = (text: string) => page(`<a href="https://example.com" style="overflow-wrap:anywhere">${text}</a>`);
    expect(severity(link("homepage"), "overflow-wrap", "yahoo-mail")).toBeUndefined();
    expect(severity(link("https://example.com/a/link/too/long/for/its/line"), "overflow-wrap", "yahoo-mail")).toBe("warning");
  });

  test("a font size from the sheet is measured, not feared", () => {
    const link = (css: string, text = "homepage") =>
      severity(page(`<a href="https://example.com" style="overflow-wrap:anywhere">${text}</a>`, `<style>a{${css}}</style>`), "overflow-wrap", "yahoo-mail");
    expect(link("font-size: 16px !important")).toBeUndefined();
    expect(link("font-size: inherit!important")).toBeUndefined();
    expect(link("font-size: 60px")).toBe("warning");
    expect(link("font-size: 4em")).toBe("warning");
    expect(link("font: 700 60px Arial")).toBe("warning");
  });

  test("a height or width of auto, written with a space, sizes nothing", () => {
    const box = (size: string) => page(`<div style="box-sizing:border-box;padding:20px;width:${size}">Hi</div>`);
    expect(severity(box(" auto"), "box-sizing", "yahoo-mail")).toBeUndefined();
    expect(severity(box(" 300px"), "box-sizing", "yahoo-mail")).toBe("warning");
    const clip = (height: string) => page(`<div style="overflow:hidden;height:${height}">Hi</div>`);
    expect(severity(clip(" 20px"), "overflow", WORD)).toBe(severity(clip("20px"), "overflow", WORD));
    expect(severity(clip(" auto"), "overflow", WORD)).toBe(severity(clip("auto"), "overflow", WORD));
  });

  test("box-sizing beside a padding of 0 !important", () => {
    const box = (padding: string) =>
      page(`<div class="c" style="box-sizing:border-box;max-width:600px">Hi</div>`, `<style>.c{padding:${padding}}</style>`);
    expect(severity(box("0 !important"), "box-sizing", "yahoo-mail")).toBeUndefined();
    expect(severity(box("0!important"), "box-sizing", "yahoo-mail")).toBeUndefined();
    expect(severity(box(" 0"), "box-sizing", "yahoo-mail")).toBeUndefined();
    expect(severity(box(" 20px"), "box-sizing", "yahoo-mail")).toBe("warning");
    expect(severity(box("20px !important"), "box-sizing", "yahoo-mail")).toBe("warning");
    expect(severity(box("0 20px"), "box-sizing", "yahoo-mail")).toBe("warning");
  });

  test("text-decoration-line repeated by text-decoration", () => {
    const link = (style: string) => severity(page(`<a href="https://example.com" style="${style}">Hi</a>`), "text-decoration-line", WORD);
    expect(link("text-decoration-line:none;text-decoration:none")).toBeUndefined();
    expect(link("text-decoration-line:underline;text-decoration:underline solid")).toBeUndefined();
    expect(link("text-decoration:none;text-decoration-line:none")).toBeUndefined();
    expect(link("text-decoration-line:none")).toBe("warning");
    expect(link("text-decoration:underline;text-decoration-line:none")).toBe("warning");
  });
});
