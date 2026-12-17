import { describe, expect, test } from "bun:test";
import { transformForClient } from "../transform";

// Measured on real clients with emailens.dev's worker:
// - sheet 29-clip-text (2026-12-17), Outlook for Android and Gmail for Android;
// - sheets 20-features and 21-feature-follow-ups (2026-11-08), Outlook for
//   Android, Yahoo web (inline and <style>) and Yahoo for Android (inline).
// Outlook and Yahoo drop the whole declaration that holds the gradient, so text
// painted through it (background-clip:text, color:transparent) goes blank.
const BLUE = "linear-gradient(182deg,#9cf 0%,#9cf 100%)";
const styleOf = (css: string, client: string) =>
  transformForClient(`<html><body><p style="${css}">Text</p></body></html>`, client).html.match(
    /<p(?: style="([^"]*)")?/,
  )?.[1] ?? "";
const DROPS = ["outlook-android", "yahoo-mail", "yahoo-mail-android"];

describe("clients that drop linear-gradient", () => {
  for (const client of DROPS) {
    test(`${client}: gradient-clipped text is left transparent with nothing behind it`, () => {
      const out = styleOf(`background:${BLUE};background-clip:text;color:transparent`, client);
      expect(out).not.toContain("gradient");
      expect(out).toMatch(/color:\s*transparent/);
    });

    test(`${client}: a colour in the same shorthand goes with the gradient`, () => {
      expect(styleOf(`background:${BLUE} #fd0;color:#c00`, client)).not.toMatch(/#fd0|gradient/);
    });

    test(`${client}: an earlier background colour stays`, () => {
      expect(styleOf(`background-color:#fd0;background:${BLUE};color:#c00`, client)).toContain("#fd0");
      expect(styleOf(`background:#fd0;background:${BLUE};color:#c00`, client)).toContain("#fd0");
    });

    test(`${client}: a gradient in a <style> rule is dropped`, () => {
      const html = `<html><head><style>.b{background-image:${BLUE};color:#c00}</style></head><body><p class="b">x</p></body></html>`;
      const out = transformForClient(html, client).html;
      expect(out).not.toContain("gradient");
      expect(out).toMatch(/color:\s*#c00/);
    });
  }
});

describe("gmail-android", () => {
  test("draws a linear-gradient in the background shorthand", () => {
    const out = styleOf(`background:${BLUE};background-clip:text;color:transparent`, "gmail-android");
    expect(out).toContain("linear-gradient");
    expect(out).toContain("background-clip");
  });

  test("drops a linear-gradient in an inline background-image, and keeps the colour under it", () => {
    const out = styleOf(`background-color:#fd0;background-image:${BLUE};color:#c00`, "gmail-android");
    expect(out).not.toContain("gradient");
    expect(out).toContain("#fd0");
  });

  test("says so only when it drops one", () => {
    const warned = (css: string) =>
      transformForClient(`<p style="${css}">x</p>`, "gmail-android").warnings.some((w) => w.property === "background-image");
    expect(warned(`background-image:${BLUE}`)).toBe(true);
    expect(warned("background-image:url(https://x.test/a.png)")).toBe(false);
  });

  test("keeps an inline background-image that is a picture", () => {
    expect(styleOf("background-image:url(https://x.test/a.png)", "gmail-android")).toContain("a.png");
  });

  test("keeps a background-image gradient that comes from a <style> rule", () => {
    const html = `<html><head><style>.b{background-image:${BLUE}}</style></head><body><p class="b">x</p></body></html>`;
    expect(transformForClient(html, "gmail-android").html).toContain("linear-gradient");
  });

  test("still strips a radial-gradient, which is unmeasured there", () => {
    expect(styleOf("background:radial-gradient(#9cf,#9cf);color:#c00", "gmail-android")).not.toContain("gradient");
  });
});

// The common "gradient text" pattern sets the transparency here and keeps a
// real `color` as the fallback. These clients remove the property, so that
// fallback shows: Outlook and Gmail for Android on sheet 29 (2026-12-17), Yahoo
// and Gmail web in the stored DOM of calendly-help (fidelity bench, 2026-11-09).
describe("-webkit-text-fill-color", () => {
  for (const client of [...DROPS, "gmail-android", "gmail-web"]) {
    test(`${client} removes it, so the fallback colour shows`, () => {
      const out = styleOf(
        `background:${BLUE};background-clip:text;color:#c00;-webkit-text-fill-color:transparent`,
        client,
      );
      expect(out).not.toContain("text-fill-color");
      expect(out).toMatch(/color:\s*#c00/);
    });
  }

  test("apple-mail-ios keeps it", () => {
    expect(styleOf("color:#c00;-webkit-text-fill-color:transparent", "apple-mail-ios")).toContain("text-fill-color");
  });
});
