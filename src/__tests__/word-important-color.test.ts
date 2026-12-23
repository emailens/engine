import { describe, expect, test } from "bun:test";
import { analyzeEmail, transformForClient } from "../index";

/**
 * Outlook Classic reads `color:#fff!important` as no colour at all: a sender's
 * white suns came out black on two real captures (2026-12-24), and so did the
 * label of OneSignal's button, `color:#FFFFFF!important` (2026-10-31). Uneed's
 * buttons, written `#FFF !important`, kept their colours (2026-11-04).
 */
const WORD = "outlook-windows-legacy";
const page = (body: string, head = "") => `<!DOCTYPE html><html><head>${head}</head><body>${body}</body></html>`;
const div = (style: string, inner = "&#x263c;") => page(`<div style="${style}">${inner}</div>`);
const drawn = (html: string, client = WORD) => transformForClient(html, client).html;
const finding = (html: string, client = WORD) =>
  analyzeEmail(html, undefined, { positions: true }).find((w) => w.client === client && w.property === "color" && w.message.includes("!important"));

describe("an inline colour with no space before !important", () => {
  test("is not drawn by the Outlook Classic preview, and the rest of the style is", () => {
    for (const color of ["#fff", "#FFFFFF"]) {
      const out = drawn(div(`font-size:24px;color:${color}!important;text-align:center`));
      expect(out, color).not.toMatch(/[^-]color:\s*#fff/i);
      expect(out).toContain("font-size: 24px");
      expect(out).toContain(`align="center"`);
    }
  });

  test("a space keeps it, and other clients never lose it", () => {
    expect(drawn(div("color:#fff !important"))).toMatch(/color:\s*#fff/i);
    expect(drawn(div("color:#fff!important"), "gmail-web")).toMatch(/color:\s*#fff/i);
    expect(drawn(div("color:#fff!important"), "outlook-windows")).toMatch(/color:\s*#fff/i);
  });

  test("on a dark band Word's own colour is white, so the button still reads", () => {
    const button = div("background-color:#121212;color:#fff!important", "Go");
    expect(drawn(button)).toMatch(/color:\s*#ffffff/i);
    expect(finding(button)).toBeUndefined();
    expect(finding(div("background-color:#4346ce;color:#fff!important", "Go"))).toBeDefined();
  });

  test("a child with its own colour keeps it", () => {
    expect(finding(div("color:#fff!important", `<span style="color:#eee">Hi</span>`))).toBeUndefined();
    expect(finding(div("color:#fff!important", `<b>Hi</b>`))).toBeDefined();
  });

  test("only colour was measured: other declarations are left alone", () => {
    expect(drawn(div("font-size:24px!important"))).toMatch(/font-size:\s*24px/);
    expect(drawn(div("background-color:#123456!important"))).toMatch(/background-color:\s*#123456/);
  });

  test("is a warning for Outlook Classic alone, with the fix and the place", () => {
    const w = finding(div("color:#fff!important"));
    expect(w?.severity).toBe("warning");
    expect(w?.suggestion).toContain("color:#fff !important");
    expect(w?.loc?.line).toBe(1);
    expect(finding(div("color:#fff!important"), "gmail-web")).toBeUndefined();
    expect(finding(div("color:#fff!important"), "outlook-windows")).toBeUndefined();
  });

  test("is no finding with a space, on black, or where no text shows it", () => {
    expect(finding(div("color:#fff !important"))).toBeUndefined();
    expect(finding(div("color:#000000!important"))).toBeUndefined();
    expect(finding(div("color:#fff!important", `<img src="https://example.com/a.png" alt="">`))).toBeUndefined();
    expect(finding(div("display:none;color:#fff!important", "Preheader"))).toBeUndefined();
  });
});
