import { describe, expect, test } from "bun:test";
import { CSS_SUPPORT } from "../rules/css-support";
import { EMAIL_CLIENTS } from "../clients";
import { transformForClient } from "../transform";

// The preview drew the web font in clients CSS_SUPPORT already calls
// unsupported. Real devices fell back to the stack's next font: Jost on
// Outlook iOS, Android and web, Yahoo Android and Proton web (run
// bvHSogRT4Ih0, 2026-12-22), Montserrat, Poppins and Playfair Display on the
// same clients and Yahoo web (previews WqHHyrOlifUb, j3wfoLCPsj9A). Apple
// Mail drew all of them.
const html = `<html><head>
  <link href="https://fonts.googleapis.com/css?family=Rubik" rel="stylesheet">
  <style>
    @import url('https://fonts.googleapis.com/css2?family=Jost');
    @font-face{font-family:'Work Sans';src:url('https://example.com/ws.woff2') format('woff2')}
    .h{font-family:Jost,Arial,sans-serif;color:#009c9c}
  </style>
</head><body><h1 class="h">Headline</h1></body></html>`;

const MARKERS = { "<link>": "family=Rubik", "@import": "family=Jost", "@font-face": "ws.woff2" };

describe("a preview loads a web font only where the client does", () => {
  // Word's fonts are decided apart from this table: see word-layout.ts.
  for (const { id } of EMAIL_CLIENTS.filter((c) => c.id !== "outlook-windows-legacy")) {
    test(id, () => {
      const out = transformForClient(html, id).html;
      const loads = Object.entries(MARKERS)
        .filter(([, marker]) => out.includes(marker))
        .map(([feature]) => feature);
      const supported = Object.keys(MARKERS).filter(
        (feature) => CSS_SUPPORT[feature][id] !== "unsupported",
      );
      expect(loads).toEqual(supported);
      expect(out).toMatch(/color:\s*#009c9c/);
    });
  }
});
