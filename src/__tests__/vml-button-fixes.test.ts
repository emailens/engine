import { describe, expect, test } from "bun:test";
import { getCodeFix } from "../index";

// outlook-rules.ts: "W and H are the <a>'s rendered size". The border-radius
// fix gave Outlook a 200x44 button and every other client a link about 134px
// wide, so the email it hands to the checker is drawn at another width in
// Outlook Classic (emailens.dev design check, 2026-12-20).

const px = (css: string, prop: string) => {
  const m = new RegExp(`(?:^|[;\\s"])${prop}\\s*:\\s*([\\d.]+)px`).exec(css);
  return m ? Number(m[1]) : undefined;
};

/** The VML shape's box and the link's box, from the fix's own styles. */
function boxes(after: string) {
  const vml = /<v:roundrect[\s\S]*?style="([^"]*)"/.exec(after)?.[1] ?? "";
  const link = /<a\s[\s\S]*?style=\\?"([^"\\]*)/.exec(after)?.[1] ?? "";
  const pad = /padding\s*:\s*([\d.]+)px\s+([\d.]+)(?:px)?/.exec(link);
  const [padY, padX] = pad ? [Number(pad[1]), Number(pad[2])] : [0, 0];
  const width = px(link, "width");
  const lineHeight = px(link, "line-height");
  return {
    vml: { w: px(vml, "width"), h: px(vml, "height") },
    link: {
      w: width === undefined ? undefined : width + 2 * padX,
      h: lineHeight === undefined ? undefined : lineHeight + 2 * padY,
    },
  };
}

describe("the bulletproof button fix: one size in every client", () => {
  for (const framework of [undefined, "jsx"] as const) {
    test(`border-radius in Outlook Classic (${framework ?? "html"})`, () => {
      const fix = getCodeFix("border-radius", "outlook-windows-legacy", framework);
      expect(fix).toBeDefined();
      const { vml, link } = boxes(fix?.after ?? "");
      expect(vml.w).toBeDefined();
      expect(link).toEqual({ w: vml.w, h: vml.h });
    });
  }
});
