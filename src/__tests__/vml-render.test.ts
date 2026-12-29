import { describe, test, expect } from "bun:test";
import { renderOutlookBranch, resolveMsoBranch, vmlToCss, applyMsoHide, arcsizeToRadius, transformForClient, transformForAllClients } from "../index";

const mso = (vml: string) => `<!--[if gte mso 9]>${vml}<![endif]-->`;

describe("vmlToCss: a label in a shape laid over an empty roundrect", () => {
  const button = `<v:roundrect style="height:40px;v-text-anchor:middle; width:172px;" arcsize="8%" stroke="false" fillcolor="rgb(0, 120, 212)"><w:anchorlock/></v:roundrect> <v:shapetype id="t" coordsize="200 200"><v:path v="m 0,0 l 0,200 x e"></v:path></v:shapetype> <v:shape type="#t" href="https://example.com/" style="top: 0px; left: 0px; height: 40px; width: 172px; v-text-anchor: middle"><v:textbox inset="0,0,0,0"><center style="font-size: 16px; color: white">REGISTER NOW</center></v:textbox></v:shape>`;

  test("the label and the link move into the box", () => {
    const out = vmlToCss(button);
    expect(out).toMatch(/<div data-vml="roundrect" data-href="https:\/\/example\.com\/"[^>]*>\s*<span[^>]*>REGISTER NOW<\/span><\/div>/);
    expect(out).not.toMatch(/<v:/);
  });

  test("a shape of another size is not merged", () => {
    const out = vmlToCss(button.replace("width: 172px", "width: 300px"));
    expect(out).toMatch(/<div data-vml="roundrect"[^>]*><\/div>/);
  });
});

describe("resolveMsoBranch closer spellings", () => {
  test("a block closed with <!--[endif]----> is skipped like the canonical form", () => {
    const html = `<a><!--[if gte mso 9]><img id="mso" width="178"><![endif]--><!--[if !mso]> <!----><img id="web"><!--[endif]----></a><p>after</p>`;
    const out = resolveMsoBranch(html);
    expect(out).toContain('id="mso"');
    expect(out).not.toContain('id="web"');
    expect(out).toContain("<p>after</p>");
  });
});

describe("resolveMsoBranch", () => {
  test("activates the Outlook-only branch", () => {
    const out = resolveMsoBranch(`<div>a</div>${mso("<p>outlook</p>")}`);
    expect(out).toContain("<p>outlook</p>");
    expect(out).not.toContain("<!--[if");
  });

  test("deletes the downlevel-revealed branch, which Outlook never sees", () => {
    const out = resolveMsoBranch(`<!--[if !mso]><!--><a>fallback</a><!--<![endif]-->`);
    expect(out).not.toContain("fallback");
  });

  test("leaves non-mso conditional comments alone", () => {
    const html = `<!--[if lt IE 9]><script src="x.js"></script><![endif]-->`;
    expect(resolveMsoBranch(html)).toBe(html);
  });
});

describe("arcsizeToRadius", () => {
  // Real Outlook Classic drew a 48px button at 21% with a 10px corner
  // (vercel capture, 2026-10-28): a fraction of the whole shorter side.
  test("is a fraction of the shorter side, up to a pill", () => {
    expect(arcsizeToRadius("0%", 164, 48)).toBe(0);
    expect(arcsizeToRadius("21%", 164, 48)).toBeCloseTo(10.08);
    expect(arcsizeToRadius("25%", 164, 48)).toBe(12);
    expect(arcsizeToRadius("50%", 164, 48)).toBe(24);
    expect(arcsizeToRadius("100%", 164, 48)).toBe(24);
  });

  test("clamps out of range, so 120% equals 100%", () => {
    expect(arcsizeToRadius("120%", 164, 48)).toBe(arcsizeToRadius("100%", 164, 48));
  });

  test("accepts a bare fraction as well as a percentage", () => {
    expect(arcsizeToRadius("0.5", 164, 48)).toBe(arcsizeToRadius("50%", 164, 48));
  });
});

