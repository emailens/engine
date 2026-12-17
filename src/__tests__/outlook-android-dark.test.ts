import { describe, expect, test } from "bun:test";
import { parseColor, simulateDarkMode } from "../index";

// Real Outlook for Android, phone in dark mode, 2026-12-17: read off
// screenshot pixels of probe sheet 27-dark-grid (emailens.dev
// apps/app/fidelity/probes/dark-grid.ts). [sent, real]
const TEXT: Array<[string, string]> = [
  ["#000000", "#ffffff"],
  ["#333333", "#cacaca"],
  ["#000099", "#edb5ff"],
  ["#006600", "#67b854"],
  ["#0066cc", "#5b92fe"],
  ["#2d80bb", "#4390cc"], // near enough to readable: one step lighter, no flip
  ["#cc00ff", "#df2dff"],
  ["#009900", "#009900"], // 4.5:1 on the dark pane: kept
  ["#999999", "#999999"],
  ["#00ffff", "#00ffff"],
];
const BACKGROUND: Array<[string, string]> = [
  ["#ffffff", "#141414"],
  ["#c8c8c8", "#373737"],
  ["#999999", "#5b5b5b"],
  ["#666666", "#6a6a6a"],
  ["#333333", "#333333"], // a dark grey is kept
  ["#000000", "#000000"],
  ["#000099", "#4c2cc4"], // any other colour goes to one lightness, dark or light
  ["#330000", "#753c3e"],
  ["#eddede", "#564a4a"],
  ["#669999", "#205455"],
  ["#00cc99", "#005931"],
  ["#ff00ff", "#92009a"], // clipped: the lightness is corrected once
  ["#ff0000", "#a60000"],
];

const styleOf = (html: string, tag: string) =>
  new RegExp(`<${tag}[^>]* style="([^"]*)"`).exec(html)?.[1] ?? "";
const value = (style: string, prop: string) =>
  style.split(";").map((d) => d.split(":").map((s) => s.trim())).find(([p]) => p === prop)?.[1] ?? "";

describe("outlook-android dark mode matches the real app, within 3/255", () => {
  for (const [prop, rows] of [["color", TEXT], ["background-color", BACKGROUND]] as const)
    for (const [sent, real] of rows)
      test(`${prop} ${sent}`, () => {
        const { html } = simulateDarkMode(`<body><p style="${prop}:${sent}">x</p></body>`, "outlook-android");
        const got = parseColor(value(styleOf(html, "p"), prop));
        const want = parseColor(real);
        for (const ch of ["r", "g", "b"] as const)
          expect(Math.abs((got?.[ch] ?? -99) - (want?.[ch] ?? 0))).toBeLessThanOrEqual(3);
      });

  test("an email with no background shows the app's own pane", () => {
    const body = styleOf(simulateDarkMode("<body><p>x</p></body>", "outlook-android").html, "body");
    expect(value(body, "background-color")).toBe("#141414");
  });
});
