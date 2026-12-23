import { describe, expect, test } from "bun:test";
import { applyClientMutations } from "../design/shell";
import { analyzeEmail, generateCompatibilityScore, transformForClient } from "../index";

/**
 * Local Outlook Classic (Microsoft 365), 2026-12-23: a unitless line-height
 * below 1 on a block draws none of its text. Each case is one row of the two
 * probe sheets; `true` means Outlook drew the word SHOWN.
 */
const WORD = "outlook-windows-legacy";
const T = "font-family:Arial,sans-serif;font-size:24px;";
const RULES = "<style>.tight{line-height:0.9}.tall{line-height:1.5}.force{line-height:0.9 !important}</style>";
const page = (cell: string) =>
  `<html><head>${RULES}</head><body><table width="600"><tr>${cell}</tr></table></body></html>`;
const td = (css: string, inner = "SHOWN", attrs = "") => `<td${attrs} style="${T}${css}">${inner}</td>`;
const vml = (css: string, label: string) =>
  `<td style="${css}"><!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="https://a.co" style="width:200px;height:34px;v-text-anchor:middle" arcsize="16%" fillcolor="#ffffff"><w:anchorlock/><center style="${label}font-family:Arial,sans-serif;font-size:15px;">SHOWN</center></v:roundrect><![endif]--></td>`;

const CASES: [name: string, cell: string, drawn: boolean][] = [
  ["0.5 on a cell", td("line-height:0.5"), false],
  ["0.99 on a cell", td("line-height:0.99"), false],
  ["1 on a cell", td("line-height:1"), true],
  ["1.5 on a cell", td("line-height:1.5"), true],
  ["a px value under the font size", td("line-height:20px"), true],
  ["a percentage", td("line-height:90%"), true],
  ["em", td("line-height:0.9em"), true],
  ["0px on a cell with text", td("line-height:0px"), true],
  ["a class rule", td("", "SHOWN", ' class="tight"'), false],
  ["the font shorthand", `<td style="font:24px/0.9 Arial,sans-serif;">SHOWN</td>`, false],
  ["!important", td("line-height:0.9 !important"), false],
  ["mso-line-height-rule:exactly", td("line-height:0.9;mso-line-height-rule:exactly"), false],
  ["mso-line-height-alt in px over it", td("line-height:0.9;mso-line-height-alt:26px"), true],
  ["a paragraph", td("", `<p style="margin:0;line-height:0.9">SHOWN</p>`), false],
  ["a heading", td("", `<h1 style="margin:0;line-height:0.9">SHOWN</h1>`), false],
  ["a div", td("", `<div style="line-height:.9">SHOWN</div>`), false],
  ["a list item", td("", `<ul><li style="line-height:0.9">SHOWN</li></ul>`), false],
  ["a span, which Word does not read it from", td("", `before <span style="line-height:0.9">SHOWN</span>`), true],
  ["a link", td("", `<a href="https://a.co" style="line-height:0.9">SHOWN</a>`), true],
  ["a block-displayed span", td("", `<span style="display:block;line-height:0.9">SHOWN</span>`), true],
  ["a paragraph that inherits it", td("line-height:0.9", `<p style="margin:0">SHOWN</p>`), false],
  ["a span with its own 1.5 inside it", td("line-height:0.9", `<span style="line-height:1.5">SHOWN</span>`), false],
  ["a paragraph with its own 1.5 inside it", td("line-height:0.9", `<p style="line-height:1.5">SHOWN</p>`), true],
  ["a paragraph with its own px inside it", td("line-height:0.9", `<p style="line-height:30px">SHOWN</p>`), true],
  ["a paragraph with its own normal inside it", td("line-height:0.9", `<p style="line-height:normal">SHOWN</p>`), true],
  ["a paragraph with a class 1.5 inside it", td("line-height:0.9", `<p class="tall">SHOWN</p>`), true],
  ["a paragraph with 1.5 inside 0", td("line-height:0", `<p style="line-height:1.5">SHOWN</p>`), true],
  ["a nested table inside it", td("line-height:0.9", `<table><tr><td style="${T}">SHOWN</td></tr></table>`), true],
  ["a VML button inside 0", vml("line-height:0", ""), true],
  ["a VML button inside 0.9", vml("line-height:0.9", ""), true],
  ["a VML button's own label", vml("", "line-height:0.9;"), false],
  ["a <center> that inherits it", td("line-height:0.9", "<center>SHOWN</center>"), false],
  ["a picture on the same line", td("line-height:0.9", `SHOWN <img src="https://a.co/x.png" width="48" height="48">`), true],
  ["a picture in the next paragraph", td("line-height:0.9", `<p>SHOWN</p><p><img src="https://a.co/x.png" width="48"></p>`), false],
  ["a header cell", `<th style="${T}line-height:0.9">SHOWN</th>`, false],
  ["an !important rule over an inline 1.5", td("line-height:1.5", "SHOWN", ' class="force"'), false],
  ["the text's own table", td("", `<table style="line-height:0.9"><tr><td style="${T}">SHOWN</td></tr></table>`), false],
];

