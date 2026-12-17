import { describe, expect, it, mock, beforeEach } from "bun:test";
import { checkDeliverability } from "../deliverability-checker";
import type { DnsResolver } from "../deliverability-checker";

// Build a mock DNS resolver via dependency injection (more reliable than mock.module for built-ins)
function createMockResolver() {
  const resolveMx = mock((_domain: string) =>
    Promise.resolve([{ priority: 10, exchange: "mx.example.com" }]),
  );

  const resolveTxt = mock((domain: string) => {
    if (domain === "example.com") {
      return Promise.resolve([["v=spf1 include:_spf.google.com -all"]]);
    }
    if (domain === "_dmarc.example.com") {
      return Promise.resolve([["v=DMARC1; p=reject; rua=mailto:dmarc@example.com"]]);
    }
    if (domain === "google._domainkey.example.com") {
      return Promise.resolve([["v=DKIM1; k=rsa; p=MIGfMA0G..."]]);
    }
    if (domain === "default._bimi.example.com") {
      return Promise.resolve([["v=BIMI1; l=https://example.com/logo.svg"]]);
    }
    // All other subdomains return ENOTFOUND
    const err = new Error("queryTxt ENOTFOUND") as NodeJS.ErrnoException;
    err.code = "ENOTFOUND";
    return Promise.reject(err);
  });

  return { resolveMx, resolveTxt } as unknown as DnsResolver & {
    resolveMx: ReturnType<typeof mock>;
    resolveTxt: ReturnType<typeof mock>;
  };
}