describe("vmlToCss: roundrect", () => {
  test("becomes a sized box with the right radius and fill", () => {
    const out = vmlToCss(`<v:roundrect style="width:200px;height:40px;" arcsize="50%" stroke="f" fillcolor="#336699"><center>Go</center></v:roundrect>`);
    expect(out).toContain("width:200px");
    expect(out).toContain("height:40px");
    expect(out).toContain("border-radius:20px");
    expect(out).toContain("background:#336699");
    expect(out).toContain("border:none");
    expect(out).toContain("Go");
  });

  test("width:auto is 48pt and shows only the label's first line", () => {
    // Local Outlook (2026-11-04): Save / Go / a long label all drew one 48pt box
    // with the first word centred; run WSG7EFj4uHsB's real capture: 64x40, "Save".
    const out = vmlToCss(`<v:roundrect style="height:40px;v-text-anchor:middle;width:auto;" arcsize="10%" fillcolor="#4346ce"><w:anchorlock/><center style="font-size:18px">Save your spot</center></v:roundrect>`);
    expect(out).toContain("width:64px");
    expect(out).toContain("border-radius:4px");
    expect(out).toMatch(/<span style="display:block;max-height:1lh;overflow:hidden;padding:0 9.6px;font-size:18px">Save your spot/);
  });

  test("keeps the label and drops the scaffolding around it", () => {
    const out = vmlToCss(`<v:roundrect style="width:200px;height:40px;"><w:anchorlock/><center>Click</center></v:roundrect>`);
    expect(out).toContain("Click");
    expect(out).not.toContain("anchorlock");
  });

  test("uses the VML default of 20% when no arcsize is given", () => {
    const out = vmlToCss(`<v:roundrect style="width:200px;height:40px;"><center>x</center></v:roundrect>`);
    expect(out).toContain("border-radius:8px");
  });

  // Real Outlook 2013, 2016 and 2019 show a picture fill in a roundrect as its
  // colour only; 2007 and 2010 draw it (run Ew6-pjNhJfaS, 2026-10-20). The
  // preview shows the majority: the colour, no picture.
  test("a picture in a v:fill shows only the fill colour, as Outlook 2013 to 2019 draw it", () => {
    const out = vmlToCss(`<v:roundrect style="width:566px;height:377px;" arcsize="5%" stroke="f" fillcolor="#FFFFFF"><v:fill type="frame" src="https://emailens.dev/showcase/table.jpg" color="#FFFFFF" /></v:roundrect>`);
    expect(out).not.toContain("background-image");
    expect(out).not.toContain("table.jpg");
    expect(out).toContain("background:#FFFFFF");
    expect(out).toContain("width:566px");
    expect(out).toContain("height:377px");
    expect(out).not.toContain("<v:fill");
  });

  test("a tiled picture fill is not drawn either", () => {
    const out = vmlToCss(`<v:roundrect style="width:260px;height:150px;" arcsize="8%" stroke="f"><v:fill type="tile" src="https://example.com/bowl.jpg" color="#EEEEEE" /></v:roundrect>`);
    expect(out).not.toContain("background-image");
    expect(out).toContain("background:#EEEEEE");
  });

  test("v:imagedata paints the picture over a roundrect, stretched to it", () => {
    const out = vmlToCss(`<v:roundrect style="width:600px;height:300px;" arcsize="8%" stroked="f"><v:imagedata src="https://example.com/bowl.jpg" /></v:roundrect>`);
    expect(out).toContain("background-image:url('https://example.com/bowl.jpg')");
    expect(out).toContain("background-size:100% 100%");
    expect(out).toContain("border-radius:24px");
    expect(out).not.toContain("<v:imagedata");
  });

  test("a fill colour wins over fillcolor, like v:rect", () => {
    const out = vmlToCss(`<v:roundrect style="width:200px;height:40px;" fillcolor="#000"><v:fill color="#336699" /><center>Go</center></v:roundrect>`);
    expect(out).toContain("background:#336699");
    expect(out).toContain("Go");
  });
});

describe("vmlToCss: rect", () => {
  test("a framed fill becomes a covering background image", () => {
    const out = vmlToCss(`<v:rect style="width:600px;height:300px;"><v:fill type="frame" src="hero.png" /><v:textbox inset="0,0,0,0"><p>hi</p></v:textbox></v:rect>`);
    expect(out).toContain("background-image:url('hero.png')");
    expect(out).toContain("background-size:cover");
    expect(out).toContain("height:300px");
    expect(out).toContain("<p>hi</p>");
  });

  test("a gradient fill becomes a linear-gradient", () => {
    const out = vmlToCss(`<v:rect style="width:600px;height:300px;"><v:fill type="gradient" angle="135" color="#000" color2="#fff" /></v:rect>`);
    expect(out).toContain("linear-gradient(135deg,#000,#fff)");
  });

  test("a solid fill becomes a background colour", () => {
    const out = vmlToCss(`<v:rect style="width:600px;height:70px;"><v:fill type="solid" color="#c8d8e8" /></v:rect>`);
    expect(out).toContain("background-color:#c8d8e8");
  });

  test("an invalid height is left unset rather than invented", () => {
    // The broken source says height:px. Guessing a value here would draw a box
    // the email never asked for and hide the fault the linter reports.
    const out = vmlToCss(`<v:rect style="width:600px;height:px;"><v:fill type="solid" color="#eee" /></v:rect>`);
    expect(out).toContain("width:600px");
    expect(out).not.toContain("height:");
  });

  test("leaves no VML property elements behind", () => {
    const out = vmlToCss(`<v:rect style="width:10px;height:10px;"><v:fill type="solid" color="#eee" /><v:textbox><p>x</p></v:textbox></v:rect>`);
    expect(out).not.toMatch(/<v:/i);
  });
});

describe("renderOutlookBranch", () => {
  test("returns the input untouched when there is nothing Outlook-only", () => {
    const html = `<html><body><p>plain</p></body></html>`;
    expect(renderOutlookBranch(html)).toBe(html);
  });

  test("resolves and translates in one step", () => {
    const html = `${mso(`<v:roundrect style="width:200px;height:40px;" arcsize="50%" fillcolor="#336699" stroke="f"><center>Go</center></v:roundrect>`)}<!--[if !mso]><!--><a>fallback</a><!--<![endif]-->`;
    const out = renderOutlookBranch(html);
    expect(out).toContain('data-vml="roundrect"');
    expect(out).toContain("border-radius:20px");
    expect(out).not.toContain("fallback");
    expect(out).not.toMatch(/<v:/i);
  });
});