const lost = (html: string) =>
  analyzeEmail(html).filter((w) => w.client === WORD && w.property === "line-height" && w.severity === "error");

/** Whether markup leaves the word visible: the nearest `visibility` decides. */
function draws(out: string): boolean {
  const open: string[] = [];
  for (const [, close, name, attrs, text] of out.matchAll(/<(\/?)([a-z][a-z0-9]*)([^>]*)>|(SHOWN)/gi)) {
    if (text) {
      const own = open.map((a) => /visibility:\s*(\w+)/.exec(a)?.[1]).filter(Boolean);
      return own.at(-1) !== "hidden";
    }
    if (close) open.pop();
    else if (!/^(?:meta|br|img|link|hr)$/i.test(name)) open.push(attrs);
  }
  throw new Error("SHOWN is not in the preview");
}

describe("text Outlook Classic does not draw: a unitless line-height below 1", () => {
  for (const [name, cell, drawn] of CASES) {
    test(`${name}: ${drawn ? "drawn, no error" : "not drawn, one error"}`, () => {
      expect(lost(page(cell))).toHaveLength(drawn ? 0 : 1);
    });

    test(`${name}: the preview ${drawn ? "draws" : "hides"} it`, () => {
      const transformed = transformForClient(page(cell), WORD).html;
      expect(draws(transformed)).toBe(drawn);
      // What the pane shows: the shell rewrites line-heights once more.
      const shown = applyClientMutations(transformed, WORD);
      expect(draws(shown)).toBe(drawn);
      // The shell gives everything inside this marker no height.
      if (drawn) expect(shown.slice(shown.indexOf("<body"))).not.toContain("line-height:0;visibility:hidden");
    });
  }

  test("a cell's own text goes while a paragraph and a table inside it stay (probe 3, J)", () => {
    const html = page(
      td("line-height:0.9", `Gone<p style="line-height:1.5">SHOWN</p><table><tr><td style="${T}">SHOWN</td></tr></table>`),
    );
    expect(lost(html)[0].message).toContain("“Gone” is missing");
    const shown = applyClientMutations(transformForClient(html, WORD).html, WORD);
    expect(draws(shown)).toBe(true);
    expect(draws(shown.replace("SHOWN", ""))).toBe(true);
    expect(draws(shown.replace("Gone", "SHOWN"))).toBe(false);
    expect(shown.slice(shown.indexOf("<body"))).not.toContain("line-height:0;visibility:hidden");
    // The nested cell set no line-height, so it must not take the cell's 0.
    expect(shown.match(/<td[^>]*line-height: normal[^>]*>SHOWN/)).not.toBeNull();
  });

  test("text the author hides, or sets too small to read, is not lost", () => {
    for (const css of ["display:none", "visibility:hidden", "mso-hide:all", "max-height:0", "max-height:0px", "opacity:0", "font-size:0", "font-size:1px", "font:1px/1 Arial"]) {
      expect(lost(page(td("line-height:0.9", `<p style="${css}">Preheader</p>`)))).toEqual([]);
    }
    expect(lost(page(td("line-height:0.9", "<p hidden>Preheader</p>")))).toEqual([]);
    for (const css of ["display:block", "visibility:visible", "max-height:20px", "opacity:1", "opacity:0.5", "font-size:2px"]) {
      expect(lost(page(td("line-height:0.9", `<p style="${css}">Text</p>`)))).toHaveLength(1);
    }
  });

  test("the px value comes from the text's own size, and is left out when that is not in px", () => {
    const fix = (inner: string) => lost(page(td("line-height:0.9", inner)))[0].suggestion;
    expect(fix("Text")).toContain("line-height:22px in place of line-height:0.9");
    expect(fix(`<p style="font-size:40px">Text</p>`)).toContain("line-height:36px");
    expect(fix(`<p style="font:40px Arial">Text</p>`)).toContain("line-height:36px");
    expect(fix(`<p style="font-size:2em">Text</p>`)).toBe("Write the line-height in px in place of line-height:0.9.");
  });

  test("the error says the text is lost, gives the px value, and costs the client points", () => {
    const html = page(td("line-height:0.94;font-size:72px", "30% OFF"));
    const [error] = lost(html);
    expect(error.message).toContain("30% OFF");
    expect(error.suggestion).toContain("line-height:68px");
    const before = generateCompatibilityScore(analyzeEmail(page(td("line-height:68px;font-size:72px", "30% OFF"))));
    expect(generateCompatibilityScore(analyzeEmail(html))[WORD].score).toBe(before[WORD].score - 10);
  });

  test("only Outlook Classic is charged", () => {
    const errors = analyzeEmail(page(td("line-height:0.9"))).filter((w) => w.severity === "error" && w.property === "line-height");
    expect(errors.map((w) => w.client)).toEqual([WORD]);
  });

  test("several hidden texts are one finding, each located", () => {
    const html = page(td("line-height:0.9", "One") + td("line-height:0.8", "Two"));
    const errors = analyzeEmail(html, undefined, { positions: true }).filter(
      (w) => w.client === WORD && w.property === "line-height" && w.severity === "error",
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].locs).toHaveLength(2);
  });

  test("line-height:0 is a spacer's value and is never charged", () => {
    expect(lost(page(td("line-height:0", "text")))).toEqual([]);
  });

  test("a spacer, an image cell and a hidden preheader have no text to lose", () => {
    const quiet = [
      td("line-height:0.9", "&nbsp;"),
      td("line-height:0.9", `<img src="https://a.co/x.png" alt="Logo" width="20">`),
      td("line-height:0.9;font-size:0", "&zwnj;&nbsp;"),
      td("line-height:0.9", `<div style="display:none">Preheader</div>`),
      td("line-height:0.9", `<div style="max-height:0;overflow:hidden;mso-hide:all">Preheader</div>`),
      td("line-height:0.9;font-size:0", "x"),
    ];
    for (const cell of quiet) expect(lost(page(cell))).toEqual([]);
  });

  test("text only other clients read is not charged, and an Outlook-only one is", () => {
    const other = `<!--[if !mso]><!--><table><tr>${td("line-height:0.9")}</tr></table><!--<![endif]-->`;
    const mso = `<!--[if mso]><table><tr>${td("line-height:0.9")}</tr></table><![endif]-->`;
    expect(lost(`<html><body>${other}<p>x</p></body></html>`)).toEqual([]);
    expect(lost(`<html><body>${mso}<p>x</p></body></html>`)).toHaveLength(1);
  });
});
