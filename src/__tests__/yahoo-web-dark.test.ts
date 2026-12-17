import { describe, expect, test } from "bun:test";
import { parseColor, simulateDarkMode } from "../index";

// Real Yahoo Mail on the web, dark theme, 2026-11-13: read off screenshot
// pixels of probe sheet 27-dark-grid (emailens.dev
// apps/app/fidelity/probes/dark-grid.ts). [sent, real]
const TEXT: Array<[string, string]> = [
  ["#000000", "#fdfdfd"],
  ["#4b4b4b", "#cccccc"], // lightness under 0.3 -> 0.8
  ["#5a5a5a", "#b3b3b3"], // over it -> 0.7
  ["#04307b", "#9cbffc"],
  ["#0705fb", "#6868fd"],
  ["#2d80bb", "#84bae1"],
  ["#c12f1b", "#ec8779"],
  ["#9999ff", "#6666ff"], // luminance under 0.5: darker, not lighter
  ["#a8dea9", "#a8dea9"], // over it: kept
];
const BACKGROUND: Array<[string, string]> = [
  ["#ffffff", "#131313"],
  ["#dcdcdc", "#141414"],
  ["#fafafa", "#454545"],
  ["#b9f1fd", "#022931"],
  ["#ffffcc", "#616100"],
  ["#ffccff", "#380038"],
  ["#00ff00", "#000000"], // a bright colour runs out of lightness
  ["#d7d7d7", "#d7d7d7"], // luminance under 0.7: kept
  ["#1d4ed8", "#1d4ed8"],
];

const styleOf = (html: string, tag: string) =>
  new RegExp(`<${tag}[^>]* style="([^"]*)"`).exec(html)?.[1] ?? "";
const value = (style: string, prop: string) =>
  style.split(";").map((d) => d.split(":").map((s) => s.trim())).find(([p]) => p === prop)?.[1] ?? "";

describe("yahoo-mail dark mode matches the real client, to the pixel", () => {
  for (const [prop, rows] of [["color", TEXT], ["background-color", BACKGROUND]] as const)
    for (const [sent, real] of rows)
      test(`${prop} ${sent}`, () => {
        const { html } = simulateDarkMode(`<body><p style="${prop}:${sent}">x</p></body>`, "yahoo-mail");
        expect(parseColor(value(styleOf(html, "p"), prop))).toEqual(parseColor(real));
      });

  test("an email with no background shows Yahoo's own pane", () => {
    const body = styleOf(simulateDarkMode("<body><p>x</p></body>", "yahoo-mail").html, "body");
    expect(value(body, "background-color")).toBe("#323232");
  });
});