describe("transformForClient: only the Word engine gets the Outlook branch", () => {
  const html = `<html><body>
    ${mso(`<v:roundrect style="width:200px;height:40px;" arcsize="50%" fillcolor="#336699" stroke="f"><center>OUTLOOK</center></v:roundrect>`)}
    <!--[if !mso]><!--><a id="fb">FALLBACK</a><!--<![endif]-->
  </body></html>`;

  test("outlook-windows-legacy renders the branch Outlook actually sees", () => {
    const out = transformForClient(html, "outlook-windows-legacy").html;
    expect(out).toContain("OUTLOOK");
    expect(out).toContain('data-vml="roundrect"');
    expect(out).not.toContain("FALLBACK");
  });

  test("every other client keeps the fallback and never sees the VML", () => {
    for (const client of ["gmail-web", "apple-mail-macos", "outlook-web", "outlook-macos"]) {
      const out = transformForClient(html, client).html;
      expect([client, out.includes("FALLBACK")]).toEqual([client, true]);
      expect([client, /data-vml/.test(out)]).toEqual([client, false]);
    }
  });

  test("an email with no conditional comments is unaffected for Outlook", () => {
    const plain = `<html><body><p>plain</p></body></html>`;
    expect(transformForClient(plain, "outlook-windows-legacy").html).toContain("plain");
  });
});

// transformForAllClients is the entry point the app and the landing-page
// generator actually call, and it does not route through transformForClient:
// it downlevels once and maps applyTransform over every client. Wiring only
// the singular function left the whole product on the old behaviour while the
// tests passed, so both paths are asserted here.
describe("transformForAllClients takes the same branch", () => {
  const html = `<html><body>
    ${mso(`<v:roundrect style="width:200px;height:40px;" arcsize="50%" fillcolor="#336699" stroke="f"><center>OUTLOOK</center></v:roundrect>`)}
    <!--[if !mso]><!--><a id="fb">FALLBACK</a><!--<![endif]-->
  </body></html>`;

  test("transformForAllClients translates for the Word engine only", () => {
    const all = transformForAllClients(html);
    const word = all.find((t) => t.clientId === "outlook-windows-legacy")!;
    expect(word.html).toContain('data-vml="roundrect"');
    expect(word.html).not.toContain("FALLBACK");

    for (const t of all.filter((t) => t.clientId !== "outlook-windows-legacy")) {
      expect([t.clientId, /data-vml/.test(t.html)]).toEqual([t.clientId, false]);
      expect([t.clientId, t.html.includes("FALLBACK")]).toEqual([t.clientId, true]);
    }
  });

  // Translating before applyTransform hands the Word strip set its own output:
  // border-radius and inline-flex are exactly what it removes from author CSS,
  // so every translated button came out square with its label unaligned. The
  // shape's CSS describes what Outlook genuinely draws and must outlive the
  // strip pass, which is why translation happens after it.
  test("translated shape CSS survives the Word strip set", () => {
    const html = `<html><body>${mso(
      `<v:roundrect style="width:220px;height:50px; v-text-anchor:middle;" arcsize="120%" stroke="f" fillcolor="#B39A5F"><w:anchorlock/><center>Go</center></v:roundrect>`,
    )}</body></html>`;
    for (const out of [
      transformForClient(html, "outlook-windows-legacy").html,
      transformForAllClients(html).find((t) => t.clientId === "outlook-windows-legacy")!.html,
    ]) {
      // 120% clamps to 100%, so min(220,50)/2 = 25px. Verified in Outlook Classic.
      expect(out).toContain("border-radius:25px");
      expect(out).toContain("display:inline-flex");
    }
  });

  test("an email with no conditional comments is byte-identical across both paths", () => {
    const plain = `<html><body><p>plain</p></body></html>`;
    const all = transformForAllClients(plain);
    const word = all.find((t) => t.clientId === "outlook-windows-legacy")!;
    expect(word.html).toBe(transformForClient(plain, "outlook-windows-legacy").html);
  });
});

