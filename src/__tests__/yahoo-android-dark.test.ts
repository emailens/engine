import { describe, expect, test } from "bun:test";
import { parseColor, simulateDarkMode } from "../index";

// Real Yahoo Mail and Gmail Android apps, dark theme, 2026-11-13: read off
// screenshot pixels of probe sheet 27-dark-grid (emailens.dev
// apps/app/fidelity/probes/dark-grid.ts), colours held out of any fit. The two
// apps drew all 1900 backgrounds and 654 texts the same: both run the WebView's
// darkening. [sent, real]
const TEXT: Array<[string, string]> = [
  ["#04c961", "#00700d"],
  ["#a6ebcd", "#a6ebcd"],
  ["#d10bc8", "#f342e7"],
  ["#829fe2", "#829fe2"],
  ["#b36d84", "#b67087"],
  ["#e04131", "#f0503c"],
  ["#3e713a", "#7bb074"],
  ["#0a1e25", "#ecffff"],
  ["#35a9ff", "#0070c0"],
  ["#910a02", "#ff9a74"],
];
const BACKGROUND: Array<[string, string]> = [
  ["#ffffff", "#121212"],
  ["#b9f1fd", "#00343e"],
  ["#c6ddad", "#2c4019"],
  ["#e3dcf1", "#363141"],
  ["#ecbcc1", "#ecbcc1"],
  ["#cbdb67", "#cbdb67"],
  ["#f4da34", "#443600"],
  ["#fdca94", "#563303"],
];

const styleOf = (html: string, tag: string) =>
  new RegExp(`<${tag}[^>]* style="([^"]*)"`).exec(html)?.[1] ?? "";
const value = (style: string, prop: string) =>
  style.split(";").map((d) => d.split(":").map((s) => s.trim())).find(([p]) => p === prop)?.[1] ?? "";
const gap = (a: string, b: string) => {
  const x = parseColor(a)!, y = parseColor(b)!;
  return Math.max(Math.abs(x.r - y.r), Math.abs(x.g - y.g), Math.abs(x.b - y.b));
};

for (const client of ["yahoo-mail-android", "gmail-android"]) {
  describe(`${client} dark mode matches the real app`, () => {
    for (const [prop, rows] of [["color", TEXT], ["background-color", BACKGROUND]] as const)
      for (const [sent, real] of rows)
        test(`${prop} ${sent}`, () => {
          const { html } = simulateDarkMode(`<body><p style="${prop}:${sent}">x</p></body>`, client);
          expect(gap(value(styleOf(html, "p"), prop), real)).toBeLessThanOrEqual(3);
        });

    test("an email that sets no colours gets the app's own canvas and white text", () => {
      const body = styleOf(simulateDarkMode("<body><p>x</p></body>", client).html, "body");
      expect(value(body, "background-color")).toBe(client === "gmail-android" ? "#121318" : "#121212");
      expect(value(body, "color")).toBe("#ffffff");
    });

    test("the body's own colours go through the rule, not over it", () => {
      const body = styleOf(
        simulateDarkMode('<body style="background-color:#1d4ed8;color:#910a02"><p>x</p></body>', client).html,
        "body",
      );
      expect(value(body, "background-color")).toBe("#1d4ed8");
      expect(gap(value(body, "color"), "#ff9a74")).toBeLessThanOrEqual(3);
    });
  });
}
