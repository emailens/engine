import { describe, expect, test } from "bun:test";
import { transformForClient } from "../index";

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