describe("resolveMsoBranch: the spellings of a revealed block", () => {
  // Found by looking at our own landing-page demo: the Outlook Classic panel
  // drew the VML button *and* the HTML fallback stacked underneath it. The
  // template opens its fallback `<!--[if !mso]><!-- -->`, and the resolver
  // only matched `<!--[if !mso]><!-->`, so the branch Outlook skips survived
  // into the render. A preview that invents a second CTA is worse than no
  // preview: the failure it shows is ours, not the email's.
  const FALLBACK = `<table><tr><td>fallback button</td></tr></table>`;

  const both = [
    ["<!-->", `<!--[if !mso]><!-->${FALLBACK}<!--<![endif]-->`],
    ["<!-- -->", `<!--[if !mso]><!-- -->${FALLBACK}<!--<![endif]-->`],
    ["<! -->", `<!--[if !mso]><! -->${FALLBACK}<!-- <![endif]-->`],
  ] as const;

  for (const [spelling, html] of both) {
    test(`${spelling} opener is deleted for the Word engine`, () => {
      expect(resolveMsoBranch(html)).not.toContain("fallback button");
    });
  }

  test("a compound negated condition is deleted too", () => {
    // `[if (!mso)&(!IE)]` is as common in the wild as the bare form, and the
    // paren used to defeat a pattern anchored on `!` directly after `[if`.
    const html = `<!--[if (!mso)&(!IE)]><!-->${FALLBACK}<!--<![endif]-->`;
    expect(resolveMsoBranch(html)).not.toContain("fallback button");
  });

  test("the hidden branch is still revealed", () => {
    const html = `<!--[if mso]><v:rect></v:rect><![endif]-->`;
    expect(resolveMsoBranch(html)).toContain("<v:rect>");
  });

  test("a VML button and its fallback resolve to exactly one button", () => {
    // The shape of every real email that draws a rounded CTA for Outlook.
    const html = `<!--[if mso]><v:roundrect arcsize="0%">VML</v:roundrect><![endif]-->
      <!--[if !mso]><!-- --><a href="#">HTML</a><!--<![endif]-->`;
    const out = resolveMsoBranch(html);
    expect(out).toContain("VML");
    expect(out).not.toContain("HTML");
  });

  test("an unmatched revealed opener is never un-hidden by the second pass", () => {
    // Degrading to "left the fallback in" is recoverable. Degrading to
    // "showed Outlook the branch written to hide from it" is not, so the
    // hidden pass must refuse any condition carrying a negation.
    const html = `<!--[if !mso]><!~~>${FALLBACK}<!--<![endif]-->`;
    const out = resolveMsoBranch(html);
    expect(out).toContain("<!--[if !mso]>");
  });
});

describe("vmlToCss: a nested shape renders the way Outlook renders it", () => {
  // The preview and the report contradicted each other: vml-nested-shape was
  // reported with a line number while the render beside it drew a tidy box
  // with a button inside, a picture no Word engine produces. Between a warning
  // and a screenshot, people believe the screenshot.
  //
  // Two of the three documented effects are emulated, both exactly. The third,
  // that the table structure terminates early and later content escapes the
  // frame, was withdrawn: no methodology, and `T1c-blast-radius.html`
  // contradicts it.
  const nested = `<!--[if mso]>
    <v:rect style="width:600px;height:100px;" fillcolor="#eeeeee">
    <v:textbox inset="0,0,0,0">
    <v:roundrect style="width:200px;height:40px;" arcsize="10%" fillcolor="#333333">
    <center>INNER</center>
    </v:roundrect>
    </v:textbox>
    </v:rect>
    <![endif]-->`;

  const plain = `<!--[if mso]>
    <v:rect style="width:600px;height:100px;" fillcolor="#eeeeee">
    <v:textbox inset="0,0,0,0">plain content</v:textbox>
    </v:rect>
    <![endif]-->`;

  const later = `<!--[if mso]>
    <v:roundrect style="width:200px;height:40px;" arcsize="10%" fillcolor="#336699">
    <center>DOWNSTREAM</center>
    </v:roundrect>
    <![endif]-->`;

  const render = (html: string) => vmlToCss(resolveMsoBranch(html));

  test("the container loses its fill and geometry", () => {
    // Effect one: Outlook does not draw a shape holding another shape.
    const out = render(nested);
    expect(out).toContain('data-vml-outlook="container-dropped"');
    expect(out).not.toContain("#eeeeee");
  });

  test("an ordinary rect keeps its box", () => {
    // The emulation has to mean something. If every rect lost its fill, the
    // preview would be wrong about emails that render perfectly well.
    const out = render(plain);
    expect(out).toContain("#eeeeee");
    expect(out).not.toContain("data-vml-outlook");
  });

  test("the stranded inner shape draws blank", () => {
    // T1c recorded the inner pill as unlabelled, so the label goes and the
    // fill stays: a blank coloured block is the observed render, not a
    // leftover.
    const out = render(nested);
    expect(out).toContain("#333333");
    expect(out).not.toContain("INNER");
    expect(out).toContain('data-vml-outlook="label-dropped"');
  });

  test("the text in the container goes, and the inner shape is left at its start", () => {
    // Outlook Classic on two machines, one email, 2026-12-30: a heading, a
    // paragraph and a centred button in a v:rect. Only the button was drawn,
    // blank, at the container's left edge.
    const out = render(`<!--[if mso]><v:rect style="width:600px;height:300px;"><v:textbox><![endif]-->
      <table><tr><td align="center"><h1>HEADING</h1>
      <!--[if mso]><v:roundrect style="width:200px;height:40px;" fillcolor="#333333"><center>INNER</center></v:roundrect><![endif]-->
      <p>PARAGRAPH</p></td></tr></table>
      <!--[if mso]></v:textbox></v:rect><![endif]--><p>AFTER</p>`);
    expect(out).not.toContain("HEADING");
    expect(out).not.toContain("PARAGRAPH");
    expect(out).not.toContain('align="center"');
    expect(out).toContain("#333333");
    expect(out).toContain("AFTER");
  });

  test("a shape after the nested one loses its label too", () => {
    // The effect with the best evidence: byte-identical probes either side of
    // one nested shape, the one before rendering its labels and the one after
    // not. It is also why the failure is worth previewing, because it explains
    // damage far from the shape the author edited.
    const out = render(nested + later);
    expect(out).not.toContain("DOWNSTREAM");
    expect(out).toContain("#336699");
  });

  test("a shape before the nested one keeps its label", () => {
    // The other half of the same probe. Without this the test above would
    // pass on an implementation that blanked every label in the document.
    const out = render(later + nested);
    expect(out).toContain("DOWNSTREAM");
  });

  test("plain HTML after the nested shape is untouched", () => {
    // The withdrawn effect. T1c shows downstream plain content rendering in
    // place inside the same table, so blanking it would be inventing a
    // failure rather than reproducing one.
    const out = render(nested + "<p>ordinary paragraph</p>");
    expect(out).toContain("ordinary paragraph");
  });

  test("the emulation survives the full client pipeline", () => {
    // Both earlier Outlook-branch regressions escaped because tests asserted
    // on the function being changed rather than the bytes a client receives.
    const out = transformForClient(`<html><body>${nested}</body></html>`, "outlook-windows-legacy").html;
    expect(out).toContain('data-vml-outlook="container-dropped"');
    expect(out).not.toContain("INNER");
  });

  test("no other client sees any of it", () => {
    const out = transformForClient(`<html><body>${nested}</body></html>`, "gmail-web").html;
    expect(out).not.toContain("data-vml-outlook");
  });
});

