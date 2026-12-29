import { describe, expect, test } from "bun:test";
import { transformForClient } from "../index";

/**
 * Each expectation here is a measurement, not a belief. The source is the
 * Emailens probe sheets rendered on real Outlook 2007, 2010, 2013, 2016 and
 * 2019 on 2026-10-13; the case id in each test name points at the row.
 */
const word = (body: string, head = "") =>
  transformForClient(`<html><head>${head}</head><body>${body}</body></html>`, "outlook-windows-legacy").html;
const gmail = (body: string) =>
  transformForClient(`<html><head></head><body>${body}</body></html>`, "gmail-web").html;
/** The opening tag that carries `marker`. */
const tag = (html: string, marker: string) => new RegExp(`<[^>]*${marker}[^>]*>`).exec(html)?.[0] ?? "";
const TABLE = "<table><tr><td>x</td></tr></table>";

describe("Word box model", () => {
  test("padding does nothing on div, p, span and a (01 c01-c08)", () => {
    for (const el of ["div", "p", "span", "a"]) {
      const out = word(`<${el} id="t" style="padding:20px;color:red">text</${el}>`);
      expect(tag(out, 'id="t"')).not.toContain("padding");
      expect(tag(out, 'id="t"')).toContain("color");
    }
  });

  test("a React Email button keeps its padding: its spacer runs draw it (Neon, 2026-10-31)", () => {
    const out = word(`<a id="t" style="padding:12px 18px;mso-padding-alt:0px"><span><!--[if mso]><i style="mso-font-width:450%" hidden>  </i><![endif]--></span>Go</a>`);
    expect(tag(out, 'id="t"')).toMatch(/padding:\s*12px 18px/);
  });

  test("max-width holds on a table and nowhere else (probe outlook-max-width, 2026-10-31)", () => {
    expect(tag(word(`<table id="t" width="100%" style="max-width:37.5em"><tr><td>x</td></tr></table>`), 'id="t"')).toContain("max-width");
    expect(tag(word(`<div id="t" style="max-width:400px">x</div>`), 'id="t"')).not.toContain("max-width");
  });

  test("margin auto does not centre a table (probe outlook-table-centre, 2026-10-31)", () => {
    const out = tag(word(`<table id="t" width="400" style="margin:0 auto"><tr><td>x</td></tr></table>`), 'id="t"');
    expect(out).not.toContain("auto");
  });

  test("padding on a table cell is kept (01 c09)", () => {
    expect(tag(word(`<table><tr><td id="t" style="padding:20px">x</td></tr></table>`), 'id="t"')).toContain(
      "padding",
    );
  });

  test("mso-padding-alt replaces the cell's padding (01 c11)", () => {
    const out = tag(word(`<table><tr><td id="t" style="padding:20px;mso-padding-alt:5px">x</td></tr></table>`), 'id="t"');
    expect(out).toMatch(/padding:\s*5px/);
    expect(out).not.toMatch(/padding:\s*20px/);
  });

  test("width and height do nothing on a div (01 c23, c24)", () => {
    const out = tag(word(`<div id="t" style="width:200px;height:60px;color:red">text</div>`), 'id="t"');
    expect(out).not.toMatch(/width|height/);
  });

  test("a table keeps its width", () => {
    expect(tag(word(`<table id="t" style="width:200px"><tr><td>x</td></tr></table>`), 'id="t"')).toContain("width");
  });

  test("margin auto does not centre a div, and a negative margin does not pull it up (01 c17, c19, c20)", () => {
    expect(tag(word(`<div id="t" style="margin:0 auto">text</div>`), 'id="t"')).toMatch(/margin:\s*0 0/);
    expect(tag(word(`<div id="t" style="margin-top:-10px">text</div>`), 'id="t"')).toMatch(/margin-top:\s*0/);
  });

  test("a negative side margin on a div moves a list or a table in it, not its text (30 c24-c27, 31)", () => {
    // A list in <div style="margin-left:-20px"> sat 20px left of the 48px
    // indent in real Outlook Classic, on the provider's device and on local
    // Outlook at 125% alike (guYL7gkFIgOm, 2026-11-06). Top and bottom stay flattened.
    for (const inner of ["<ul><li>x</li></ul>", TABLE]) {
      expect(tag(word(`<div id="t" style="margin-left:-20px">${inner}</div>`), 'id="t"')).toMatch(/margin-left:\s*-20px/);
      expect(tag(word(`<div id="t" style="margin:-10px -20px">${inner}</div>`), 'id="t"')).toMatch(/margin:\s*0 -20px/);
    }
    for (const inner of ["text", "<p>text</p>", `text${TABLE}`])
      expect(tag(word(`<div id="t" style="margin-left:-20px">${inner}</div>`), 'id="t"')).toMatch(/margin-left:\s*0/);
    expect(tag(word(`<div id="t" style="margin:-5px auto">${TABLE}</div>`), 'id="t"')).toMatch(/margin:\s*0 0/);
  });

  test("a table pulled out of its cell is cut at the cell's edge (03 c24)", () => {
    const cell = (style: string) =>
      tag(word(`<table><tr><td id="c"><div style="${style}">${TABLE}</div></td></tr></table>`), 'id="c"');
    expect(cell("margin-left:-20px")).toMatch(/clip-path:\s*inset\(0\)/);
    expect(cell("margin-left:20px")).not.toContain("clip-path");
  });

  test("a margin given in lengths is kept on a div (01 c12)", () => {
    expect(tag(word(`<div id="t" style="margin:20px">text</div>`), 'id="t"')).toMatch(/margin:\s*20px/);
  });

  test("a div that only wraps other elements paints no background (01 c01)", () => {
    expect(tag(word(`<div id="t" style="background-color:#FF8800">${TABLE}</div>`), 'id="t"')).not.toContain(
      "background",
    );
  });

  test("a div or paragraph with text of its own keeps its background (01 c04)", () => {
    expect(tag(word(`<div id="t" style="background-color:#FF8800">words</div>`), 'id="t"')).toContain("background");
    expect(tag(word(`<p id="t" style="background-color:#FF8800">words</p>`), 'id="t"')).toContain("background");
  });

  test("a border wider than 8px is drawn at 8px (01 c21, c22)", () => {
    expect(tag(word(`<div id="t" style="border:10px solid #000">text</div>`), 'id="t"')).toMatch(/border:\s*8px/);
    expect(tag(word(`<div id="t" style="border:2px solid #000">text</div>`), 'id="t"')).toMatch(/border:\s*2px/);
  });

  test("a margin from a <style> rule holds on the last paragraph", () => {
    const out = word(`<div class="body"><p>a</p><p id="last">b</p></div>`, `<style>.body p{margin:0 0 16px}</style>`);
    expect(tag(out, 'id="last"')).not.toContain("margin-bottom");
  });

  test("a bordered link's fill stays behind its text", () => {
    const out = word(`<a id="a" href="#" style="padding:12px;border:1px solid #fff;background-color:#000">x</a>`);
    expect(tag(out, 'id="a"')).not.toContain("background");
    expect(out).toContain('<span style="background-color:#000">x</span>');
  });

  test("paragraphs with the same border draw as one block", () => {
    const rule = "padding:8px 0;border-bottom:1px solid #d00";
    const out = word(`<p id="a" style="${rule}">a</p><p id="b" style="${rule}">b</p><p id="c" style="padding:8px 0;border-bottom:1px solid #00d">c</p>`);
    expect(tag(out, 'id="a"')).not.toContain("border");
    expect(tag(out, 'id="b"')).toContain("border-bottom");
    expect(tag(out, 'id="c"')).toContain("border-bottom");
  });

  test("divs with the same border stay separate", () => {
    const rule = "padding:8px 0;border-bottom:1px solid #d00";
    expect(tag(word(`<div id="a" style="${rule}">a</div><div style="${rule}">b</div>`), 'id="a"')).toContain("border-bottom");
  });

  test("padding sits only against a border", () => {
    expect(tag(word(`<p id="a" style="padding:8px 0;border-bottom:1px solid #d00">a</p>`), 'id="a"')).toMatch(/padding-top:\s*0/);
    expect(tag(word(`<div id="a" style="padding:20px;border:2px solid #000">a</div>`), 'id="a"')).toContain("padding:20px");
  });

  test("a bordered link keeps its padding, a plain one loses it", () => {
    const bordered = tag(word(`<a id="a" href="#" style="padding:14px 20px;border:2px solid #800;display:block">x</a>`), 'id="a"');
    expect(bordered).toContain("data-word-box");
    expect(bordered).toContain("inline-block");
    expect(tag(word(`<a id="a" href="#" style="padding:14px 20px">x</a>`), 'id="a"')).not.toContain("padding");
  });

  // A border around running text has one distance from it: the top padding. Real
  // Outlook Classic, 2026-12-28: SendGrid's 12px 70px button drew 127px wide
  // (101 of text), colorlib-07's 8px 16px one 117, Carom's 14px 20px one 182.
  test("a bordered link's side padding is its top padding", () => {
    const link = (style: string, head = "") =>
      tag(word(`<a id="a" class="b" href="#" style="${style}">x</a>`, head), 'id="a"');
    for (const padding of ["12px 70px", "12px 70px 12px 70px", "12px 70px 6px"]) {
      const out = link(`padding:${padding};border:1px solid #800`);
      expect(out).toMatch(/padding-left:\s*12px/);
      expect(out).toMatch(/padding-right:\s*12px/);
    }
    const own = link("padding-top:9px;padding-left:40px;border:1px solid #800");
    expect(own).toMatch(/padding-left:\s*9px/);
    expect(own).not.toContain("40px");
    // No border at the sides, nothing to sit against.
    expect(link("padding:2px 30px;border-bottom:1px solid #800")).not.toMatch(/padding-left/);
    // A rule in <style> draws the same box as an inline one.
    const sheet = link("color:red", "<style>.b{padding:8px 16px;border:2px solid #fff}</style>");
    expect(sheet).toContain("data-word-box");
    expect(sheet).toMatch(/padding-left:\s*8px/);
    expect(sheet).not.toContain("padding:0!important");
    const bare = tag(word(`<a id="a" class="b" href="#">x</a>`, "<style>.b{padding:8px 16px;border:2px solid #fff}</style>"), 'id="a"');
    expect(bare).toContain("data-word-box");
    expect(link("color:red", "<style>.b{padding:8px 16px}</style>")).not.toContain("data-word-box");
  });

  test("a paragraph loses its margin only at the edge of its container", () => {
    const out = word(`<div><p id="a">a</p><p id="b">b</p><p id="c">c</p></div>`);
    expect(tag(out, 'id="a"')).toMatch(/margin-top:\s*0/);
    expect(tag(out, 'id="b"')).not.toContain("margin");
    expect(tag(out, 'id="c"')).toMatch(/margin-bottom:\s*0/);
    expect(word(`<h2>a</h2>`, `<style>h2{margin:12px}</style>`)).toContain("h2{margin:0}");
  });

  // A 169px cell with padding-right:20px beside a 327px one with padding-left:24px
  // kept 169 and 327 in run TmXr3QgioWat's capture and in local Outlook, padding
  // or not (2026-11-04); the browser adds the padding and shifts the columns.
  test("a cell's width includes its padding and border", () => {
    expect(word(TABLE)).toContain("td,th{box-sizing:border-box}");
  });

  test("the same rules reach declarations delivered by a class", () => {
    const out = word(
      `<div id="pad" class="card">text</div><div id="wrap" class="bg">${TABLE}</div><table id="tb" class="bg"><tr><td>x</td></tr></table>`,
      `<style>.card{padding:24px}.bg{background-color:#FF8800}</style>`,
    );
    expect(tag(out, 'id="pad"')).toContain("padding:0!important");
    expect(tag(out, 'id="wrap"')).toContain("background:none!important");
    // A table does paint a class background (07 c02), so it is left alone.
    expect(tag(out, 'id="tb"')).not.toContain("background:none");
  });

  test("a rule inside @media is not carried over: Word never reads it (07 c20-c24)", () => {
    const out = word(`<div id="t" class="card">text</div>`, `<style>@media screen{.card{padding:24px}}</style>`);
    expect(tag(out, 'id="t"')).not.toContain("padding:0!important");
  });

  test("a declaration in a colour notation Word cannot parse is dropped whole (05 c12-c14)", () => {
    for (const colour of ["rgba(0,170,0,1)", "#00AA00FF", "#0A0F", "hsl(120,100%,33%)"]) {
      const out = tag(word(`<table><tr><td id="t" style="color:red;background-color:${colour}">x</td></tr></table>`), 'id="t"');
      expect(out).not.toContain("background");
      expect(out).toContain("color");
    }
    // A real campaign's divider: no border at all in Outlook, not a solid one.
    expect(tag(word(`<table id="t" style="border-top: solid 1px #66666650; font-size: 0"><tr><td>x</td></tr></table>`), 'id="t"')).not.toContain("border");
    // In a stylesheet the rule keeps its selector and its other declarations.
    const sheet = word(`<p class="a">x</p>`, `<style>.a{color:red;background:hsl(0,0%,50%)}.b{color:#112233}</style>`);
    expect(sheet).toMatch(/\.a\{color:\s*red;?\}/);
    expect(sheet).toContain("#112233");
  });

  // Current Outlook (Microsoft 365) drew foodpanda's 'Roboto', Arial in Arial (2026-10-28).
  test("a family declared with @font-face falls to the next in the stack, or Times with none", () => {
    const face = `<style>@font-face{font-family:'Roboto';src:url(x.ttf)}.h{font-family:Roboto,Arial}</style>`;
    const out = word(
      `<h1 id="a" style="font-family: 'Roboto', Arial, sans-serif">x</h1><p id="b" style="font-family:'Nunito',Arial,sans-serif">x</p><p id="c" class="h">x</p>`,
      face,
    );
    expect(tag(out, 'id="a"')).toMatch(/font-family:\s*Arial, sans-serif/);
    expect(tag(out, 'id="b"')).toContain("Nunito");
    expect(tag(out, 'id="c"')).toMatch(/font-family:\s*Arial/);
    const alone = word(`<p id="d" style="font-family:'Roboto'">x</p>`, face);
    expect(tag(alone, 'id="d"')).toContain("Aptos");
  });

  test("a family Office downloads draws even when the email declares it with @font-face", () => {
    // Run WSG7EFj4uHsB declares Nunito Sans in @media screen; the real Outlook
    // Classic capture draws its body copy in Nunito Sans, not Arial (2026-11-04).
    const face = `<style>@media screen{@font-face{font-family:'Nunito Sans';src:url(x.woff2)}}</style>`;
    const out = word(`<div id="a" style="font-family: 'Nunito Sans', Arial, sans-serif">x</div>`, face);
    expect(tag(out, 'id="a"')).toContain("Nunito Sans");
  });

  test("Rubik draws in Calibri, inline and from a stylesheet rule", () => {
    // Run fKVPhDLg6SJ1's `'Rubik', Arial` (a Google Fonts <link>) drew Calibri
    // on the real Outlook Classic capture, and locally too, where an unknown
    // name fell to Arial (2026-11-04).
    const head = `<style>.r{font-family:'Rubik', Arial, sans-serif !important}</style>`;
    const out = word(`<p id="a" style="font-family:'Rubik', Arial, sans-serif">x</p><p id="b" class="r">x</p>`, head);
    expect(tag(out, 'id="a"')).toMatch(/font-family:\s*Calibri/);
    expect(out).not.toMatch(/Rubik/);
  });

  test("a rule that wins the family keeps a @font-face `*` rule from drawing Times (AI Fix real-device round, 2026-10-22)", () => {
    // React Email's <Font>, then the Outlook-only element rule a fix adds.
    const head =
      `<style>@font-face{font-family:'Inter';src:url(x.woff2)} * { font-family: 'Inter', Arial, sans-serif; }</style>` +
      `<!--[if mso]><style>td, p, a { font-family: Arial, sans-serif !important; }</style><![endif]-->`;
    const out = word(`<p id="p">x</p><a id="a" href="#">x</a><span id="s">x</span>`, head);
    expect(tag(out, 'id="p"')).not.toContain("Aptos");
    expect(tag(out, 'id="a"')).not.toContain("Aptos");
    // Nothing else names a family for a span: the face rule still wins there.
    expect(tag(out, 'id="s"')).toContain("Aptos");
  });

  test("a face's mso-font-alt is what Word draws for it (AI Fix real-device round, 2026-10-23)", () => {
    // React Email's <Font>: studio-abandoned-cart on a real Outlook 2016.
    const face = `<style>@font-face{font-family:'Geist';mso-font-alt:'Arial';src:url(x.woff2)}</style>`;
    const out = word(`<p id="p" style="font-family:Geist,Inter,Arial,sans-serif">x</p>`, face);
    expect(tag(out, 'id="p"')).toContain("'Arial'");
    expect(tag(out, 'id="p"')).not.toContain("Aptos");
  });

  test("system-ui names no font: Word takes the next family (probe outlook-font-stack, 2026-10-31)", () => {
    const face = `<style>@font-face{font-family:'Inter';mso-font-alt:'Arial';src:url(x.woff2)}</style>`;
    const faced = word(`<h1 id="h" style="font-family:Inter,system-ui,Arial,sans-serif">x</h1>`, face);
    expect(tag(faced, 'id="h"')).toContain("Arial");
    const bare = word(`<p id="p" style="font-family:ui-sans-serif, system-ui, sans-serif">x</p>`);
    expect(tag(bare, 'id="p"')).toContain("font-family: sans-serif");
    expect(tag(bare, 'id="p"')).not.toContain("system-ui");
  });

  test("Word ignores `*`: text only it gives a family is in Times, whatever the face's alt", () => {
    const head = `<style>@font-face{font-family:'Inter';mso-font-alt:'Arial';src:url(x.woff2)} * { font-family: 'Inter', Arial, sans-serif; }</style>`;
    const out = word(`<p id="p">x</p><p id="q" style="font-family:Inter,Arial">x</p>`, head);
    expect(tag(out, 'id="p"')).toContain("Aptos");
    // Its own family wins over `*`: the face's alt.
    expect(tag(out, 'id="q"')).toContain("'Arial'");
    // Nothing in the head is touched.
    expect(out).not.toMatch(/<meta[^>]*font-family/);
  });

  test("padding and margin in rem are dropped; px stay (real Outlook 2016 and 2019, 2026-10-22)", () => {
    const out = word(
      `<table><tr><td id="a" style="padding-top:5rem;padding-left:32px">x</td></tr></table><table id="b" style="margin-top:4rem;margin-bottom:12px"><tr><td id="c">x</td></tr></table>`,
    );
    expect(tag(out, 'id="a"')).not.toContain("5rem");
    expect(tag(out, 'id="a"')).toMatch(/padding-left:\s*32px/);
    expect(tag(out, 'id="b"')).not.toContain("4rem");
    expect(tag(out, 'id="c"')).toMatch(/padding-bottom:\s*12px/);
  });

  test("a nested table's cell starts left: the outer cell's centring does not reach in (real Outlook 2016/2019)", () => {
    const out = word(
      `<table><tr><td align="center" style="text-align:center"><table><tr><td id="inner"><p>x</p></td></tr></table><p id="own" style="text-align:center">y</p></td></tr></table>`,
    );
    expect(tag(out, 'id="inner"')).toMatch(/text-align:\s*left/);
    // The outer cell keeps its own alignment, as the attribute: a CSS
    // text-align beside it would stop a browser centring the nested table.
    expect(out).toContain('<td align="center">');
    expect(tag(out, 'id="own"')).toMatch(/text-align:\s*center/);
  });

  test("a table styled text-align:center still centres its own cells (the testimonial card, real Outlook 2016)", () => {
    const out = word(`<table style="text-align:center"><tr><td id="c"><p>x</p></td></tr></table>`);
    expect(tag(out, 'id="c"')).not.toContain("text-align:left");
  });

  test("width:fit-content is not read: the width attribute sizes the table (real Outlook 2016)", () => {
    const out = word(`<table id="t" width="100%" style="width:fit-content;margin:0 auto"><tr><td>x</td></tr></table>`);
    expect(tag(out, 'id="t"')).not.toContain("fit-content");
    expect(tag(out, 'id="t"')).toContain('width="100%"');
  });

  test("a later rule of the same weight wins the family; an earlier one does not", () => {
    const face = `@font-face{font-family:'Inter';src:url(x.woff2)}`;
    const after = word(`<p id="p">x</p>`, `<style>${face} p { font-family: Inter, Arial; } p { font-family: Arial; }</style>`);
    const before = word(`<p id="p">x</p>`, `<style>${face} p { font-family: Arial; } p { font-family: Inter; }</style>`);
    expect(tag(after, 'id="p"')).not.toContain("Aptos");
    expect(tag(before, 'id="p"')).toContain("Aptos");
  });

  test("an image is sized by bare-number attributes and nothing else (06 c04-c09, c21)", () => {
    const img = (attrs: string) => tag(word(`<img id="t" ${attrs} src="x.png">`), 'id="t"');
    // The attribute wins over CSS, percentage or not.
    expect(img('width="138" style="width:100%;height:auto"')).toMatch(/width:\s*138px/);
    expect(img('width="200" style="width:100px"')).toMatch(/width:\s*200px/);
    // Both attributes: both apply, and height:auto does not undo the height.
    const both = img('width="200" height="100" style="height:auto"');
    expect(both).toMatch(/width:\s*200px/);
    expect(both).toMatch(/height:\s*100px/);
    // No usable attribute: natural size, whatever the CSS or the attribute said.
    expect(img('width="100%"')).toMatch(/width:\s*100%/);
    for (const attrs of ['style="width:100px"', 'style="width:50%"', 'width="200px"']) {
      expect(img(attrs)).toContain("width: auto!important");
      expect(img(attrs)).not.toMatch(/100px|50%|200px|100%/);
    }
  });

  // AliExpress's logo is written height="auto" … height="40": 166x40 on real
  // Outlook Classic, where a CSS height alone (Make's logo) is not read
  // (2026-12-28). An HTML parser keeps the first of the two.
  test("a size attribute written twice is read where it is a number", () => {
    const img = (attrs: string) => tag(word(`<img id="t" ${attrs}>`), 'id="t"');
    expect(img('height="auto" src="x.png?height=9" style="height:40px" height="40"')).toMatch(/height:\s*40px/);
    expect(img(`width='auto' src="x.png" width=30`)).toMatch(/width:\s*30px/);
    // Two numbers: the first, as everywhere.
    expect(img('height="20" src="x.png" height="40"')).toMatch(/height:\s*20px/);
    // An address that looks like attributes is left alone.
    expect(img('src="x.png?a= height=auto height=40"')).toContain('src="x.png?a= height=auto height=40"');
  });

  test("an image draws no padding, margin, border or spacing of its own (06 c16-c20)", () => {
    const out = tag(
      word(`<img id="t" width="100" height="50" hspace="20" vspace="10" border="10" style="padding:10px;margin:10px;border:10px solid #0a0" src="x.png">`),
      'id="t"',
    );
    expect(out).not.toMatch(/padding|margin|hspace|vspace|solid/);
    expect(out).toContain('border="0"');
  });

  test("SVG and WebP are left blank, and picture falls back to its img (06 c24, c25, c27)", () => {
    expect(tag(word(`<img id="t" width="10" height="10" src="a.svg">`), 'id="t"')).toContain("visibility: hidden");
    expect(tag(word(`<img id="t" width="10" height="10" src="a.webp?x=1">`), 'id="t"')).toContain("visibility: hidden");
    expect(tag(word(`<img id="t" width="10" height="10" src="a.png">`), 'id="t"')).not.toContain("visibility");
    expect(word(`<picture><source srcset="a.webp" type="image/webp"><img src="a.png"></picture>`)).not.toContain("<source");
  });

  test("a VML shape is translated whatever prefix the email binds to the namespace", () => {
    const out = word(
      `<!--[if mso]><a:roundrect xmlns:a="urn:schemas-microsoft-com:vml" href="https://example.com/" fillcolor="#171717" arcsize="21%" style="width:103.5pt;height:36pt" stroke="f"><center>Go</center></a:roundrect><![endif]-->`,
    );
    expect(out).toContain('data-vml="roundrect"');
    // Points, VML's own unit, convert at 4/3.
    expect(out).toContain("width:138px;height:48px");
    expect(out).toContain("#171717");
  });

  test("a div holding only a non-breaking space keeps its background (02 c27)", () => {
    expect(tag(word(`<div id="t" style="background-color:#FF8800">&nbsp;</div>`), 'id="t"')).toContain("background");
  });

  test("a line-height below the font's own height is raised to it, unless the rule is exactly (02 c27; 04 c08)", () => {
    expect(tag(word(`<div id="t" style="font-size:30px;line-height:30px">x</div>`), 'id="t"')).toMatch(/line-height:\s*35px/);
    expect(tag(word(`<div id="t" style="font-size:16px;line-height:24px">x</div>`), 'id="t"')).toMatch(/line-height:\s*24px/);
    expect(
      tag(word(`<div id="t" style="font-size:30px;line-height:30px;mso-line-height-rule:exactly">x</div>`), 'id="t"'),
    ).toMatch(/line-height:\s*30px/);
  });

  test("mso-line-height-alt replaces the line-height", () => {
    const out = tag(word(`<div id="t" style="font-size:16px;line-height:1.50;mso-line-height-alt:1.5em">x</div>`), 'id="t"');
    expect(out).toMatch(/line-height:\s*24px/);
  });

  test("text-align:centre on a div centres a table inside it (03 c17)", () => {
    expect(tag(word(`<div id="t" style="text-align:center">${TABLE}</div>`), 'id="t"')).toContain('align="center"');
  });

  // MJML's ghost column: 320px and 550px wide in a 600px section, drawn in the
  // middle by both real Outlook Classic captures of run bvHSogRT4Ih0
  // (2026-12-22) and on the left by the preview.
  test("text-align:centre on a cell centres a table inside it, as MJML writes a narrow column", () => {
    const cell = tag(
      word(`<table><tr><td id="t" style="padding:0px;text-align:center">${TABLE}</td></tr></table>`),
      'id="t"',
    );
    expect(cell).toContain('align="center"');
    expect(cell).not.toContain("text-align");
  });

  test("another alignment on a cell stays as written", () => {
    const cell = tag(word(`<table><tr><td id="t" style="text-align:right">x</td></tr></table>`), 'id="t"');
    expect(cell).toMatch(/text-align:\s*right/);
    expect(cell).not.toContain("align=\"");
  });

  test("a width attribute written with px is not read (02 c06)", () => {
    expect(tag(word(`<table id="t" width="300px"><tr><td>x</td></tr></table>`), 'id="t"')).not.toContain("width");
    expect(tag(word(`<table id="t" width="300"><tr><td>x</td></tr></table>`), 'id="t"')).toContain('width="300"');
  });

  test("a table floated with align keeps a gutter unless the email removes it (03 c02)", () => {
    expect(tag(word(`<table id="t" align="left"><tr><td>x</td></tr></table>`), 'id="t"')).toMatch(/margin-left:\s*3.5px/);
    expect(
      tag(word(`<table id="t" align="left" style="mso-table-lspace:0pt;mso-table-rspace:0pt"><tr><td>x</td></tr></table>`), 'id="t"'),
    ).not.toContain("margin");
  });

  test("rgb() and 3-digit hex are read; a negative margin does not move a table (09 c30, c32, c33)", () => {
    for (const colour of ["rgb(0,170,0)", "#0A0"]) {
      expect(tag(word(`<table><tr><td id="t" style="background-color:${colour}">x</td></tr></table>`), 'id="t"')).toContain("background");
    }
    expect(tag(word(`<table id="t" style="margin-left:-20px"><tr><td>x</td></tr></table>`), 'id="t"')).toMatch(/margin-left:\s*0/);
  });

  test("a right-to-left table sits on the right (03 c21)", () => {
    expect(tag(word(`<table id="t" dir="rtl"><tr><td>x</td></tr></table>`), 'id="t"')).toMatch(/margin-left:\s*auto/);
  });

  test("a var() declaration is dropped, so the inline colour it would override stays (07 c13)", () => {
    const out = word(
      `<table id="t" class="v" style="background-color:#FF8800"><tr><td>x</td></tr></table>`,
      `<style>.v{--k:#00AA00;background-color:var(--k) !important}</style>`,
    );
    expect(tag(out, 'id="t"')).toContain("#FF8800");
    expect(out).not.toContain("var(");
    expect(tag(out, 'id="t"')).not.toMatch(/#00AA00|rgb\(0,\s*170,\s*0\)/i);
  });

  test("display:none hides a div and a table, inline or by class (Preflight Outlook Classic probe 2026-10-31)", () => {
    // 07 c19 / 09 c23-c25 drew these on the old provider's Outlook 2007-2016;
    // today's Outlook Classic hid every one (fidelity/probes/outlook-display-none.ts).
    const out = word(
      `<div id="a" class="h">text</div><div id="b" style="display:none">text</div><table id="c" style="display:none"><tr><td>x</td></tr></table>`,
      `<style>.h{display:none !important}</style>`,
    );
    expect(tag(out, 'id="a"')).not.toContain("display:block!important");
    expect(tag(out, 'id="b"')).toMatch(/display:\s*none/);
    expect(tag(out, 'id="c"')).toMatch(/display:\s*none/);
    // With mso-hide:all the block is hidden, as before.
    expect(tag(word(`<div id="d" style="display:none;mso-hide:all">text</div>`), 'id="d"')).toContain("display:none");
  });

  test("a display:none label inside a VML textbox is drawn (Brevo button, real Outlook Classic 2026-11-02)", () => {
    // Brevo's bulletproof button: the label sits in a display:none div inside
    // v:textbox. Two real Outlook Classic captures (build 20527 and the
    // provider's) show the label; the sim drew an empty pill.
    const out = word(
      `<table><tr><td><!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" href="https://x.test/" style="v-text-anchor:middle;height:47px;width:479px;" arcsize="50%" fillcolor="#ff5b2b" strokecolor="#ff5b2b"><v:textbox inset="0,0,0,0"><div id="l" style="display:none;"><center>Get a quote online</center></div></v:textbox></v:roundrect><![endif]--><!--[if !mso]><!-- --><a href="https://x.test/">Get a quote online</a><!--<![endif]--></td></tr></table>`,
    );
    expect(out).toContain("Get a quote online");
    expect(tag(out, 'id="l"')).not.toMatch(/display:\s*none|mso-hide/);
  });

  test("a hidden cell or row stays hidden, but a table inside it is drawn (09 c21, c22)", () => {
    const cell = word(`<table><tr><td id="c" style="display:none"><img id="i" src="x.png">${TABLE}</td></tr></table>`);
    expect(tag(cell, 'id="c"')).not.toMatch(/display:\s*none/);
    expect(tag(cell, 'id="i"')).toMatch(/display:\s*none/);
    // No table inside: the cell is simply hidden.
    expect(tag(word(`<table><tr><td id="c" style="display:none">text</td></tr></table>`), 'id="c"')).toMatch(/display:\s*none/);
    // A hidden span is hidden (09 c26).
    expect(tag(word(`<p>a<span id="s" style="display:none">b</span>c</p>`), 'id="s"')).toMatch(/display:\s*none/);
    const row = word(`<table><tr id="r" style="display:none"><td id="c">${TABLE}</td></tr></table>`);
    expect(tag(row, 'id="r"')).not.toMatch(/display:\s*none/);
  });

  test("a div of nothing but invisible characters becomes one blank line; one with text is left alone", () => {
    const run = "&zwnj;&nbsp;".repeat(60);
    const out = word(`<div id="t" style="display:none">${run}</div><div id="u">sssssssssssssssssssssssss</div>`);
    expect(out).not.toContain("&zwnj;");
    expect(out).toContain("sssssssssssssssssssssssss");
  });

  test("a list has no space above and one line below, whatever its margin (09 c16, c17, c20)", () => {
    const plain = tag(word(`<ul id="t" style="margin:0;padding:0"><li>a</li></ul>`), 'id="t"');
    expect(plain).toMatch(/margin-top:\s*0/);
    expect(plain).toMatch(/margin-bottom:\s*18px/);
    expect(tag(word(`<div>x<br><ul id="t"><li>a</li></ul></div>`), 'id="t"')).toMatch(/margin-top:\s*1lh/);
    // After a paragraph too, on today's build: MongoDB, OneSignal, Neon (2026-11-01).
    expect(tag(word(`<p>x</p><ul id="t"><li>a</li></ul>`), 'id="t"')).toMatch(/margin-top:\s*1lh/);
  });

  test("a list's margins are not read: one line each side, gone when its items set a margin (local Outlook 2026-11-02)", () => {
    for (const style of ["margin:0", "margin:0 0 40px", "margin:16px 0 0", ""]) {
      const list = tag(word(`<div>x</div><ol id="t" style="${style}"><li>a</li></ol>`), 'id="t"');
      expect(list).toMatch(/margin-top:\s*1lh\s*!important/);
      expect(list).toMatch(/margin-bottom:\s*18px\s*!important/);
    }
    for (const item of ["margin:0 0 6px", "margin-bottom:20px"]) {
      const list = tag(word(`<div>x</div><ol id="t"><li style="${item}">a</li></ol>`), 'id="t"');
      expect(list).toMatch(/margin-top:\s*0\s*!important/);
      expect(list).toMatch(/margin-bottom:\s*0\s*!important/);
    }
    const afterBreak = tag(word(`<div>x<br><ol id="t"><li style="margin:0">a</li></ol></div>`), 'id="t"');
    expect(afterBreak).toMatch(/margin-top:\s*1lh/);
  });

  test("a list nested in an item sits straight under the item's text (f93z real capture + local Outlook, 2026-11-05)", () => {
    const nested = tag(word(`<ul><li><span>Topic</span><ul id="t"><li>a</li></ul></li></ul>`), 'id="t"');
    expect(nested).toMatch(/margin-top:\s*0\s*!important/);
  });

  test("a <br> ending a span Word cannot fully parse keeps its line (f93z + local Outlook, 2026-11-05)", () => {
    const count = (html: string) => (html.match(/<br\b/g) ?? []).length;
    // An unknown property or value: each <br> is a full line, the last one included.
    for (const style of ["word-break:break-word", "box-sizing:border-box", "max-width:100%", "display:inline-block", "foo:bar"]) {
      expect(count(word(`<ul><li><span style="font-size:14px;${style}">a<br><br></span></li></ul>`))).toBe(3);
      expect(count(word(`<p><span style="${style}">a<br></span></p>`))).toBe(2);
    }
    // Only declarations Word reads: the last <br> folds away as in a browser.
    for (const style of ["font-size:14px", "color:#000", "word-break:normal", "word-wrap:break-word", "white-space:nowrap", "border-top:0", "mso-line-height-rule:exactly"]) {
      expect(count(word(`<ul><li><span style="${style}">a<br><br></span></li></ul>`))).toBe(2);
    }
    // Not the last thing in its block: nothing folds, nothing to add.
    expect(count(word(`<p><span style="box-sizing:border-box">a<br></span>b</p>`))).toBe(1);
  });

  test("the <br> pass leaves VML in an a: namespace alone (bYJO, 2026-11-05)", () => {
    const vml = `<!--[if mso]><a:roundrect xmlns:a="urn:schemas-microsoft-com:vml" style="v-text-anchor:middle;width:103.5pt;height:36pt;" fillcolor="#171717"><center>Go</center></a:roundrect><![endif]-->`;
    const out = word(vml);
    expect(out).not.toContain("data-word-unparsed");
    expect(out).toContain('data-vml="roundrect"');
  });

  test("list text sits 48px in whatever padding-left says, and margin-left adds to it (local Outlook 2026-11-02)", () => {
    for (const style of ["padding-left:0", "padding-left:22px", "padding:0", "margin:0;padding-left:60px", ""]) {
      const list = tag(word(`<ol id="t" style="${style}"><li>a</li></ol>`), 'id="t"');
      expect(list).toMatch(/padding-left:\s*48px\s*!important/);
      expect(list).not.toMatch(/margin-left/);
    }
    const margin = tag(word(`<ul id="t" style="margin:0 0 16px 22px;padding:0"><li>a</li></ul>`), 'id="t"');
    expect(margin).toMatch(/padding-left:\s*48px\s*!important/);
    expect(margin).toMatch(/margin:\s*0 0 16px 22px/);
  });

  test("no other client is touched", () => {
    const out = gmail(`<div id="t" style="padding:20px;width:200px;margin:0 auto">text</div>`);
    expect(tag(out, 'id="t"')).toContain("padding");
    expect(tag(out, 'id="t"')).toContain("width");
    expect(out).not.toContain("p,h2{margin:0}");
  });
});

describe("a nested table in Word", () => {
  // Probe sheet 30 on today's Outlook Classic, 2026-12-17. foodpanda's code
  // pill, which sat left of the text above it (2026-10-28), is in a text box.
  const PILL = '<table id="pill"><tr><td bgcolor="#2E2A2B" style="padding:4px 12px">code</td></tr></table>';
  const textBox = (inner: string) =>
    word(
      `<!--[if mso]><v:rect xmlns:v="urn:schemas-microsoft-com:vml" style="width:300px;height:60px"><v:textbox inset="0,0,0,0"><![endif]--><table id="outer" width="300"><tr><td style="padding:0 40px">${inner}</td></tr></table><!--[if mso]></v:textbox></v:rect><![endif]-->`,
    );

  test("sits where its cell puts it, a painted first cell or not (30 c01-c09)", () => {
    const out = word(`<table><tr><td style="padding:0 14px">${PILL}</td></tr></table>`);
    expect(tag(out, 'id="pill"')).not.toContain("left:");
  });

  test("skips its cell's left padding inside a VML text box (30 c34, 31 c04-c06)", () => {
    expect(tag(textBox(PILL), 'id="pill"')).toMatch(/left:\s*-40px/);
    expect(tag(textBox(PILL), 'id="outer"')).not.toContain("left:");
    for (const attrs of ['width="100%"', 'align="center"'])
      expect(tag(textBox(PILL.replace("<table", `<table ${attrs}`)), 'id="pill"')).toMatch(/left:\s*-40px/);
  });
});

describe("a table in a list item in Word", () => {
  const list = (items: string, style = "") => word(`<ul id="u" style="${style}">${items}</ul>`);
  const T = '<table id="t"><tr><td>x</td></tr></table>';

  test("starts below the bullet's own line, and the list ends with it (30 c18, c22)", () => {
    const out = list(`<li>${T}</li>`);
    expect(out).toMatch(/<li><div style="margin-bottom:\s*18px">(?:&nbsp;|\u00a0)<\/div><table/);
    expect(tag(out, 'id="u"')).toMatch(/margin-bottom:\s*0/);
    expect(tag(list(`<li>${T}after</li>`), 'id="u"')).toMatch(/margin-bottom:\s*18px/);
    expect(list(`<li><b>bold</b>${T}</li>`)).toMatch(/<b\b[^>]*>bold<\/b><\/div><table/);
    expect(list(`<li>text${T}</li>`)).toMatch(/<li><div style="margin-bottom:\s*18px">text<\/div><table/);
  });

  test("the next item starts a line lower (30 c21)", () => {
    const out = list(`<li>${T}</li><li id="b">text</li>`);
    expect(tag(out, 'id="b"')).toMatch(/margin-top:\s*18px/);
    expect(tag(out, 'id="u"')).toMatch(/margin-bottom:\s*18px/);
  });

  test("a list's background starts 24px in, behind its lines of text only (30 c18, c19)", () => {
    const text = tag(list("<li>text</li>", "background-color:#ff8800"), 'id="u"');
    expect(text).toMatch(/border-left:\s*24px solid transparent/);
    expect(text).toMatch(/padding-left:\s*24px/);
    const table = list(`<li>${T}</li>`, "background-color:#ff8800");
    expect(tag(table, 'id="u"')).not.toContain("background-color");
    expect(table).toMatch(/<li><div style="[^"]*background-color:\s*#ff8800[^"]*margin-left:\s*-24px/);
  });
});

describe("a font the reader does not have, with no fallback", () => {
  test("draws in Cambria; a stack and a generic family are left alone (30 c29, c42-c62)", () => {
    expect(tag(word(`<span id="t" style="font-family:Graphik">x</span>`), 'id="t"')).toMatch(/font-family:\s*Graphik,\s*Cambria/);
    // An empty name is no name: Microsoft Ads' button label came out sans (real capture).
    expect(tag(word(`<span id="t" style="color:red;font-family:''">x</span>`), 'id="t"')).not.toContain("font-family");
    for (const family of ["Graphik,Arial", "serif"])
      expect(tag(word(`<span id="t" style="font-family:${family}">x</span>`), 'id="t"')).not.toContain("Cambria");
  });

  // Footer links styled font-family:inherit in a monospace cell drew in Cambria,
  // the text beside them in the cell's face: Outlook Classic on two machines,
  // two emails, 5 captures (2026-12-30). Word reads the keyword as a font's name.
  test("so does font-family:inherit", () => {
    const link = word(`<p style="font-family:'Courier New',monospace"><a id="t" style="font-family:inherit">x</a></p>`);
    expect(tag(link, 'id="t"')).toMatch(/font-family:\s*Cambria/);
  });
});

describe("a div hidden by a class in Word", () => {
  const hidden = (inner: string, css = ".h{display:none}", attrs = 'class="h"') =>
    word(`<div id="d" ${attrs}>${inner}</div>`, `<style>${css}</style>`);
  const T = '<table id="t"><tr><td>x</td></tr></table>';

  test("still draws the table in it, not the text (30 c10, c11, c13, c15)", () => {
    for (const css of [".h{display:none}", ".h{display:none !important}"]) {
      const out = hidden(`<p id="p">text</p>${T}`, css);
      expect(tag(out, 'id="d"')).toMatch(/display:\s*block\s*!important/);
      expect(tag(out, 'id="p"')).toMatch(/display:\s*none/);
      expect(tag(out, 'id="t"')).not.toMatch(/display:\s*none/);
    }
    expect(tag(hidden("text"), 'id="d"')).not.toMatch(/display:\s*block/);
  });

  test("keeps its text when a stronger rule shows it", () => {
    const shown = [
      hidden(`<p id="p">text</p>${T}`, ".h{display:none} #d{display:block}"),
      hidden(`<p id="p">text</p>${T}`, ".h{display:none} .h{display:block}"),
      hidden(`<p id="p">text</p>${T}`, "#d{display:block} .h{display:none}"),
      hidden(`<p id="p">text</p>${T}`, "@media (max-width:600px){.h{display:none}}"),
    ];
    for (const out of shown) expect(tag(out, 'id="p"')).not.toMatch(/display:\s*none/);
  });
});

describe("Word image width from a decimal attribute", () => {
  test("width=\"193.5\" draws at 194px, not the natural size (probe 2026-10-31, I1)", () => {
    const out = word(`<img id="i" src="https://x.test/badge.png" width="193.5" style="width:100%;height:auto">`);
    expect(tag(out, 'id="i"')).toMatch(/width:\s*194px!important/);
  });
});

describe("Word bgcolor spelling", () => {
  test("a three-digit bgcolor paints nothing; six digits paint (probe 2026-10-31)", () => {
    const out = word(`<table><tr><td id="a" bgcolor="#888">x</td><td id="b" bgcolor="#888888">y</td></tr></table>`);
    expect(tag(out, 'id="a"')).not.toContain("bgcolor");
    expect(tag(out, 'id="b"')).toContain('bgcolor="#888888"');
  });
  test("a centred table loses its vertical margins, a left one paints them in the row", () => {
    const centred = word(`<table id="t" align="center" style="margin-top:40px"><tr><td id="c">x</td></tr></table>`);
    expect(tag(centred, 'id="t"')).not.toMatch(/margin-top/);
    expect(tag(centred, 'id="c"')).not.toMatch(/padding-top/);
    const left = word(`<table id="t" style="margin-top:40px"><tr><td id="c">x</td></tr></table>`);
    expect(tag(left, 'id="c"')).toMatch(/padding-top:\s*40px/);
  });

  test("a quoted sans-serif mso-font-alt draws the default", () => {
    const html = `<style>@font-face{font-family:"Saans";mso-font-alt:"sans-serif";src:url(x.woff2)}</style><p id="t" style="font-family:'Saans',sans-serif">x</p>`;
    expect(tag(word(html), 'id="t"')).toContain("font-family: Aptos");
  });

  test("an hr is a grey rule with 4px more margin each side", () => {
    const out = tag(word(`<hr id="t" style="border:none;border-top:1px solid #eaeaea;margin:20px 0">`), 'id="t"');
    expect(out).toMatch(/margin:\s*24px 0 24px/);
    expect(out).toContain("#a0a0a0");
  });

  test("a link's text-decoration-line does not remove the underline", () => {
    expect(tag(word(`<a id="t" href="#" style="text-decoration-line:none;color:red">x</a>`), 'id="t"')).not.toContain("text-decoration-line");
  });

  test("a link around a div leaves an empty line each side", () => {
    expect(word(`<a href="#"><div>x</div></a>`)).toContain("height:21px");
    expect(word(`<a href="#">x</a>`)).not.toContain("height:21px");
    // A <p> does the same (local Outlook probe 2026-11-04: 35px drew 77px;
    // run vVjSBAtUBClR's tile labels sat 19px further from their buttons).
    expect(word(`<a href="#"><p>x</p></a>`)).toContain("height:21px");
  });

  test("the link's lines: none above after a VML shape, none below at the end of its cell (local Outlook, 2026-11-05)", () => {
    const vml = `<!--[if gte mso 9]><v:rect xmlns:v="urn:schemas-microsoft-com:vml" fill="true" stroke="false" fillcolor="#e00" style="width:118px;height:60px;"><v:textbox inset="0,0,0,0"><![endif]--><table width="118"><tr><td height="60">&nbsp;</td></tr></table><!--[if gte mso 9]></v:textbox></v:rect><![endif]-->`;
    const link = `<a href="#" style="display:block"><p>Label</p></a>`;
    const cell = (body: string) => word(`<table><tr><td>${body}</td></tr></table>`);
    // vVjS's store tiles: shape, then the label as the cell's last thing.
    expect(cell(vml + link)).not.toMatch(/height:2[01]px/);
    // Something after it in the cell: the line below stays.
    expect(cell(`${vml}${link}<div>more</div>`)).toContain("height:20px");
    expect(cell(`${vml}${link}<div>more</div>`)).not.toContain("height:21px");
    // After a table, the line above stays; at the cell's end, none below.
    expect(cell(`<table><tr><td>x</td></tr></table>${link}`)).toContain("height:21px");
    expect(cell(`<table><tr><td>x</td></tr></table>${link}`)).not.toContain("height:20px");
    // After inline content (vVjS's tile icons), none above; first in its cell, one.
    for (const lead of [`<a href="#"><img src="x.png" width="80" height="40"></a>`, `<img src="x.png" width="80" height="40">`, "text"])
      expect(cell(`${lead}${link}<div>more</div>`)).not.toContain("height:21px");
    expect(cell(`${link}<div>more</div>`)).toContain("height:21px");
  });

  test("a left table paints its vertical margin as row height", () => {
    const out = word(`<table id="t" style="margin:4px 0 18px"><tr><td id="c" style="padding:9px">x</td></tr></table>`);
    expect(tag(out, 'id="c"')).toMatch(/padding-bottom:\s*27px/);
    expect(tag(out, 'id="c"')).toMatch(/padding-top:\s*13px/);
    expect(tag(out, 'id="t"')).not.toMatch(/margin-(?:top|bottom)/);
  });

  test("an empty paragraph adds nothing, margins included", () => {
    // Local Outlook 2026-11-04: run gjAruZbzWbTa's `<p style="margin-bottom:38px"> </p>`
    // under its button left no gap; the sim drew 38px.
    const out = word(`<p id="e" style="margin-bottom:38px"> </p><p id="n" style="margin-bottom:20px">&nbsp;</p>`);
    expect(out).not.toContain('id="e"');
    expect(out).toContain('id="n"');
  });

  test("a 1px image outside any cell adds no line", () => {
    // Local Outlook 2026-11-03: a body-level 1x1 pixel added ~0 height. Run
    // qCRl2f88rRPV's tracking pixel sat the sim's email 16px lower than real.
    const out = word(`<img id="p" src="x.gif" width="1" height="1" style="display:none!important"><table><tr><td><img id="q" src="y.gif" width="1" height="1"></td></tr></table>`);
    expect(tag(out, 'id="p"')).toMatch(/display:\s*block/);
    expect(tag(out, 'id="q"')).not.toMatch(/display:\s*block/);
  });

  test("a table's vertical margin goes to each row of bare text, and no other", () => {
    // Local Outlook 2026-11-04: in a margin-bottom:30px table only the bare-text
    // row grew 30px; rows holding a <p>, a <div>, a table or &nbsp; did not, and
    // nothing went under the table. Three bare-text rows grew 48px each. Run
    // gjAruZbzWbTa's heading row took its table's 48px; its list rows did not.
    const rows = (cells: string[]) => cells.map((c, i) => `<tr><td id="r${i}">${c}</td></tr>`).join("");
    const out = word(`<table style="margin-top:28px;margin-bottom:30px">${rows(["text", "<p>p</p>", "<div>d</div>", "<table><tr><td>n</td></tr></table>", "&nbsp;", "more <b>text</b>"])}</table>`);
    for (const i of [0, 5]) {
      expect(tag(out, `id="r${i}"`)).toMatch(/padding-bottom:\s*30px/);
      expect(tag(out, `id="r${i}"`)).toMatch(/padding-top:\s*28px/);
    }
    for (const i of [1, 2, 3, 4]) expect(tag(out, `id="r${i}"`)).not.toMatch(/padding/);
  });

  test("a bare-text cell's own margin replaces its table's, and counts without one", () => {
    // Local Outlook 2026-11-04 (15px text in a margin:28px/30px table): class
    // margin 48/48 drew 111px, inline margin-top:48px 93, margin-top:0 45; with
    // no table margin the class drew 111 and a <p> inside it 15. Run
    // gjAruZbzWbTa's heading class (48/48) beat its table's 28px top.
    const head = `<style>.h{margin-top:48px;margin-bottom:48px}</style>`;
    const out = word(
      `<table style="margin-top:28px;margin-bottom:30px"><tr><td id="a" class="h">x</td></tr></table>` +
        `<table style="margin-top:28px;margin-bottom:30px"><tr><td id="b" style="margin-top:0">x</td></tr></table>` +
        `<table><tr><td id="c" class="h">x</td></tr></table>` +
        `<table><tr><td id="d" class="h"><p>x</p></td></tr></table>`,
      head,
    );
    expect(tag(out, 'id="a"')).toMatch(/padding-top:\s*48px/);
    expect(tag(out, 'id="a"')).toMatch(/padding-bottom:\s*48px/);
    expect(tag(out, 'id="b"')).not.toMatch(/padding-top/);
    expect(tag(out, 'id="b"')).toMatch(/padding-bottom:\s*30px/);
    expect(tag(out, 'id="c"')).toMatch(/padding-top:\s*48px/);
    expect(tag(out, 'id="d"')).not.toMatch(/padding/);
  });

  test("a larger span keeps a px-spaced paragraph's line height", () => {
    // Local Outlook 2026-11-04, run qCRl2f88rRPV: 18px spans in a 14px
    // paragraph with mso-line-height-alt:25.2px spaced 25px apart; the browser
    // stacked the 14px strut and the span and spaced them 27.
    const out = word(
      `<div style="font-size:14px;line-height:1.4"><p style="line-height:inherit;mso-line-height-alt:25.2px"><span id="s" style="font-size:18px;line-height:40px">x</span></p></div>` +
        `<p style="font-size:14px;line-height:1.4"><span id="u" style="font-size:18px">x</span></p>` +
        `<p style="font-size:14px;line-height:25px;mso-line-height-rule:exactly"><span id="e" style="font-size:18px">x</span></p>`,
    );
    expect(tag(out, 'id="s"')).toMatch(/line-height:\s*normal/);
    // Unitless: the runs set the line (next test), so the span is normal too.
    expect(tag(out, 'id="u"')).toMatch(/line-height:\s*normal/);
    expect(tag(out, 'id="e"')).not.toMatch(/line-height/);
  });

  test("without a px line-height, each line is as tall as its runs (VQs6 + local Outlook, 2026-11-05)", () => {
    // 12px spans spaced 14.4px apart in a 16px or 30px block, a unitless 1.5
    // or none; the block's own size added nothing, not even on its last line.
    for (const block of ["font-size:16px;line-height:1.5", "font-size:16px", "font-size:30px;line-height:normal"]) {
      const out = word(`<table><tr><td><p id="p" style="margin:0;${block}"><span id="s" style="font-size:12px">A<br>B</span><span>C</span></p></td></tr></table>`);
      expect(tag(out, 'id="p"')).toMatch(/line-height:\s*0(?![.\d])/);
      expect(tag(out, 'id="s"')).toMatch(/line-height:\s*normal/);
    }
    // A px line-height spaces by itself; text or a <br> straight in the block keeps its strut.
    for (const html of [
      `<p id="p" style="font-size:16px;line-height:24px"><span style="font-size:12px">A</span></p>`,
      `<p id="p" style="font-size:16px;mso-line-height-alt:24px"><span style="font-size:12px">A</span></p>`,
      `<p id="p" style="font-size:16px">A <span style="font-size:12px">B</span></p>`,
      `<p id="p" style="font-size:16px"><span style="font-size:12px">A</span><br><span style="font-size:12px">B</span></p>`,
      // A link keeps the block's line: a 14px link in a 16px Arial cell stood 18.4px,
      // a 14px span 16.8px (local Outlook, 2026-11-05; 9OIC mailto cells, vVjS button).
      `<p id="p" style="font-size:16px"><a href="#" style="font-size:14px">A</a></p>`,
      `<p id="p" style="font-size:16px"><span style="font-size:12px"><a href="#">A</a></span></p>`,
      // Image lines were not measured (8kZz regressed): left alone.
      `<p id="p" style="font-size:16px"><a href="#"><img src="x.png" width="20" height="20"></a></p>`,
    ])
      expect(tag(word(html), 'id="p"')).not.toMatch(/line-height:\s*0(?![.\d])/);
  });

  test("a px line's extra leading goes above the text", () => {
    // Local Outlook 2026-11-04, 18px Arial: the gap under the glyphs stayed
    // 4px at line-height 25, 40 and 60, where the browser split the leading;
    // with `exactly` about 0.3 of it moved down. Text right in a cell moved
    // alike. Run qCRl2f88rRPV's text sat 2-5px lower than the simulation.
    const out = word(
      `<div style="font-size:18px;line-height:40px"><p id="a">x</p></div>` +
        `<p id="b" style="font-size:14px;line-height:24px">x <span style="font-size:18px">y</span></p>` +
        `<p id="c" style="font-size:18px;line-height:60px;mso-line-height-rule:exactly">x</p>` +
        `<p id="d" style="font-size:18px;line-height:1.5">x</p>` +
        `<div id="f" style="font-size:18px;line-height:40px"><p>x</p></div>` +
        `<table><tr><td id="g" style="font-size:18px;line-height:40px">x</td></tr></table>` +
        `<div style="font-family:Arial"><p id="h" style="font:18px Arial;line-height:40px">x</p></div>`,
    );
    const shift = (id: string) => new RegExp(String.raw`id="${id}"[^>]*><span style="position:\s*relative;\s*top:\s*([\d.]+)px`).exec(out)?.[1];
    const bottom = (id: string) => new RegExp(String.raw`id="${id}"[^>]*><span style="vertical-align:bottom;line-height:normal"`).test(out);
    for (const id of ["a", "b", "g", "h"]) expect(bottom(id)).toBe(true);
    expect(shift("c")).toBe("11.8");
    for (const id of ["d", "f"]) expect(bottom(id) || shift(id) !== undefined).toBe(false);
  });

  test("a block's own background skips its first line's extra leading", () => {
    // Local Outlook 2026-11-04: a <p> and a <div> at 18px/40px painted their
    // background from 19.3px down, all lines below included; with `exactly`
    // the whole box, as a cell's own background always does.
    const out = word(
      `<p id="a" style="font-size:18px;line-height:40px;background-color:#99ccff">x</p>` +
        `<p id="b" style="font-size:18px;line-height:40px;mso-line-height-rule:exactly;background-color:#99ccff">x</p>` +
        `<table><tr><td id="c" style="font-size:18px;line-height:40px;background-color:#99ccff">x</td></tr></table>`,
    );
    expect(tag(out, 'id="a"')).toMatch(/linear-gradient\(transparent 19\.3px,\s*#99ccff 19\.3px\)/);
    expect(tag(out, 'id="a"')).not.toMatch(/background-color/);
    expect(tag(out, 'id="b"')).toMatch(/background-color:\s*#99ccff/);
    expect(tag(out, 'id="c"')).toMatch(/background-color:\s*#99ccff/);
  });

  test("stylesheet line-heights and sizes count as inline ones do", () => {
    // Local Outlook 2026-11-04: class rules for font-size, line-height,
    // mso-line-height-rule and background drew exactly as the inline probe.
    const head =
      `<style>.l40{font-size:18px;line-height:40px}.x60{font-size:18px;line-height:60px;mso-line-height-rule:exactly}` +
      `td.cell{font-size:18px;line-height:40px}.bg{background-color:#99ccff}.alt{font-size:14px;mso-line-height-alt:25.2px}</style>`;
    const out = word(
      `<p id="a" class="l40">x</p><p id="b" class="x60">x</p>` +
        `<table><tr><td id="c" class="cell">x</td></tr></table>` +
        `<p id="d" class="l40 bg">x</p>` +
        `<p id="e" class="alt">x <span id="s" style="font-size:18px">y</span></p>`,
      head,
    );
    const shift = (id: string) => new RegExp(String.raw`id="${id}"[^>]*><span style="position:\s*relative;\s*top:\s*([\d.]+)px`).exec(out)?.[1];
    const bottom = (id: string) => new RegExp(String.raw`id="${id}"[^>]*><span style="vertical-align:bottom;line-height:normal"`).test(out);
    expect(bottom("a")).toBe(true);
    expect(shift("b")).toBe("11.8");
    expect(bottom("c")).toBe(true);
    expect(tag(out, 'id="d"')).toMatch(/linear-gradient\(transparent 19\.3px,\s*#99ccff 19\.3px\)/);
    expect(tag(out, 'id="s"')).toMatch(/line-height:\s*normal/);
    expect(bottom("e")).toBe(true);
  });

  test("a span sized by a class keeps a px-spaced paragraph's line height", () => {
    // The class-sized twin of qCRl2f88rRPV's 18px spans: Word spaces by the
    // paragraph alike (local Outlook, 2026-11-04).
    const out = word(
      `<p style="font-size:14px;line-height:25.2px"><span id="s" class="big">x</span></p>` +
        `<p style="font-size:14px;line-height:1.4"><span id="u" class="big">x</span></p>`,
      `<style>.big{font-size:18px}</style>`,
    );
    expect(tag(out, 'id="s"')).toMatch(/line-height:\s*normal/);
    expect(tag(out, 'id="u"')).toMatch(/line-height:\s*normal/);
  });

  test("an Arial Black line grows to its own single spacing, 1.41 (kV0j real capture, 2026-11-05)", () => {
    // 56px Arial Black at line-height:58px sat 80px apart; its win metrics give 1.41.
    const out = word(`<h1 id="h" style="margin:0;font-family:Arial Black, Arial, sans-serif;font-size:56px;line-height:58px">A<br>B</h1>`);
    expect(tag(out, 'id="h"')).toMatch(/line-height:\s*79px/);
    // Plain Arial keeps 1.15: 56px grows to 64.
    expect(tag(word(`<h1 id="h" style="margin:0;font-family:Arial;font-size:56px;line-height:58px">A</h1>`), 'id="h"')).toMatch(/line-height:\s*64px/);
  });

  test("a Gill Sans line grows to Word's VDMX height under a px line-height", () => {
    // Gill Sans MT's VDMX gives Word 23px for 16px text: run gjAruZbzWbTa's
    // 16px/22px class lines sat 23.25px apart on the real capture (2026-11-04).
    const head = `<style>.body{font-family:'Gill Sans', 'Gill Sans MT', Arial;font-size:16px;line-height:22px}</style>`;
    const out = word(
      `<p id="a" class="body">x</p>` +
        `<p id="b" style="font-family:'Gill Sans MT';font-size:16px;line-height:20px">x</p>` +
        `<p id="c" style="font-family:Arial;font-size:16px;line-height:22px">x</p>` +
        `<p id="d" style="font-family:'Gill Sans MT';font-size:16px;line-height:30px">x</p>`,
      head,
    );
    expect(tag(out, 'id="a"')).toMatch(/line-height:\s*23px/);
    expect(tag(out, 'id="b"')).toMatch(/line-height:\s*23px/);
    expect(tag(out, 'id="c"')).not.toMatch(/line-height:\s*23/);
    expect(tag(out, 'id="d"')).toMatch(/line-height:\s*30px/);
  });

  // Real capture of run gjAruZbzWbTa (96 DPI): 18px spans in its 16px/22px Gill
  // paragraph sat 22px apart, the rounded-up win height, not the VDMX's 27; its
  // plain 16px text grew to 23. Only the block's own size takes the VDMX.
  test("a larger Gill run inside a block takes the unhinted height, not the VDMX", () => {
    const head = `<style>.b{font-family:'Gill Sans', 'Gill Sans MT', Arial;font-size:16px;line-height:22px}</style>`;
    const out = word(`<p id="a" class="b"><span id="s" style="font-size:18px">x</span><span id="t" style="font-size:14px">y</span></p><p id="b" class="b">x</p>`, head);
    expect(tag(out, 'id="a"')).not.toMatch(/line-height:\s*27px/);
    expect(tag(out, 'id="s"')).toMatch(/font-family:\s*'Gill Sans MT Large'/);
    expect(tag(out, 'id="t"')).not.toMatch(/Large/);
    expect(tag(out, 'id="b"')).toMatch(/line-height:\s*23px/);
  });

  test("Gill Sans above 22px takes its unhinted height and the large stand-in", () => {
    // Word lays Gill Sans MT out by its VDMX up to 22px (the font's first gasp
    // range) and by ceil(0.9292 s) + ceil(0.2305 s) above: local Outlook drew
    // 35px lines 42px apart, and run gjAruZbzWbTa's 28px heading sat in its
    // 36px line (2026-11-04).
    const head = `<style>.h{font-family:'Gill Sans', 'Gill Sans MT', Arial;font-size:28px;line-height:30px}</style>`;
    const out = word(
      `<p id="a" class="h">x</p>` +
        `<p id="b" style="font-family:'Gill Sans MT';font-size:35px">x</p>` +
        `<p id="c" style="font-family:'Gill Sans MT';font-size:16px">x</p>` +
        `<div style="font-family:'Gill Sans', Arial;font-size:16px"><span id="d" style="font-size:30px">x</span></div>`,
      head,
    );
    expect(tag(out, 'id="a"')).toMatch(/line-height:\s*34px/);
    for (const id of ["a", "b", "d"]) expect(tag(out, `id="${id}"`)).toMatch(/font-family:\s*'Gill Sans MT Large'/);
    expect(tag(out, 'id="c"')).not.toMatch(/Large/);
    const back = word(`<div style="font-family:'Gill Sans', Arial;font-size:30px">x<p id="e" style="font-size:16px">y</p></div>`);
    expect(tag(back, 'id="e"')).toMatch(/font-family: 'Gill Sans', Arial/);
  });

  test("a row's cells share its largest top and bottom padding", () => {
    // Local Outlook 2026-11-04: next to an empty cell with padding-top 20 (40)
    // the other cell's text dropped 20 (40) even at vertical-align:top; with
    // 20 and 8, both texts started at 20. Run gjAruZbzWbTa's first bullet.
    const out = word(
      `<table><tr><td id="a" style="padding-top:20px"> </td><td id="b" style="padding-top:8px;padding-bottom:4px">x</td><td id="c">y</td></tr></table>` +
        `<table><tr><td id="d">x</td></tr></table>`,
    );
    for (const id of ["a", "b", "c"]) {
      expect(tag(out, `id="${id}"`)).toMatch(/padding-top:\s*20px/);
      expect(tag(out, `id="${id}"`)).toMatch(/padding-bottom:\s*4px/);
    }
    expect(tag(out, 'id="d"')).not.toMatch(/padding/);
  });

  test("a para-border-div table is a dotted, centred Word frame", () => {
    const out = tag(word(`<table id="t" width="100%" style="max-width:650px;mso-element:para-border-div;mso-element-frame-width:650px"><tr><td>x</td></tr></table>`), 'id="t"');
    expect(out).toContain("dotted");
    expect(out).toMatch(/width:\s*667px/);
    expect(out).not.toContain("max-width");
  });

  test("a zero-width solid table border is a hairline", () => {
    expect(tag(word(`<table id="t" style="border:0px solid #cccccc"><tr><td>x</td></tr></table>`), 'id="t"')).toMatch(/border:\s*1px solid/);
  });

  test("a hidden cell keeps its padding and loses its content", () => {
    const out = word(`<table><tr><td id="t" style="display:none;padding:20px 10px 10px"><div>gone</div></td></tr></table>`);
    expect(out).not.toContain("gone");
    expect(tag(out, 'id="t"')).toMatch(/padding:\s*20px 10px 10px/);
    expect(tag(out, 'id="t"')).toContain("table-cell");
  });
});
