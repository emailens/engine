import * as shell from "../design/shell";
import { describe, expect, test } from "bun:test";
import { EMAIL_CLIENTS } from "../index";
import {
  buildShellStyle,
  CLIENT_VIEWPORTS,
  DEFAULT_VIEWPORT,
  wrapInShell,
} from "../design/shell";

/**
 * The client list lives in the engine and the render config lives here, so
 * nothing makes them agree except someone remembering. Yahoo Mail Android and
 * Yahoo Mail iOS were added to the engine and never added here, so they fell
 * through to DEFAULT_VIEWPORT, a 640px desktop pane. The engine called them
 * mobile, the mobile-only findings were scoped off that category, and the
 * preview drew a desktop client. Nothing failed; it was just quietly wrong for
 * two of the twenty-one.
 *
 * The invariant worth enforcing is the device class. Exact pixel sizes are a
 * judgement call and a missing desktop entry degrades to a plausible desktop
 * pane, but a phone rendered at 640px wide is not a smaller mistake, it is a
 * different one: it is the width at which a broken responsive email looks fine.
 */
describe("every mobile client renders as a phone", () => {
  const mobileClients = EMAIL_CLIENTS.filter((c) => c.category === "mobile");

  test("the engine still has mobile clients to check", () => {
    // Guards the guard. If the category is ever renamed, the loop below would
    // silently pass over an empty list.
    expect(mobileClients.length).toBeGreaterThan(0);
  });

  for (const client of mobileClients) {
    test(`${client.id} has a mobile viewport`, () => {
      const vp = CLIENT_VIEWPORTS[client.id];
      expect(vp).toBeDefined();
      expect(vp!.isMobile).toBe(true);
      // A phone is narrower than the desktop fallback. This catches an entry
      // that exists and carries the flag but was copied from a desktop row.
      expect(vp!.width).toBeLessThan(DEFAULT_VIEWPORT.width);
    });
  }
});

describe("no desktop or webmail client claims to be a phone", () => {
  // The other direction, which would put a desktop client in the phone frame
  // and cap its width at a device size it never has.
  for (const client of EMAIL_CLIENTS.filter((c) => c.category !== "mobile")) {
    test(`${client.id} is not flagged mobile`, () => {
      expect(CLIENT_VIEWPORTS[client.id]?.isMobile ?? false).toBe(false);
    });
  }
});

describe("the shell's side padding", () => {
  const padX = (id: string) =>
    Number(buildShellStyle(id, "light").match(/padding:\d+px (\d+)px/)?.[1]);

  test("a phone keeps its padding", () => {
    expect(padX("gmail-android")).toBe(16);
  });
  test("a narrow desktop pane gives way to a 600px email, centred", () => {
    // HEY is 580 wide: no room beside a 600px email, so none of its own 24.
    expect(padX("hey-mail")).toBe(0);
  });
  test("new Outlook lays the email out across its whole pane", () => {
    // The worker's new Outlook, pane at 620 CSS px: a fluid email's text runs
    // from the pane's edge to edge (heldout-theresanaiforthat, 2026-11-10);
    // the 10px each side made the sim wrap every line earlier.
    expect(padX("outlook-windows")).toBe(0);
  });
  test("an unknown client gets the default shell's padding", () => {
    expect(padX("no-such-client")).toBe(16);
  });
});

describe("new Outlook's unstyled text", () => {
  // heldout-theresanaiforthat sets no font: the worker's new Outlook drew it
  // 15px and #242424 (its most common dark pixel), the sim 16px and black.
  test("is 15px and #242424 in light mode", () => {
    const css = buildShellStyle("outlook-windows", "light");
    expect(css).toContain("font-size:15px");
    expect(css).toContain("color:#242424");
  });
  test("keeps no light text colour in dark mode", () => {
    expect(buildShellStyle("outlook-windows", "dark")).not.toContain(
      "color:#242424",
    );
  });
});

describe("the email's <body> under the shell", () => {
  const wrap = (style: string) =>
    wrapInShell(`<html><body ${style}><p>x</p></body></html>`);

  test("only text styles move inside the shell", () => {
    const out = wrap(`style="display:flex;COLOR:#333;background:#eee"`);
    expect(out).toContain(
      `<div class="emailens-shell"><div style="COLOR:#333">`,
    );
  });
  test("a single-quoted style is read too", () => {
    expect(wrap(`style='color:#333'`)).toContain(`<div style="color:#333">`);
  });
  test("layout properties leave the body, others stay", () => {
    expect(wrap(`style="DISPLAY:flex;background:#eee"`)).toContain(
      `<body style="background:#eee">`,
    );
  });
  test("a body left with no style loses the attribute", () => {
    expect(wrap(`style="display:flex"`)).toContain(
      `<body><div class="emailens-shell">`,
    );
  });
});

describe("images in the reading pane", () => {
  // Measured 2026-11-10 on the fidelity bench's real captures: Yahoo and
  // Proton draw images at the email's own size (409 of 585 and 335 of 474
  // with max-width none; the rest set by the email). Fitting them anyway
  // drew konsav's 50px icons at 27 and collapsed Barebone's 48px images to
  // nothing, in a shrink-to-fit cell.
  const fits = (client: string) =>
    buildShellStyle(client, "light").includes(".emailens-shell img{");
  test("webmail that draws images as authored does not fit them", () => {
    for (const client of ["yahoo-mail", "protonmail", "gmail-web", "outlook-windows"])
      expect(fits(client)).toBe(false);
  });
  test("an unmeasured client keeps the fit", () => {
    expect(fits("apple-mail-ios")).toBe(true);
  });
});