describe("office settings block", () => {
  // The `[if mso]` boilerplate nearly every hand-written email carries. Word
  // reads it as a directive; a browser paints "96" above the message.
  const BOILERPLATE = `<!--[if gte mso 9]><xml><o:OfficeDocumentSettings><o:AllowPNG/><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml><![endif]-->`;

  test("is dropped rather than revealed as text", () => {
    const out = resolveMsoBranch(`<html><head>${BOILERPLATE}</head><body><p>hi</p></body></html>`);
    expect(out).not.toContain("96");
    expect(out).not.toContain("<xml");
    expect(out).toContain("<p>hi</p>");
  });

  test("keeps the markup that shares the conditional with it", () => {
    const out = resolveMsoBranch(
      `<!--[if gte mso 9]><xml><o:PixelsPerInch>96</o:PixelsPerInch></xml><table><tr><td>ghost</td></tr></table><![endif]-->`,
    );
    expect(out).not.toContain("96");
    expect(out).toContain("ghost");
  });

  test("survives the whole Word transform, not just the unwrap", () => {
    const out = transformForClient(`<html><head>${BOILERPLATE}</head><body><p>hi</p></body></html>`, "outlook-windows-legacy");
    expect(out.html).not.toContain("96");
  });

  test("strips the shape the boilerplate is actually written in", () => {
    // Almost nobody writes a bare <xml>. The Office block is conventionally
    // wrapped in <noscript>, carries the namespace attribute, and sits beside
    // other settings blocks. Each of those is a different match for the
    // pattern, and the bare form is the one least likely to appear in the wild.
    const real =
      `<!--[if gte mso 9]><noscript><xml xmlns:o="urn:schemas-microsoft-com:office:office">` +
      `<o:OfficeDocumentSettings><o:AllowPNG/><o:PixelsPerInch>96</o:PixelsPerInch>` +
      `</o:OfficeDocumentSettings></xml></noscript><![endif]-->` +
      `<table><tr><td>body</td></tr></table>`;
    const out = resolveMsoBranch(real);
    expect(out).not.toContain("96");
    expect(out).not.toContain("<xml");
    expect(out).toContain("body");
  });

  test("strips an uppercase tag and several blocks in one branch", () => {
    const out = resolveMsoBranch(
      `<!--[if gte mso 9]><XML><o:PixelsPerInch>96</o:PixelsPerInch></XML>` +
        `<xml><o:AllowPNG/></xml><![endif]--><p>body</p>`,
    );
    expect(out).not.toMatch(/96|AllowPNG/);
    expect(out).toContain("body");
  });

  test("leaves the VML beside it alone, which is the whole point of unwrapping", () => {
    // The strip runs on the branch just opened, which is exactly where VML
    // lives. Eating a shape here would be worse than printing "96".
    const out = resolveMsoBranch(
      `<!--[if gte mso 9]><xml><o:PixelsPerInch>96</o:PixelsPerInch></xml>` +
        `<v:rect style="width:10px;height:10px"><v:fill color="#f00"/></v:rect><![endif]-->`,
    );
    expect(out).not.toContain("96");
    expect(out).toContain("v:rect");
    expect(out).toContain("v:fill");
  });

  test("an unclosed <xml> is left alone rather than swallowing the email", () => {
    const out = resolveMsoBranch(`<!--[if mso]><xml><o:Foo><![endif]--><p>body</p>`);
    expect(out).toContain("<p>body</p>");
  });
});

