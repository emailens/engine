import { describe, expect, test } from "bun:test";
import { transformForClient } from "../index";
import { type DomNode, markPictures } from "../design/dom";
import { designDoc } from "../design/page";

const email = (query: string) =>
  `<html><head><style>@media ${query}{.c{width:100%!important}}</style></head><body><div class="c">x</div></body></html>`;
/** The media queries left in the design's page, the fonts' own CSS aside. */
const queries = (query: string, client: string) =>
  designDoc(email(query), client, 620, 0).doc.match(/@media[^{]*/g);

// New Outlook shows the email in a 620px pane of a wider window, and @media
// reads the window. The design was drawn mobile there, and what the client
// kept read "42% too narrow" (7 of 95 emails, 2026-12-28).
describe("designDoc: media queries see the client's window, not its pane", () => {
  test("a phone rule is off in new Outlook, a desktop one on", () => {
    expect(
      queries("only screen and (max-width:640px)", "outlook-windows"),
    ).toEqual(["@media not all"]);
    expect(queries("(min-width:700px)", "outlook-windows")).toEqual([
      "@media all",
    ]);
    expect(
      queries("(max-width:480px), (min-width:760px)", "outlook-windows"),
    ).toEqual(["@media all"]);
  });
  test("the window is the engine's own, to the pixel", () => {
    for (const px of [764, 765, 766, 767]) {
      const query = `(max-width:${px}px)`;
      const kept = /width:\s*100%/.test(
        transformForClient(email(query), "outlook-windows").html,
      );
      expect(queries(query, "outlook-windows")).toEqual([
        kept ? "@media all" : "@media not all",
      ]);
    }
  });
  test("a query about anything else is the browser's to answer", () => {
    for (const q of [
      "(prefers-color-scheme:dark)",
      "screen and (max-width:40em)",
      "tv and (max-width:640px)",
      "screen and (-webkit-min-device-pixel-ratio:0)",
    ])
      expect(queries(q, "outlook-windows")).toEqual([`@media ${q}`]);
    expect(queries("print", "outlook-windows")).toEqual(["@media not all"]);
  });
  test("a client whose pane is its window is left alone", () => {
    for (const client of ["gmail-web", "apple-mail-ios"])
      expect(queries("(max-width:640px)", client)).toEqual([
        "@media (max-width:640px)",
      ]);
  });
  test("only stylesheets are read, not the email's text", () => {
    const html = "<p>@media (max-width:640px){}</p>";
    expect(designDoc(html, "outlook-windows", 620, 0).doc).toContain(html);
  });
});

describe("markPictures: an image that drew nothing is marked", () => {
  const el = (over: object) => ({
    tagName: "IMG",
    ownerDocument: {
      defaultView: { getComputedStyle: () => ({ backgroundImage: "none" }) },
    },
    ...over,
  });
  const mark = async (over: object) => {
    const root = { querySelectorAll: () => [el(over)] };
    const [n] = await markPictures(root as unknown as Element, [
      {} as DomNode,
    ]);
    return n.picture;
  };
  test("dead, or not here yet, is false; drawn is left unsaid", async () => {
    expect(await mark({ complete: true, naturalWidth: 0 })).toBe(false);
    expect(await mark({ complete: false, naturalWidth: 0 })).toBe(false);
    expect(await mark({ complete: true, naturalWidth: 40 })).toBeUndefined();
    expect(await mark({ tagName: "TD", complete: true })).toBeUndefined();
  });
});
