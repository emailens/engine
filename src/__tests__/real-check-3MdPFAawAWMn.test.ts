/**
 * Real-device run 3MdPFAawAWMn, 2026-12-26: one long MJML newsletter captured
 * in 32 apps. Its light and dark captures have the same layout, so each colour
 * below is the real app's own answer, read pixel for pixel (92% or more of the
 * colour's flat area gave that one value). Runs yDEfjbI9njYu, Iq8tWeakQBo0,
 * 2a7GJcTFhW1b and -3-4kMy0Sa_M add the greys and beiges.
 */
import { describe, expect, test } from "bun:test";
import { parseColor, simulateDarkMode, transformForClient } from "../index";

type Row = [role: "bg" | "fg", sent: string, real: string];

function dark(client: string, [role, sent]: Row): string {
  const style = role === "bg" ? `background-color:${sent};color:#000000` : `background-color:#ffffff;color:${sent}`;
  const out = simulateDarkMode(`<html><body><table><tr><td style="${style}">x</td></tr></table></body></html>`, client).html;
  const prop = role === "bg" ? "background-color" : "color";
  return out.match(/<td style="([^"]*)"/)![1].split(";").map((d) => d.split(":").map((s) => s.trim())).find((d) => d[0] === prop)![1];
}
const off = (a: string, b: string) => {
  const x = parseColor(a)!, y = parseColor(b)!;
  return Math.max(Math.abs(x.r - y.r), Math.abs(x.g - y.g), Math.abs(x.b - y.b));
};
const agrees = (clients: string[], rows: Row[], within: number) => {
  for (const client of clients)
    test.each(rows)(`${client} %s %s -> %s`, (...row) => {
      expect(off(dark(client, row), row[2])).toBeLessThanOrEqual(within);
    });
};

describe("Outlook on iPhone and iPad darkens like Outlook for Android", () => {
  agrees(["outlook-ios"], [
    ["bg", "#ffffe8", "#4d4e3c"],
    ["bg", "#f3f0e8", "#4f4b46"],
    ["bg", "#f7ff62", "#425400"],
    ["bg", "#010322", "#464b67"],
    ["bg", "#020e9a", "#4732c1"],
    ["bg", "#ffffff", "#141414"],
    ["fg", "#353755", "#c2c0e5"],
    ["fg", "#1a1a1a", "#e8e8e6"],
  ], 3);
});

describe("Outlook.com darkens by the same rule on its own lighter pane", () => {
  agrees(["outlook-web", "outlook-windows"], [
    ["bg", "#ffffe8", "#585846"],
    ["bg", "#f7ff62", "#4c5e00"],
    ["bg", "#020e9a", "#543acc"],
    ["bg", "#ffffff", "#292929"],
    // An older capture, not used to find the rule.
    ["bg", "#eeeae4", "#595651"],
    ["fg", "#041a1b", "#def4f6"],
  ], 3);
});

describe("Gmail on iPhone and iPad flips light and dark alike", () => {
  agrees(["gmail-ios"], [
    ["bg", "#ffffff", "#1f2125"],
    ["bg", "#ffffe8", "#222312"],
    ["bg", "#f3f0e8", "#2c2a24"],
    ["fg", "#000000", "#ffffff"],
    ["fg", "#1a1a1a", "#e8e8e6"],
    ["fg", "#3a3a3a", "#cbcdcf"],
    ["fg", "#666666", "#a5a7a9"],
    ["bg", "#c4c4c4", "#525456"],
    ["bg", "#eaeaea", "#323436"],
    ["bg", "#f2f2f2", "#2b2d2f"],
    // The navy band turned near white; the old model left it navy.
    ["bg", "#010322", "#f6f8fe"],
  ], 5);
  // Saturated colours keep their hue but are only close.
  agrees(["gmail-ios"], [
    ["bg", "#e0dbcd", "#3c3630"],
    ["bg", "#f7ff62", "#132904"],
    ["bg", "#020e9a", "#e1bcf8"],
    ["fg", "#353755", "#e0e0fb"],
    ["fg", "#041a1b", "#eefcfb"],
  ], 24);
});

describe("Apple Mail leaves an email with its own page colour alone", () => {
  const email = (body: string, head = "") =>
    `<html><head>${head}</head><body${body}><table><tr><td style="background-color:#010322;color:#ffffe8">x</td></tr></table><p style="color:#353755">y</p></body></html>`;
  for (const client of ["apple-mail-macos", "apple-mail-ios"]) {
    test.each([
      ["inline", email(' style="word-spacing:normal;background-color:#ffffe8;"')],
      ["bgcolor", email(' bgcolor="#ffffe8"')],
      ["shorthand", email(' style="background:#ffffe8"')],
      ["a body rule", email("", "<style>body{margin:0;background-color:#ffffe8}</style>")],
    ])(`${client}: ${"%s"}, no colour changes`, (_, html) => {
      const out = simulateDarkMode(html, client);
      expect(out.html).toContain("background-color:#010322;color:#ffffe8");
      expect(out.html).toContain('<p style="color:#353755">');
      expect(out.html).toContain("#ffffe8");
      // Text with no colour of its own stays black on the light page.
      expect(out.html).not.toMatch(/<body[^>]*[; "]color: ?#ffffff/);
      expect(out.warnings.some((w) => w.message.includes("force-darkens"))).toBe(false);
    });
    test.each([
      ["no page colour (probe sheets 24 and 27)", email("")],
      ["a white one, which it does not paint (run 2jt79j_5OUmh)", email(' style="margin:0;background-color:#ffffff"')],
      ["a transparent one", email(' style="background:transparent"')],
    ])(`${client}: %s is still force-darkened`, (_, html) => {
      expect(simulateDarkMode(html, client).html).not.toContain("background-color:#010322");
    });
  }
});

describe("small caps", () => {
  const html = '<html><head><style>.caps{font-variant-caps:small-caps}</style></head><body><p class="caps">Hello</p><h2 style="margin:0;font-variant-caps:small-caps">Meta Poll</h2></body></html>';
  test.each(["yahoo-mail", "yahoo-mail-android", "outlook-windows-legacy"])("%s draws them as plain letters", (client) => {
    expect(transformForClient(html, client).html).not.toContain("small-caps");
  });
  test.each(["gmail-web", "gmail-android", "outlook-web", "outlook-windows", "outlook-ios", "outlook-android", "outlook-macos", "apple-mail-ios", "apple-mail-macos", "protonmail"])("%s draws them", (client) => {
    expect(transformForClient(html, client).html.match(/small-caps/g)?.length).toBeGreaterThanOrEqual(2);
  });
});

describe("link underlines in Gmail for Android", () => {
  const underline = (html: string, client = "gmail-android") => /text-decoration:\s*([a-z]+)/.exec(/<a\b[^>]*>/.exec(transformForClient(html, client).html)![0])?.[1];
  test("a link the email does not style has none (also run Iq8tWeakQBo0)", () => {
    expect(underline('<html><body><a href="https://x.co" style="color:#01095e">x</a></body></html>')).toBe("none");
  });
  test("one the email underlines keeps it", () => {
    expect(underline('<html><body><a href="https://x.co" style="text-decoration:underline">x</a></body></html>')).toBe("underline");
    expect(underline('<html><head><style>a{text-decoration:underline}</style></head><body><a href="https://x.co">x</a></body></html>')).toBe("underline");
  });
  test("Yahoo for Android and Gmail web draw it", () => {
    for (const c of ["yahoo-mail-android", "gmail-web"]) expect(underline('<html><body><a href="https://x.co">x</a></body></html>', c)).toBeUndefined();
  });
});
