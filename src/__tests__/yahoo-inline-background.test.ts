import { describe, expect, test } from "bun:test";
import { analyzeEmail, createSession, transformForClient } from "../index";

// Real Yahoo Mail, web and Android, 2026-12-30: a span over a picture hid its
// text with an inline background-image, and the text showed, in 4 captures of
// each. Yahoo web's own DOM gives `background-image: none` for the same
// declaration in a public email (fidelity bench, 2026-11-09).
const cover = (value: string) =>
  `<span style="display:block;color:#111;background-image:${value}">Text under a picture</span>`;
const QUOTED = cover("url('https://x.test/a.png')");

describe.each(["yahoo-mail", "yahoo-mail-android"])("%s", (client) => {
  const run = (html: string) => transformForClient(html, client);

  test("drops an inline background-image with a quoted url, and says so", () => {
    const { html, warnings } = run(QUOTED);
    expect(html).not.toContain("a.png");
    expect(html).toMatch(/color:\s*#111/);
    expect(
      warnings.some((w) => w.property === "background-image" && /background attribute/.test(w.message)),
    ).toBe(true);
  });

  test("paints a background attribute, whose cell also names it inline", () => {
    const { html } = run(
      `<table><tr><td background="https://x.test/b.png" style="background-image:url('https://x.test/b.png')">x</td></tr></table>`,
    );
    expect(html).toContain('background="https://x.test/b.png"');
    expect(html).not.toContain("url(");
  });

  test("keeps the background shorthand", () => {
    expect(run(`<p style="background: url('https://x.test/c.png') no-repeat">x</p>`).html).toContain("c.png");
  });

  // The same captures: a button in a quoted monospace stack drew in Yahoo's font.
  test("drops an inline font stack that quotes a name", () => {
    expect(run(`<a style="font-family:'Courier New',monospace">x</a>`).html).not.toContain("font-family");
    expect(run(`<a style="font-family:Arial,sans-serif">x</a>`).html).toContain("Arial");
  });
});

test("Gmail keeps the picture", () => {
  expect(transformForClient(QUOTED, "gmail-web").html).toContain("a.png");
});

// Real Outlook on iPhone, 2026-12-30, 2 captures: a picture and a gradient in
// one background-image, neither drawn, as on Outlook for Android.
test("Outlook iOS drops a declaration that holds a gradient", () => {
  const { html } = transformForClient(
    cover("url('https://x.test/a.png'),linear-gradient(#fff,#000)").replace("color:#111", "background-color:#dcc"),
    "outlook-ios",
  );
  expect(html).not.toContain("gradient");
  expect(html).toContain("#dcc");
});

describe("the analysis says which pictures Yahoo loses", () => {
  const cell = (attrs: string) => `<table><tr><td ${attrs}>Text</td></tr></table>`;
  const lost = (html: string) =>
    analyzeEmail(html).filter((w) => w.property === "background-image" && w.severity === "warning" && /in quotes/.test(w.message));
  const PICTURE = "background-image:url('https://x.test/a.png')";

  test("on the web and Android, where it was measured, with the fix", () => {
    const warnings = lost(cell(`style="${PICTURE}"`));
    expect(warnings.map((w) => w.client).sort()).toEqual(["yahoo-mail", "yahoo-mail-android"]);
    for (const w of warnings) expect(w.suggestion).toContain('background="https://x.test/a.png"');
  });

  test("points at every one of them", () => {
    const two = cell(`style="${PICTURE}"`) + cell(`style="${PICTURE}"`);
    const found = createSession(two, { positions: true }).analyze().filter((w) => /in quotes/.test(w.message));
    expect(found.map((w) => w.locs?.length)).toEqual([2, 2]);
  });

  test("not when the picture still draws, or there is none", () => {
    for (const attrs of [
      `background="https://x.test/a.png" style="${PICTURE}"`,
      `style="background:url('https://x.test/a.png') no-repeat;${PICTURE}"`,
      `style="background:url('https://x.test/a.png') no-repeat"`,
      `style="background-image:url(https://x.test/a.png)"`,
      `style="background-image:url('')"`,
      `style="background-image:none"`,
    ]) {
      expect(lost(cell(attrs)), attrs).toEqual([]);
    }
  });

  test("a background attribute on a div draws nothing, so the picture is still lost", () => {
    expect(lost(`<div background="https://x.test/a.png" style="${PICTURE}">Text</div>`)).toHaveLength(2);
  });

  test("following the suggestion clears it and the preview draws the picture", () => {
    const [{ suggestion }] = lost(cell(`style="${PICTURE}"`));
    const attribute = suggestion?.match(/background="[^"]+"/)?.[0];
    const fixed = cell(`${attribute} style="${PICTURE}"`);
    expect(lost(fixed)).toEqual([]);
    expect(transformForClient(fixed, "yahoo-mail").html).toContain("a.png");
  });
});