describe("applyMsoHide", () => {
  test("crosses a quoted font family, which the canonical preheader has", () => {
    // A character class excluding both quotes cannot get past
    // `font-family:'Segoe UI'`, so the one element this feature exists for was
    // the one it skipped. Every real preheader carries a font stack.
    const preheader =
      `<div style="display:none;font-size:1px;color:#fff;mso-hide:all;font-family:'Segoe UI',Arial">Preview</div>`;
    expect(applyMsoHide(preheader)).toContain("display:none!important");
    // And the mirror: a double-quoted family inside a single-quoted attribute.
    const swapped = `<div style='font-family:"Segoe UI",Arial;mso-hide:all'>p</div>`;
    expect(applyMsoHide(swapped)).toContain("display:none!important");
  });

  test("wins against a display the author marked important", () => {
    // `display:block !important` is how an author keeps something visible in
    // every client that is not Word. A plain `display:none` appended after it
    // loses the cascade, so the element stayed painted in the preview.
    const out = applyMsoHide(`<div style="display:block!important;mso-hide:all">p</div>`);
    expect(out).toContain("display:none!important");
  });

  test("does not touch an element without mso-hide, quoted family or not", () => {
    const html = `<div style="font-family:'Segoe UI';color:red">p</div>`;
    expect(applyMsoHide(html)).toBe(html);
  });

  test("gives mso-hide:all something a browser can act on", () => {
    const out = applyMsoHide(`<div style="mso-hide:all">preheader</div>`);
    expect(out).toContain("display:none");
  });

  test("leaves every other element's style untouched", () => {
    const html = `<div style="mso-hide:all">a</div><p style="color:red">b</p>`;
    const out = applyMsoHide(html);
    expect(out).toContain(`<p style="color:red">b</p>`);
  });

  test("single-quoted styles too", () => {
    expect(applyMsoHide(`<div style='mso-hide: all'>a</div>`)).toContain("display:none");
  });

  test("returns the input untouched when nothing is hidden", () => {
    const html = `<div style="color:red">a</div>`;
    expect(applyMsoHide(html)).toBe(html);
  });

  // Observed on Outlook 2007 to 2019 and Windows 10 Mail (Emailens probe sheet
  // 07-style-delivery, 2026-10-13): mso-hide:all on a div does not reach a
  // table nested inside it. Word draws the table.
  describe("a table inside a hidden div", () => {
    const TABLE = `<table><tr><td>mobile only</td></tr></table>`;
    const hiddenDecl = /display\s*:\s*none/;
    /** The style of the element whose opening tag contains `marker`. */
    const styleOf = (html: string, marker: string) =>
      new RegExp(`<[^>]*${marker}[^>]*>`).exec(html)?.[0] ?? "";

    test("is drawn: the wrapper stops being display:none", () => {
      const out = applyMsoHide(`<div id="w" style="display:none;mso-hide:all">${TABLE}</div>`);
      expect(styleOf(out, 'id="w"')).not.toMatch(hiddenDecl);
      expect(out).toContain("<td>mobile only</td>");
    });

    test("the wrapper's own text stays hidden", () => {
      const out = applyMsoHide(`<div style="mso-hide:all">preheader text${TABLE}</div>`);
      expect(out).toMatch(/<span style="display:none!important">preheader text<\/span>/);
    });

    test("siblings of the table that hold no table stay hidden", () => {
      const out = applyMsoHide(`<div style="mso-hide:all"><p id="p">note</p>${TABLE}</div>`);
      expect(styleOf(out, 'id="p"')).toMatch(hiddenDecl);
    });

    test("a table that carries mso-hide:all itself stays hidden, and the output is unchanged", () => {
      const html = `<div id="w" style="mso-hide:all"><table style="mso-hide:all"><tr><td>x</td></tr></table></div>`;
      const out = applyMsoHide(html);
      expect(styleOf(out, 'id="w"')).toMatch(hiddenDecl);
      expect(out).not.toContain("<span");
    });

    test("a table under a second hidden element stays hidden", () => {
      const out = applyMsoHide(`<div id="w" style="mso-hide:all"><div style="mso-hide:all">${TABLE}</div></div>`);
      expect(styleOf(out, 'id="w"')).toMatch(hiddenDecl);
    });

    test("a table reached through an unhidden child is drawn, and that child's other content is hidden", () => {
      const out = applyMsoHide(`<div id="w" style="mso-hide:all"><div id="mid"><b id="b">x</b>${TABLE}</div></div>`);
      expect(styleOf(out, 'id="w"')).not.toMatch(hiddenDecl);
      expect(styleOf(out, 'id="mid"')).not.toMatch(hiddenDecl);
      expect(styleOf(out, 'id="b"')).toMatch(hiddenDecl);
    });

    test("a table inside a hidden cell or row is drawn too; a hidden span is left hidden", () => {
      // Probe sheet 09-follow-ups c21, c22: every Outlook version drew the table.
      const cell = `<table><tr><td id="c" style="mso-hide:all"><b id="b">x</b>${TABLE}</td></tr></table>`;
      const cellOut = applyMsoHide(cell);
      expect(styleOf(cellOut, 'id="c"')).not.toMatch(hiddenDecl);
      expect(styleOf(cellOut, 'id="b"')).toMatch(hiddenDecl);
      const row = `<table><tr id="r" style="mso-hide:all"><td id="c">${TABLE}</td></tr></table>`;
      expect(styleOf(applyMsoHide(row), 'id="r"')).not.toMatch(hiddenDecl);
      // Not tested on a real client, so unchanged.
      const span = `<span id="s" style="mso-hide:all">${TABLE}</span>`;
      expect(styleOf(applyMsoHide(span), 'id="s"')).toMatch(hiddenDecl);
    });

    test("an email with no hidden div keeps its exact bytes", () => {
      const html = `<p style="mso-hide:all">a</p>${TABLE}<DIV>b</DIV>`;
      expect(applyMsoHide(html)).toBe(`<p style="mso-hide:all;display:none!important">a</p>${TABLE}<DIV>b</DIV>`);
    });

    test("through the Word transform, the table is visible and other clients are untouched", () => {
      const email = `<html><body><div id="w" style="display:none;mso-hide:all">${TABLE}</div><p>body</p></body></html>`;
      const word = transformForClient(email, "outlook-windows-legacy").html;
      expect(styleOf(word, 'id="w"')).not.toMatch(hiddenDecl);
      const gmail = transformForClient(email, "gmail-web").html;
      expect(styleOf(gmail, 'id="w"')).toMatch(hiddenDecl);
    });
  });

  test("a correctly hidden preheader stays hidden through the Word transform", () => {
    // The bug this fixes: the transform strips `display` for the Word engine
    // (right , Outlook ignores it), leaving only `mso-hide:all`, which Chromium
    // does not understand. The author who did it properly saw their preheader
    // painted at the top of the render.
    const out = transformForClient(
      `<div style="display:none;mso-hide:all;max-height:0">preheader</div><p>body</p>`,
      "outlook-windows-legacy",
    );
    expect(out.html).toContain("display:none");
  });

  test("a preheader hidden only with display:none stays hidden (today's Outlook Classic, probe 2026-10-31)", () => {
    // Older builds (the old provider's Outlook 2016) drew it; Preflight's
    // Outlook Classic and real Make's preheader did not.
    const out = transformForClient(
      `<div style="display:none;max-height:0">preheader</div><p>body</p>`,
      "outlook-windows-legacy",
    );
    expect(out.html).toMatch(/<div[^>]*display:\s*none[^>]*>preheader/);
  });

  test("applies with no conditional comment anywhere in the email", () => {
    const out = transformForClient(`<div style="mso-hide:all">preheader</div>`, "outlook-windows-legacy");
    expect(out.html).toContain("display:none");
  });

  test("every client gets it via transformForAllClients, and only Word acts on it", () => {
    const all = transformForAllClients(`<div style="mso-hide:all">preheader</div>`);
    const word = all.find((t) => t.clientId === "outlook-windows-legacy")!;
    const gmail = all.find((t) => t.clientId === "gmail-web")!;
    expect(word.html).toContain("display:none");
    expect(gmail.html).not.toContain("display:none");
  });
});

