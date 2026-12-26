import { describe, expect, test } from "bun:test";
import { auditEmail } from "../audit";
import { simulateDarkMode } from "../dark-mode";

// An email that opts into dark mode keeps its own colours in Apple Mail, but
// for pure white backgrounds: those are not painted, on any element, and the
// app's dark window shows. Seen on Mac, iPhone and iPad (run 2jt79j_5OUmh,
// 2026-12-06: black text on a white body and two white tables, unreadable) and
// reported as hteumeuleu/email-bugs#65, where #fffffe is painted.

const APPLE = ["apple-mail-macos", "apple-mail-ios"];
const META = '<meta name="color-scheme" content="light dark">';
const email = (body: string, head = META) =>
  `<!DOCTYPE html><html lang="en"><head><title>T</title>${head}</head>${body}</html>`;
const dark = (html: string, client = "apple-mail-ios") => simulateDarkMode(html, client).html;
const WHITE = /#ffffff\b|#fff\b|\bwhite\b|255, ?255, ?255/i;

const SEEN = email(
  '<body style="margin:0;background-color:#ffffff"><table style="background-color:#ffffff"><tr><td style="color:#000000">Hello there</td></tr></table></body>',
);

describe("Apple Mail does not paint pure white in an email that opts into dark", () => {
  test.each(APPLE)("%s: the white body and table go, the black text stays", (client) => {
    const out = dark(SEEN, client);
    expect(out).not.toMatch(/background-color: ?#ffffff/);
    expect(out).toMatch(/color: ?#000000/);
  });

  test.each([
    ["inline shorthand", '<body><div style="background:#fff">x</div></body>', META],
    ["bgcolor", '<body><table bgcolor="#FFFFFF"><tr><td>x</td></tr></table></body>', META],
    ["a class", '<body><div class="c">x</div></body>', `${META}<style>.c{background-color:white}</style>`],
    ["a dark block (email-bugs#65)", '<body class="c">x</body>', `${META}<style>@media (prefers-color-scheme:dark){.c{background-color:rgb(255,255,255)}}</style>`],
    ["the CSS property opting in", '<body><div style="background:#fff">x</div></body>', "<style>:root{color-scheme:light dark}</style>"],
  ])("%s", (_, body, head) => {
    const out = dark(email(body, head)).replace(/<style>html\{[^}]*\}<\/style>/, "");
    expect(out).not.toMatch(WHITE);
  });

  test("an image under a white fallback keeps the image", () => {
    const out = dark(email('<body><div style="background:#ffffff url(https://x.co/a.jpg) no-repeat">x</div></body>'));
    expect(out).toContain("url(https://x.co/a.jpg) no-repeat");
    expect(out).not.toContain("#ffffff url");
  });

  test.each(["#fffffe", "#fefefe", "#f4f2ec", "#161616"])("%s is painted", (colour) => {
    expect(dark(email(`<body><div style="background-color:${colour}">x</div></body>`))).toContain(`background-color:${colour}`);
  });

  test("white text and white borders stay", () => {
    const out = dark(email('<body><p style="color:#ffffff;border:1px solid #ffffff">x</p></body>'));
    expect(out).toMatch(/[^-]color: ?#ffffff/);
    expect(out).toMatch(/border: ?1px solid #ffffff/);
  });

  test("the window's colour never beats the email's own dark rule", () => {
    // Not !important, so an inline colour on the body would win over it.
    const out = dark(email("<body>x</body>", `${META}<style>@media (prefers-color-scheme:dark){body{background-color:#161616}}</style>`));
    expect(out).toContain("background-color:#161616");
    expect(out).not.toMatch(/<body[^>]*background/);
    expect(out).toMatch(/<style>html\{background-color:#000000;color:#ffffff\}<\/style>/);
  });

  test("an email that does not opt in is still force-darkened: white is #333333", () => {
    expect(dark(SEEN.replace(META, ""))).toMatch(/background-color: ?#333333/);
  });

  test("an email that offers light alone is not one that opts in", () => {
    expect(dark(SEEN.replace("light dark", "light"))).toMatch(/background-color: ?#333333/);
  });

  test("other clients are untouched", () => {
    expect(dark(SEEN, "samsung-mail")).not.toContain("transparent");
  });
});

describe("the audit reports it", () => {
  const found = (html: string) => auditEmail(html).darkContrast.map((i) => `${i.rule} ${i.severity} ${i.details}`);

  test("black text whose white background goes is an error that says how to fix it", () => {
    const [issue, ...rest] = found(SEEN);
    expect(rest).toHaveLength(0);
    expect(issue).toStartWith("low-contrast-dark error");
    expect(issue).toContain("Apple Mail");
    expect(issue).toContain("#fffffe");
  });

  test.each([
    ["#fffffe", SEEN.replaceAll("#ffffff", "#fffffe")],
    ["a dark block that recolours both", email(
      '<body class="b" style="background-color:#ffffff"><p class="t" style="color:#000000">Hello there</p></body>',
      `${META}<style>@media (prefers-color-scheme:dark){.b{background-color:#161616!important}.t{color:#ffffff!important}}</style>`,
    )],
    ["text with no colour of its own, which the app draws white", email('<body style="background-color:#ffffff"><p>Hello there</p></body>')],
  ])("nothing for %s", (_, html) => {
    expect(found(html)).toEqual([]);
  });

  const coverage = (colour: string) =>
    auditEmail(
      email(
        `<body class="b"><table style="background-color:${colour}"><tr><td>Hello there</td></tr></table></body>`,
        `${META}<style>@media (prefers-color-scheme:dark){.b{background-color:#161616}}</style>`,
      ),
    ).compatibility.warnings.filter((w) => w.property === "dark-mode-coverage").map((w) => w.client).sort();

  test("Apple Mail is not said to keep a pure white it does not paint", () => {
    expect(coverage("#ffffff")).toEqual(["samsung-mail"]);
    expect(coverage("#fafafa")).toEqual(["apple-mail-ios", "apple-mail-macos", "samsung-mail"]);
  });
});
