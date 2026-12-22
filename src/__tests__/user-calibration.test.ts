import { describe, expect, test } from "bun:test";
import { analyzeEmail } from "../index";

/**
 * Findings that 381 user emails were charged for and real clients contradict
 * (calibration 2026-12-22). The judge is the DOM real Gmail, Yahoo and Proton
 * web kept of 100+ emails (fidelity bench 2026-11-09).
 */
const page = (body: string, head = "") => `<!DOCTYPE html><html><head>${head}</head><body>${body}</body></html>`;
const sev = (html: string, property: string, client: string) =>
  analyzeEmail(html).find((w) => w.property === property && w.client === client)?.severity;

describe("Proton web", () => {
  test("keeps text-decoration: 552 of 552 inline declarations in 75 emails", () => {
    expect(sev(page(`<a href="https://a.co" style="text-decoration:none">Go</a>`), "text-decoration", "protonmail")).toBeUndefined();
  });
  test("drops shadows and visibility from a mixed inline style, and says so", () => {
    const html = page(`<p style="color:#111;box-shadow:0 2px 3px #000;text-shadow:0 1px 0 #fff;visibility:hidden">Hi</p>`);
    for (const p of ["box-shadow", "text-shadow", "visibility"]) expect(sev(html, p, "protonmail"), p).toBe("info");
  });
});

describe("Yahoo web", () => {
  test("drops box-shadow: 0 of 6 kept", () => {
    expect(sev(page(`<p style="box-shadow:0 2px 3px #000">Hi</p>`), "box-shadow", "yahoo-mail")).toBe("warning");
  });

  const h = (body: string) => sev(page(body), "height", "yahoo-mail");
  test("height is not lost when an attribute repeats it or the box is empty", () => {
    expect(h(`<img src="https://a.co/a.png" height="40" style="height:40px">`)).toBeUndefined();
    expect(h(`<table><tr><td height="20" style="height:20px">Hi</td></tr></table>`)).toBeUndefined();
    expect(h(`<div style="height:20px">&nbsp;</div>`)).toBeUndefined();
  });
  test("height is lost on a bare cell, a bare image and a box with text", () => {
    // loopearplugs drew 21px for 24px, make.com's 40px logo drew 71px.
    expect(h(`<table><tr><td style="height:20px">Hi</td></tr></table>`)).toBe("warning");
    expect(h(`<table><tr><td style="height:20px"></td></tr></table>`)).toBe("warning");
    expect(h(`<img src="https://a.co/a.png" style="height:40px">`)).toBe("warning");
    expect(h(`<img src="https://a.co/a.png" height="80" style="height:40px">`)).toBe("warning");
    expect(h(`<div style="height:20px"><img src="https://a.co/a.png"></div>`)).toBe("warning");
  });

  const font = (stack: string, wrap = (s: string) => s) =>
    sev(page(wrap(`<p style="font-family:${stack}">Hi</p>`)), "font-family", "yahoo-mail");
  test("a dropped quoted stack that ends in Yahoo's own font looks the same", () => {
    for (const s of ["'Open Sans', Arial, sans-serif", "'Helvetica Neue', Helvetica, Arial", "'Saans', sans-serif"])
      expect(font(s), s).toBeUndefined();
  });
  test("a stack that ends elsewhere, or inherits another font, is still lost", () => {
    for (const s of ["'Courier New', monospace", "'Merriweather', serif", "'Inter', 'Segoe UI', Arial", "'Trebuchet MS', Arial", "'Unknown'"])
      expect(font(s), s).toBe("warning");
    expect(font("'Open Sans', Arial", (s) => `<div style="font-family:Georgia,serif">${s}</div>`)).toBe("warning");
    expect(font("'Open Sans', Arial", (s) => `<div style="font-family:Arial">${s}</div>`)).toBeUndefined();
  });
});

describe("box-sizing", () => {
  const box = (style: string, attrs = "", head = "") => sev(page(`<div ${attrs} style="box-sizing:border-box;${style}">Hi</div>`, head), "box-sizing", "yahoo-mail");
  test("changes nothing without both a size and an edge", () => {
    expect(box("")).toBeUndefined();
    expect(box("padding:10px")).toBeUndefined();
    expect(box("width:100%")).toBeUndefined();
    expect(box("width:100%;padding:0")).toBeUndefined();
  });
  test("counts when a size meets padding or a border, or a sheet may add one", () => {
    expect(box("width:100%;padding:10px")).toBe("warning");
    expect(box("max-width:600px;border:1px solid #000")).toBe("warning");
    expect(box("padding:10px", `width="100%"`)).toBe("warning");
    expect(box("padding:10px", `class="b"`, "<style>.b{width:100%}</style>")).toBe("warning");
    expect(box("padding:10px", "", "<style>div{width:100%}</style>")).toBe("warning");
  });
});

describe("word breaking", () => {
  const td = (text: string, decl: string) => page(`<table><tr><td style="${decl}">${text}</td></tr></table>`);
  test("break-word has nothing to break in ordinary words", () => {
    expect(sev(td("Your order has shipped", "word-break:break-word"), "word-break", "yahoo-mail")).toBeUndefined();
    expect(sev(td("Your order has shipped", "overflow-wrap:break-word"), "overflow-wrap", "gmail-web")).toBeUndefined();
  });
  test("a long URL, big type, break-all and scripts without spaces still count", () => {
    const wb = (html: string) => sev(html, "word-break", "yahoo-mail");
    expect(wb(td("https://example.com/reset/8f3a9c2b7d", "word-break:break-word"))).toBe("warning");
    expect(wb(td("Congratulations", "font-size:48px;word-break:break-word"))).toBe("warning");
    expect(wb(td("Your order", "word-break:break-all"))).toBe("warning");
    expect(wb(td("Your order", "word-break:keep-all"))).toBe("warning");
  });
});

test("Outlook for Mac forces fixed tables, so asking for fixed loses nothing", () => {
  const t = (v: string) => sev(page(`<table style="table-layout:${v}"><tr><td>Hi</td></tr></table>`), "table-layout", "outlook-macos");
  expect(t("fixed")).toBeUndefined();
  expect(t("auto")).toBe("warning");
});

test("a mouse cursor is not part of how the email looks", () => {
  expect(sev(page(`<a href="https://a.co" style="cursor:pointer">Go</a>`), "cursor", "gmail-web")).toBe("info");
});

test("Outlook Classic: min-width:100% on a box already 100% wide", () => {
  const t = (attrs: string) => sev(page(`<table ${attrs}><tr><td>Hi</td></tr></table>`), "min-width", "outlook-windows-legacy");
  expect(t(`width="100%" style="min-width:100%"`)).not.toBe("warning");
  expect(t(`style="width:100%;min-width:100%"`)).not.toBe("warning");
  expect(t(`style="min-width:100%"`)).toBe("warning");
});

describe("<link> stylesheets", () => {
  const link = (...hrefs: string[]) => sev(page("<p>Hi</p>", hrefs.map((h) => `<link rel="stylesheet" href="${h}">`).join("")), "<link>", "gmail-web");
  test("a web font alone costs what @import costs, not a lost layout", () => {
    expect(link("https://fonts.googleapis.com/css2?family=Inter")).toBe("warning");
    expect(link("//use.typekit.net/abc.css")).toBe("warning");
  });
  test("any other stylesheet is still an error", () => {
    expect(link("https://example.com/site.css")).toBe("error");
    expect(link("https://fonts.googleapis.com/css2?family=Inter", "https://example.com/site.css")).toBe("error");
  });
});