test("Yahoo web lays the email out in its 742px message column", () => {
  // div.msg-body in a 1280px window, in all 104 worker captures (app fidelity
  // bench, 2026-11-09). Same rule as the app's client-viewports.
  expect(buildShellStyle("yahoo-mail", "light")).toContain("max-width:742px");
});

// The same numbers as the app's client-viewports.test.ts, which names the
// real captures behind them (2026-12-23).
describe("phone message views, as measured on real captures", () => {
  test.each([
    ["apple-mail-ios", "0"],
    ["gmail-ios", "24"],
    ["outlook-ios", "16"],
  ])("%s leaves %spx at each side", (client, px) => {
    expect(/padding:\d+px (\d+)px/.exec(buildShellStyle(client, "light"))?.[1]).toBe(px);
  });
});

// 35 emails in the real apps, 2026-12-23: a fluid email with no media query
// and no viewport meta fills the phone, it is not a shrunk 640px page.
test("Yahoo and Outlook on Android lay every email out at the screen", () => {
  const fluid = "<table width='100%'><tr><td>a</td></tr></table>";
  expect(shell.getEffectiveWidth("yahoo-mail-android", fluid)).toBe(396);
  expect(shell.getEffectiveWidth("outlook-android", fluid)).toBe(412);
  expect(shell.getEffectiveWidth("gmail-ios", fluid)).toBe(640);
  expect(shell.mobileShrink("outlook-android", 412, 600).naturalWidth).toBe(633);
});

// The app's mobile-render-model.test.ts names the captures behind the rest
// (2026-12-30, emails 600 to 900px wide).
describe("a too-wide email on a phone", () => {
  test.each([
    ["gmail-android", 396, 16],
    ["gmail-ios", 402, 24],
    ["outlook-ios", 402, 16],
    ["outlook-android", 412, 16],
  ])("%s keeps its margins at full size", (client, screen, margin) => {
    const { naturalWidth, scale } = shell.mobileShrink(client, screen, margin + 900);
    expect(naturalWidth * scale).toBeCloseTo(screen, 5);
    expect(900 * scale).toBeCloseTo(screen - 2 * margin, 0);
    expect(shell.shrinkToFitStyle(naturalWidth, scale)).toContain(`--shrink:${scale};`);
  });

  test("Apple Mail on iPhone shows it whole", () => {
    expect(shell.mobileShrink("apple-mail-ios", 402, 900)).toEqual({ naturalWidth: 900, scale: 402 / 900 });
  });

  test("Yahoo on Android stops at 0.543 and cuts the right", () => {
    expect(shell.mobileShrink("yahoo-mail-android", 396, 908).scale).toBeCloseTo(0.543, 3);
    expect(shell.mobileShrink("yahoo-mail-android", 396, 658).naturalWidth).toBe(658);
  });

  test("fitStyle: one with no media query starts from 640, one that fits has no style", () => {
    const fixed = '<table width="600"><tr><td>a</td></tr></table>';
    const fluid = '<meta name="viewport" content="width=device-width"><style>@media (max-width:600px){td{width:100%}}</style><p>a</p>';
    expect(shell.fitStyle("apple-mail-ios", fixed, 402)).toContain("width:640px");
    expect(shell.fitStyle("apple-mail-ios", fixed, 900)).toContain("width:900px");
    expect(shell.fitStyle("apple-mail-ios", fluid, 402)).toBe("");
  });
});

describe("fonts a phone lacks", () => {
  const draw = (client: string) =>
    shell.prepareIframeHtml(`<p style="font-family:Anton,Impact,'Arial Narrow',Consolas,Menlo,Arial">a</p>`, client, false, false);
  const stack = (client: string) => /<p style="font-family:([^"]*)"/.exec(draw(client))?.[1];
  test("Gmail and Yahoo fall through Impact, Outlook has it", () => {
    expect(stack("gmail-android")).toBe("Anton,Arial");
    expect(stack("yahoo-mail-android")).toBe("Anton,Arial");
    expect(stack("gmail-ios")).toBe("Anton,Menlo,Arial");
    expect(stack("outlook-ios")).toContain("Impact");
    expect(stack("outlook-android")).toContain("Impact");
  });
  test("Verdana is Roboto on Android, but not in Outlook", () => {
    const face = /font-family:'Verdana'[^}]*roboto-400/;
    expect(draw("gmail-android")).toMatch(face);
    expect(draw("outlook-android")).not.toMatch(face);
  });
});

describe("Outlook Classic", () => {
  test("the body has no width of its own, and IBM Plex Mono is drawn", () => {
    const out = shell.prepareIframeHtml(`<body style="width:900px"><p>a</p></body>`, "outlook-windows-legacy", false, false);
    expect(out).toContain("body{width:auto!important;max-width:none!important}");
    expect(out).toContain("ibm-plex-mono-400.woff2");
  });
});