describe("vmlToCss: background patterns beyond v:rect + v:fill", () => {
  const IMG = "https://example.com/bg.jpg";

  test("a fill with opacity 0 paints nothing, so an overlay stays transparent", () => {
    const out = vmlToCss(`<v:rect style="width:600px;height:300px;"><v:fill opacity="0%" color="#000" /><v:textbox inset="0,0,0,0"><p>Hi</p></v:textbox></v:rect>`);
    expect(out).not.toContain("background-color:#000");
  });

  test("a partial opacity is kept rather than painted solid", () => {
    const out = vmlToCss(`<v:rect style="width:10px;height:10px;"><v:fill opacity="50%" color="#000" /></v:rect>`);
    expect(out).toContain("color-mix(in srgb, #000 50%, transparent)");
  });

  test("a v:image under an overlay rect becomes that rect's backdrop", () => {
    const out = vmlToCss(`<v:image style="width:600px;height:300px;" src="${IMG}" /><v:rect style="position:absolute;width:600px;height:300px;"><v:fill opacity="0%" color="#000" /><v:textbox inset="0,0,0,0"><p>Hi</p></v:textbox></v:rect>`);
    expect(out).toContain(`<div data-vml="rect" style="background-image:url('${IMG}');`);
    expect(out).toContain("<p>Hi</p>");
    expect(out).not.toContain("background-color:#000");
    expect(out).not.toMatch(/<\/?v:/);
  });

  test("a v:background paints the body", () => {
    const out = vmlToCss(`<v:background fill="t"><v:fill type="tile" src="${IMG}" color="#7bceeb" /></v:background><table><tr><td>x</td></tr></table>`);
    expect(out).toContain(`<style data-vml="background">body{background-color:#7bceeb;background-image:url('${IMG}');background-repeat:repeat}</style>`);
    expect(out).not.toMatch(/<\/?v:/);
  });
});