describe("checkDeliverability", () => {
  let resolver: ReturnType<typeof createMockResolver>;

  beforeEach(() => {
    resolver = createMockResolver();
  });

  it("returns all 5 checks for a valid domain", async () => {
    const report = await checkDeliverability("example.com", { _resolver: resolver });

    expect(report.domain).toBe("example.com");
    expect(report.checks).toHaveLength(5);

    const checkNames = report.checks.map((c) => c.name);
    expect(checkNames).toContain("mx");
    expect(checkNames).toContain("spf");
    expect(checkNames).toContain("dkim");
    expect(checkNames).toContain("dmarc");
    expect(checkNames).toContain("bimi");
  });

  it("score is between 0 and 100", async () => {
    const report = await checkDeliverability("example.com", { _resolver: resolver });
    expect(report.score).toBeGreaterThanOrEqual(0);
    expect(report.score).toBeLessThanOrEqual(100);
  });

  it("handles invalid domain", async () => {
    const report = await checkDeliverability("notadomain", { _resolver: resolver });
    expect(report.score).toBe(0);
    expect(report.issues).toHaveLength(1);
    expect(report.issues[0].rule).toBe("invalid-domain");
    expect(report.dkim2?.status).toBe("not-evaluated");
  });

  it("normalizes domain input (strips protocol/path)", async () => {
    const report = await checkDeliverability("https://example.com/path", { _resolver: resolver });
    expect(report.domain).toBe("example.com");
  });

  it("reports issues for failed checks", async () => {
    // Mock MX failure
    resolver.resolveMx.mockImplementationOnce(() => {
      const err = new Error("ENOTFOUND") as NodeJS.ErrnoException;
      err.code = "ENOTFOUND";
      return Promise.reject(err);
    });

    const report = await checkDeliverability("example.com", { _resolver: resolver });
    const mxCheck = report.checks.find((c) => c.name === "mx");
    expect(mxCheck?.status).toBe("fail");
  });

  it("passes all checks with full DNS configuration", async () => {
    const report = await checkDeliverability("example.com", { _resolver: resolver });

    const mx = report.checks.find((c) => c.name === "mx");
    const spf = report.checks.find((c) => c.name === "spf");
    const dmarc = report.checks.find((c) => c.name === "dmarc");
    const dkim = report.checks.find((c) => c.name === "dkim");
    const bimi = report.checks.find((c) => c.name === "bimi");

    expect(mx?.status).toBe("pass");
    expect(spf?.status).toBe("pass");
    expect(dmarc?.status).toBe("pass");
    expect(dkim?.status).toBe("pass");
    expect(bimi?.status).toBe("pass");
  });

  it("recognizes the SMTP implicit-MX fallback when no MX records exist", async () => {
    resolver.resolveMx.mockImplementationOnce(() => Promise.resolve([]) as never);
    resolver.resolve4 = (() => Promise.resolve(["192.0.2.10"])) as never;
    resolver.resolve6 = (() => Promise.reject(Object.assign(new Error("no AAAA"), { code: "ENODATA" }))) as never;

    const report = await checkDeliverability("example.com", { _resolver: resolver });
    const mx = report.checks.find((check) => check.name === "mx");

    expect(mx?.status).toBe("pass");
    expect(mx?.message).toContain("implicit MX");
  });

  it("does not claim an MX lookup failure proves the domain cannot receive mail", async () => {
    resolver.resolveMx.mockImplementationOnce(() => Promise.reject(Object.assign(new Error("SERVFAIL"), { code: "ESERVFAIL" })) as never);

    const report = await checkDeliverability("example.com", { _resolver: resolver });
    const mx = report.checks.find((check) => check.name === "mx");

    expect(mx?.status).toBe("skip");
    expect(mx?.message).toContain("unknown");
  });

  it("treats Null MX as an explicit statement that the domain does not receive mail", async () => {
    resolver.resolveMx.mockImplementationOnce(() => Promise.resolve([{ priority: 0, exchange: "." }]) as never);

    const report = await checkDeliverability("example.com", { _resolver: resolver });
    const mx = report.checks.find((check) => check.name === "mx");

    expect(mx?.status).toBe("fail");
    expect(mx?.message).toContain("Null MX");
  });

  it("warns when a Null MX entry is mixed with other MX records", async () => {
    resolver.resolveMx.mockImplementationOnce(() => Promise.resolve([
      { priority: 0, exchange: "." },
      { priority: 10, exchange: "mx.example.com" },
    ]) as never);

    const report = await checkDeliverability("example.com", { _resolver: resolver });
    const mx = report.checks.find((check) => check.name === "mx");

    expect(mx?.status).toBe("warn");
    expect(mx?.message).toContain("invalid Null MX");
  });

  it("parses SPF all as a complete mechanism rather than a substring", async () => {
    resolver.resolveTxt.mockImplementationOnce((domain: string) => {
      if (domain === "example.com") return Promise.resolve([["v=spf1 include:sender+all.example -all"]]);
      return Promise.reject(Object.assign(new Error("not found"), { code: "ENODATA" }));
    });

    const report = await checkDeliverability("example.com", { _resolver: resolver });
    const spf = report.checks.find((check) => check.name === "spf");

    expect(spf?.status).toBe("pass");
    expect(spf?.message).toContain("returns fail");
  });

  it("flags multiple SPF records as PermError", async () => {
    resolver.resolveTxt.mockImplementationOnce((domain: string) => {
      if (domain === "example.com") return Promise.resolve([["v=spf1 -all"], ["v=spf1 ~all"]]);
      return Promise.reject(Object.assign(new Error("not found"), { code: "ENODATA" }));
    });

    const report = await checkDeliverability("example.com", { _resolver: resolver });
    const spf = report.checks.find((check) => check.name === "spf");

    expect(spf?.status).toBe("fail");
    expect(spf?.message).toContain("PermError");
  });

  it("does not treat an unknown DMARC policy as an enforced pass", async () => {
    resolver.resolveTxt.mockImplementation((domain: string) => {
      if (domain === "_dmarc.example.com") return Promise.resolve([["v=DMARC1; p=quarantine-ish"]]);
      return Promise.reject(Object.assign(new Error("not found"), { code: "ENODATA" }));
    });

    const report = await checkDeliverability("example.com", { _resolver: resolver });
    const dmarc = report.checks.find((check) => check.name === "dmarc");

    expect(dmarc?.status).toBe("warn");
    expect(dmarc?.message).toContain("no valid p=");
  });

  it("does not call an empty DKIM p= value a usable key", async () => {
    resolver.resolveTxt.mockImplementation((domain: string) => {
      if (domain === "google._domainkey.example.com") return Promise.resolve([["v=DKIM1; k=rsa; p="]]);
      if (domain === "example.com") return Promise.resolve([["v=spf1 -all"]]);
      if (domain === "_dmarc.example.com") return Promise.resolve([["v=DMARC1; p=reject"]]);
      if (domain === "default._bimi.example.com") return Promise.resolve([["v=BIMI1; l=https://example.com/logo.svg"]]);
      return Promise.reject(Object.assign(new Error("not found"), { code: "ENODATA" }));
    });

    const report = await checkDeliverability("example.com", { _resolver: resolver });
    const dkim = report.checks.find((check) => check.name === "dkim");

    expect(dkim?.status).toBe("warn");
    expect(dkim?.message).toContain("revoked DKIM public key");
  });

  it("does not call a DMARC test-mode policy enforced", async () => {
    resolver.resolveTxt.mockImplementation((domain: string) => {
      if (domain === "_dmarc.example.com") return Promise.resolve([["v=DMARC1; p=reject; t=y"]]);
      return Promise.reject(Object.assign(new Error("not found"), { code: "ENODATA" }));
    });

    const report = await checkDeliverability("example.com", { _resolver: resolver });
    const dmarc = report.checks.find((check) => check.name === "dmarc");

    expect(dmarc?.status).toBe("warn");
    expect(dmarc?.message).toContain("t=y test mode");
  });

  it("reports DKIM2 draft status without evaluating or scoring it", async () => {
    const report = await checkDeliverability("example.com", { _resolver: resolver });

    expect(report.dkim2?.status).toBe("not-evaluated");
    expect(report.dkim2?.signatureDraft).toBe("draft-ietf-dkim-dkim2-spec-09");
    expect(report.dkim2?.dnsDraft).toBe("draft-ietf-dkim-dkim2-dns-03");
    expect(report.checks).toHaveLength(5);
    expect(report.score).toBe(100);
  });
});
