import { describe, expect, it } from "bun:test";
import { analyzeEmail, transformForClient } from "../index";

// Real Yahoo Mail web, 2026-10-28 (run fTG7mRVMqloE): an inline font-family
// naming a quoted font fell back to Yahoo's font; unquoted and <style> held.
const quoted = `<div style="font-family:'Courier New',Courier,monospace;">--region</div>`;
const unquoted = `<div style="font-family:Courier New,Courier,monospace;">--region</div>`;
const inStyle = `<style>.m{font-family:'Courier New',monospace}</style><div class="m">--region</div>`;

const yahooFont = (html: string) =>
  analyzeEmail(html).filter((w) => w.client === "yahoo-mail" && w.property === "font-family");

describe("Yahoo Mail web drops inline font stacks with quoted names", () => {
  it("warns for Yahoo only, and strips it in the Yahoo preview", () => {
    expect(yahooFont(quoted)).toHaveLength(1);
    expect(
      analyzeEmail(quoted).some((w) => w.client === "gmail-web" && w.property === "font-family"),
    ).toBe(false);
    expect(transformForClient(quoted, "yahoo-mail").html).not.toMatch(/font-family/);
    expect(transformForClient(quoted, "gmail-web").html).toMatch(/Courier New/);
  });

  it("keeps unquoted names and <style> classes", () => {
    expect(yahooFont(unquoted)).toHaveLength(0);
    expect(yahooFont(inStyle)).toHaveLength(0);
    expect(transformForClient(unquoted, "yahoo-mail").html).toMatch(/font-family:\s*Courier New/);
  });
});

// Real Yahoo Mail on Android, 2026-12-30 (4 captures of two emails): the same
// drop, and the text falls to Roboto.
describe("Yahoo Mail on Android drops them too", () => {
  const android = (html: string) =>
    analyzeEmail(html).filter((w) => w.client === "yahoo-mail-android" && w.property === "font-family");
  const stack = (value: string) => `<p style="font-family:${value}">Hi</p>`;

  it("warns, and names the font the reader gets", () => {
    const [warning, ...more] = android(quoted);
    expect(more).toHaveLength(0);
    expect(warning.severity).toBe("warning");
    expect(warning.message).toContain("Yahoo Mail Android drops");
    expect(warning.message).toContain("Roboto");
  });

  it("is cleared by unquoted names and by a <style> class", () => {
    expect(android(unquoted)).toHaveLength(0);
    expect(android(inStyle)).toHaveLength(0);
  });

  it("stays silent when the phone draws the stack in Roboto anyway", () => {
    for (const same of [
      "'Open Sans',Arial,sans-serif",
      "'Helvetica Neue',Helvetica,sans-serif",
      "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif",
      "'Anton',Impact,'Arial Narrow',Verdana",
      "'Segoe UI',system-ui",
    ]) expect(android(stack(same)), same).toHaveLength(0);
  });

  it("warns when the phone has another font for it", () => {
    for (const other of ["'Lora',Georgia,serif", "Consolas,Menlo,'Courier New',monospace", "'Times New Roman',Times,serif"])
      expect(android(stack(other)), other).toHaveLength(1);
  });

  it("judges each Yahoo by its own fonts", () => {
    // On a computer Segoe UI would have been drawn; a phone never had it.
    const segoe = stack("'Segoe UI',Arial,sans-serif");
    expect(yahooFont(segoe)).toHaveLength(1);
    expect(android(segoe)).toHaveLength(0);
  });

  it("looks at the stack the text inherits once its own is dropped", () => {
    const inside = (outer: string) => `<div style="font-family:${outer}">${stack("'Open Sans',Arial")}</div>`;
    expect(android(inside("Arial"))).toHaveLength(0);
    expect(android(inside("Georgia"))).toHaveLength(1);
  });
});

// Our welcome email's code block, quoted stacks and all, drew in monospace on
// real Yahoo web and Android (2026-12-23): the browser gives <code> that font.
describe("text in <code> or <pre> keeps a monospace font", () => {
  const either = (html: string) =>
    analyzeEmail(html).filter((w) => w.client.startsWith("yahoo-mail") && w.property === "font-family").map((w) => w.client);
  const mono = "font-family:'SF Mono',Consolas,monospace";
  const both = ["yahoo-mail", "yahoo-mail-android"];

  it("is silent on the element and on what it holds", () => {
    expect(either(`<code style="${mono}">a</code>`)).toEqual([]);
    expect(either(`<code style="${mono}"><table><tr><td style="${mono}">a</td></tr></table></code>`)).toEqual([]);
    expect(either(`<div style="font-family:monospace"><span style="${mono}">a</span></div>`)).toEqual([]);
  });

  it("still warns where nothing brings monospace back", () => {
    expect(either(`<p style="${mono}">a</p>`)).toEqual(both);
    expect(either(`<code><p style="font-family:Arial"><span style="${mono}">a</span></p></code>`)).toEqual(both);
  });

  it("still warns when <code> was given another font", () => {
    expect(either(`<code style="font-family:'Lora',Georgia">a</code>`)).toEqual(both);
    expect(either(`<code style="font-family:'Open Sans',Arial">a</code>`)).toEqual(both);
  });
});