// Probe sheet 12-top-rounded-picture, real devices, 2026-10-20: a v:shape whose
// path is rounded at the top and square at the bottom, holding v:imagedata,
// showed the picture clipped to that path on Outlook 2010 to 2019 (2007 drew
// it square). The preview draws what most versions draw.
describe("vmlToCss: a picture clipped to a v:shape path", () => {
  const hero =
    `<v:shape xmlns:v="urn:schemas-microsoft-com:vml" coordsize="566,377" path="m 0,377 l 0,20 qy 20,0 l 546,0 qx 566,20 l 566,377 x e" stroked="f" style="width:566px;height:377px;">` +
    `<v:imagedata src="https://emailens.dev/showcase/table.jpg" /></v:shape>`;

  test("draws the picture, clipped to the path, at the shape's size", () => {
    const out = vmlToCss(hero);
    expect(out).toContain('data-vml="shape"');
    expect(out).toContain('width="566" height="377"');
    expect(out).toContain('<image href="https://emailens.dev/showcase/table.jpg"');
    expect(out).toMatch(/<clipPath id="vml-clip-0"><path d="M[^"]+"\/><\/clipPath>/);
    expect(out).toContain('clip-path="url(#vml-clip-0)"');
    expect(out).not.toContain("<v:");
  });

  test("two pictures get distinct clip paths", () => {
    const out = vmlToCss(hero + hero);
    expect(out).toContain('url(#vml-clip-0)');
    expect(out).toContain('url(#vml-clip-1)');
  });

  test("an empty corner shape still renders as a filled path", () => {
    const corner = `<v:shape xmlns:v="urn:schemas-microsoft-com:vml" coordsize="20,20" path="m 0,20 qy 20,0 l 20,20 x e" fillcolor="#FFFFFF" stroked="f" style="width:20px;height:20px;"></v:shape>`;
    const out = vmlToCss(corner);
    expect(out).toContain('fill="#FFFFFF"');
    expect(out).not.toContain("<image");
  });
});

describe("resolveMsoBranch: a parenthesised negation", () => {
  // HubSpot writes "hidden from Outlook" as [if !((mso)|(IE))] with a
  // `<!-- -->` reveal marker. Read as positive, it was left in for Word.
  test("drops a revealed !((mso)|(IE)) block, as for [if !mso]", () => {
    const html =
      "<!--[if !((mso)|(IE))]><!-- --><p>web only</p><!--<![endif]-->" +
      "<!--[if mso]><p>word only</p><![endif]--><p>everyone</p>";
    const out = resolveMsoBranch(html);
    expect(out).not.toContain("web only");
    expect(out).toContain("word only");
    expect(out).toContain("everyone");
    expect(out).not.toContain("<!--");
  });
});

describe("resolveMsoBranch: a negated version", () => {
  // MySigMail pads its cell in [if !gte mso 9] and writes Outlook's own cell
  // beside it. Read by Word as "not Outlook": real Outlook Classic centred the
  // text in the unpadded cell (mysigmail-password-reset-2, 2026-12-17).
  test("drops a revealed [if !gte mso 9] block and keeps one Word's version passes", () => {
    const html =
      '<!--[if gte mso 9]><td style="padding:35px 0"><![endif]-->' +
      '<!--[if !gte mso 9]><!--><td style="padding:35px"><!--<![endif]-->' +
      "<!--[if !lt mso 12]><!--><p>newer</p><!--<![endif]-->";
    const out = resolveMsoBranch(html);
    expect(out).toContain("padding:35px 0");
    expect(out).not.toContain('padding:35px"');
    expect(out).toContain("newer");
  });
});

describe("resolveMsoBranch: Marketo's [if true]", () => {
  test("[if true] opens for Word and a revealed [if !true] block is dropped", () => {
    const html =
      '<!--[if true]><table><tr><td width="190">ghost</td><![endif]-->' +
      '<!--[if !true]><!--><div style="display:table-cell">div column</div><!--<![endif]-->' +
      "<!--[if false]></td></tr></table><![endif]-->";
    const out = resolveMsoBranch(html);
    expect(out).toContain('<td width="190">ghost</td>');
    expect(out).not.toContain("div column");
  });
});

describe("resolveMsoBranch: version conditions", () => {
  // Real-device run GjJM8YpmiwGA (preview ayfXwZKjhMPK), 2026-11-01: a hero
  // in three branches, [if lt mso 16] JPG, [if gte mso 16] GIF and
  // [if !mso] GIF. Real Outlook Classic drew one globe; the simulation drew
  // the JPG and the GIF stacked, because every mso condition was opened.
  // Outlook Classic today (2016 to 365) is mso 16.
  test("opens only the branches true for Outlook 16", () => {
    const html =
      '<!--[if lt mso 16]><img alt="old"><![endif]-->' +
      '<!--[if gte mso 16]><img alt="new"><![endif]-->' +
      '<!--[if !mso]><!--><img alt="web"><!--<![endif]-->';
    const out = resolveMsoBranch(html);
    expect(out).not.toContain("old");
    expect(out).toContain("new");
    expect(out).not.toContain("web");
    expect(out).not.toContain("<!--");
  });

  test("every comparison against 16, and | & between terms", () => {
    // Kept means opened: a block left as a comment is not drawn.
    const kept = (cond: string) => resolveMsoBranch(`<!--[if ${cond}]><b>x</b><![endif]-->`) === "<b>x</b>";
    for (const c of ["mso", "gte mso 9", "gt mso 15", "lte mso 16", "mso 16", "(gte mso 9)|(IE)", "mso | IE", "(mso)&(gte mso 12)", "vml", "true"]) {
      expect(kept(c)).toBe(true);
    }
    for (const c of ["lt mso 16", "lte mso 15", "gt mso 16", "mso 12", "lte mso 11", "(lt mso 16)|(IE)", "false"]) {
      expect(kept(c)).toBe(false);
    }
  });
});
