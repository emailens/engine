/**
 * DNS-based email deliverability checker.
 *
 * Validates SPF, DKIM, DMARC, MX, and BIMI records for a domain
 * using node:dns/promises. No external dependencies.
 */

import { promises as defaultDns } from "node:dns";
import type { DeliverabilityCheck, DeliverabilityReport, DeliverabilityIssue } from "./types";

/** DNS resolver interface: injectable for testing. */
export interface DnsResolver {
  resolveMx: typeof defaultDns.resolveMx;
  resolveTxt: typeof defaultDns.resolveTxt;
  resolve4?: typeof defaultDns.resolve4;
  resolve6?: typeof defaultDns.resolve6;
}

interface TxtLookup {
  records: string[];
  unavailable: boolean;
}

/** Common DKIM selectors to probe (we can't know the real selector). */
const DKIM_SELECTORS = [
  "google", "selector1", "selector2", "default", "dkim",
  "k1", "k2", "k3", "mail", "s1", "s2",
  "mandrill", "pm", "protonmail", "smtp",
];

const DNS_TIMEOUT_MS = 5_000;

/**
 * Race a DNS call against a timeout. Node's DNS API has no signal support,
 * so we use Promise.race; the underlying query may continue in the background
 * but we stop waiting.
 */
async function withTimeout<T>(
  fn: () => Promise<T>,
  timeoutMs = DNS_TIMEOUT_MS,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err = Object.assign(new Error(`DNS timeout after ${timeoutMs}ms`), { code: "ABORT_ERR" });
      reject(err);
    }, timeoutMs);
  });
  try {
    return await Promise.race([fn(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Keep DNS absence distinct from transient lookup failures. */
async function resolveTxtSafe(domain: string, dns: DnsResolver): Promise<TxtLookup> {
  try {
    const records = await withTimeout(() => dns.resolveTxt(domain));
    return { records: records.map((chunks) => chunks.join("")), unavailable: false };
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOTFOUND" || code === "ENODATA") {
      return { records: [], unavailable: false };
    }
    return { records: [], unavailable: true };
  }
}

function dnsCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

function isDnsUnavailable(error: unknown): boolean {
  return ["ETIMEOUT", "ABORT_ERR", "ESERVFAIL", "ECONNREFUSED", "EAI_AGAIN", "ECANCELLED", "ENOTFOUND"].includes(
    dnsCode(error) ?? "",
  );
}

// ── Individual checks ────────────────────────────────────────────────────────

async function checkMX(domain: string, dns: DnsResolver): Promise<DeliverabilityCheck> {
  try {
    const records = await withTimeout(() => dns.resolveMx(domain));
    const nullMxRecords = records.filter((record) => record.exchange === ".");
    if (records.length === 1 && records[0].priority === 0 && nullMxRecords.length === 1) {
      return {
        name: "mx",
        status: "fail",
        message: "This domain publishes Null MX to declare that it does not accept email.",
        detail: "RFC 7505 Null MX is an explicit statement that the domain does not receive mail.",
      };
    }
    if (nullMxRecords.length > 0) {
      return {
        name: "mx",
        status: "warn",
        message: "An invalid Null MX entry is mixed with other MX records.",
        detail: "A Null MX must be the sole MX record with preference 0. This checker cannot infer the intended mail route from an invalid combination.",
      };
    }
    if (records.length === 0) return checkImplicitMX(domain, dns);
    const sorted = records.sort((a, b) => a.priority - b.priority);
    return {
      name: "mx",
      status: "pass",
      message: `${records.length} MX record(s) found.`,
      detail: sorted.map((r) => `${r.priority} ${r.exchange}`).join(", "),
    };
  } catch (err: unknown) {
    const code = dnsCode(err);
    if (code === "ENODATA") return checkImplicitMX(domain, dns);
    if (code === "ENOTFOUND") {
      return {
        name: "mx",
        status: "fail",
        message: "The domain name does not resolve in DNS, so no mail route could be found.",
      };
    }
    return {
      name: "mx",
      status: "skip",
      message: "The MX lookup could not be completed; mail routing is unknown.",
      detail: `DNS lookup error: ${(err as Error).message}`,
    };
  }
}

async function checkImplicitMX(domain: string, dns: DnsResolver): Promise<DeliverabilityCheck> {
  if (!dns.resolve4 && !dns.resolve6) {
    return {
      name: "mx",
      status: "skip",
      message: "No MX record was returned; this resolver cannot check the SMTP implicit-MX fallback.",
    };
  }
  const lookups = await Promise.allSettled([
    dns.resolve4 ? withTimeout(() => dns.resolve4!(domain)) : Promise.reject(Object.assign(new Error("A lookup unavailable"), { code: "ENODATA" })),
    dns.resolve6 ? withTimeout(() => dns.resolve6!(domain)) : Promise.reject(Object.assign(new Error("AAAA lookup unavailable"), { code: "ENODATA" })),
  ]);
  const addresses = lookups.flatMap((result) => result.status === "fulfilled" ? result.value : []);
  if (addresses.length > 0) {
    return {
      name: "mx",
      status: "pass",
      message: "No MX record was found; the domain has an address record that may be used as SMTP's implicit MX.",
      detail: "RFC 5321 allows the domain's address to act as an implicit MX when no MX records exist. This DNS check does not test SMTP connectivity.",
    };
  }
  const errors = lookups.filter((result): result is PromiseRejectedResult => result.status === "rejected");
  if (errors.some((result) => isDnsUnavailable(result.reason))) {
    return {
      name: "mx",
      status: "skip",
      message: "No MX record was found, but DNS could not confirm whether an implicit-MX address exists.",
    };
  }
  return {
    name: "mx",
    status: "fail",
    message: "No MX record or usable implicit-MX address was found.",
    detail: "This DNS check cannot verify SMTP service availability or connectivity.",
  };
}

async function checkSPF(domain: string, dns: DnsResolver): Promise<DeliverabilityCheck> {
  const lookup = await resolveTxtSafe(domain, dns);
  if (lookup.unavailable) {
    return { name: "spf", status: "skip", message: "The SPF lookup could not be completed; SPF status is unknown." };
  }
  const spfRecords = lookup.records.filter((r) => /^v=spf1(?:\s|$)/i.test(r));

  if (spfRecords.length === 0) {
    return {
      name: "spf",
      status: "warn",
      message: "No SPF record was found; SPF returns none for this domain.",
      detail: "Receivers may use DKIM, DMARC, and their own policies when handling mail. Add SPF only after identifying the services that send for this domain.",
    };
  }
  if (spfRecords.length > 1) {
    return {
      name: "spf",
      status: "fail",
      message: `Multiple SPF records were found (${spfRecords.length}); SPF evaluation returns PermError.`,
      detail: "RFC 7208 permits only one SPF record at an owner name. Merge the sender mechanisms into a single v=spf1 record.",
    };
  }
  const spfRecord = spfRecords[0];
  const terms = spfRecord.trim().split(/\s+/).slice(1);
  const terminalAll = terms.find((term) => /^[+?~-]?all$/i.test(term));

  if (terminalAll && /^(?:\+)?all$/i.test(terminalAll)) {
    const qualifier = terminalAll.startsWith("+") ? "+" : "";
    return {
      name: "spf",
      status: "fail",
      message: `SPF's ${terminalAll.toLowerCase()} mechanism returns pass for every IP that reaches it.`,
      record: spfRecord,
      detail: `The ${qualifier || "unqualified "}all mechanism always matches. Review the policy and the order of its mechanisms before changing it.`,
    };
  }

  if (!terminalAll) {
    return {
      name: "spf",
      status: "warn",
      message: "No all mechanism was found in the SPF record.",
      record: spfRecord,
      detail: "This checker reports the record shape; it does not evaluate SPF for a specific sending IP. Confirm all legitimate senders before choosing an all mechanism.",
    };
  }

  if (/^~all$/i.test(terminalAll)) {
    return {
      name: "spf",
      status: "warn",
      message: "SPF's first all mechanism returns softfail for unmatched IPs.",
      record: spfRecord,
      detail: "This DNS check cannot evaluate a specific sender or determine whether every legitimate sending service is listed.",
    };
  }

  if (/^\?all$/i.test(terminalAll)) {
    return {
      name: "spf",
      status: "warn",
      message: "SPF's first all mechanism returns neutral for unmatched IPs.",
      record: spfRecord,
      detail: "This DNS check cannot evaluate a specific sender or determine whether every legitimate sending service is listed.",
    };
  }

  return {
    name: "spf",
    status: "pass",
    message: "SPF's first all mechanism returns fail for unmatched IPs.",
    record: spfRecord,
    detail: "This DNS check does not evaluate include/redirect lookups or a specific sender's SPF result.",
  };
}

async function checkDKIM(domain: string, dns: DnsResolver): Promise<DeliverabilityCheck> {
  // Probe common selectors in parallel
  const results = await Promise.allSettled(
    DKIM_SELECTORS.map(async (selector) => {
      const { records, unavailable } = await resolveTxtSafe(`${selector}._domainkey.${domain}`, dns);
      if (unavailable) throw new Error("DNS lookup unavailable");
      const dkimRecord = records.find((r) => /(?:^|;)\s*p=/i.test(r));
      if (dkimRecord) {
        const publicKey = dkimRecord.split(";").map((tag) => tag.trim()).find((tag) => /^p=/i.test(tag));
        return { selector, record: dkimRecord, revoked: publicKey?.slice(2).trim() === "" };
      }
      return null;
    }),
  );

  const matches = results
    .filter((r): r is PromiseFulfilledResult<{ selector: string; record: string; revoked: boolean } | null> =>
      r.status === "fulfilled" && r.value !== null)
    .map((r) => r.value!);
  const unavailable = results.some((result) => result.status === "rejected");

  if (matches.length > 0) {
    const revoked = matches.filter((match) => match.revoked);
    const usable = matches.filter((match) => !match.revoked);
    return {
      name: "dkim",
      status: revoked.length > 0 ? "warn" : "pass",
      message: revoked.length > 0
        ? `A revoked DKIM public key was found for selector(s): ${revoked.map((match) => match.selector).join(", ")}.`
        : `DKIM public-key record(s) found for selector(s): ${usable.map((match) => match.selector).join(", ")}.`,
      record: revoked[0]?.record ?? matches[0].record,
      detail: [
        revoked.length > 0 ? "RFC 6376 defines an empty p= value as key revocation; signatures using that selector fail DKIM verification." : "Finding a public key does not confirm that any sent message uses this selector or has a valid signature.",
        unavailable ? "Some selector lookups failed, so the remaining selector set could not be fully checked." : "",
      ].filter(Boolean).join(" "),
    };
  }

  if (unavailable) {
    return {
      name: "dkim",
      status: "skip",
      message: "Some DKIM selector lookups could not be completed; DKIM status is unknown.",
      detail: "A DNS failure is not evidence that a selector or DKIM record is absent.",
    };
  }

  return {
    name: "dkim",
    status: "warn",
    message: `No DKIM records found for ${DKIM_SELECTORS.length} common selectors; DKIM may use a custom selector we didn't probe.`,
    detail: "This doesn't mean DKIM is missing; the actual selector may differ from the common ones we checked.",
  };
}

async function checkDMARC(domain: string, dns: DnsResolver): Promise<DeliverabilityCheck> {
  const lookup = await resolveTxtSafe(`_dmarc.${domain}`, dns);
  if (lookup.unavailable) {
    return { name: "dmarc", status: "skip", message: "The DMARC lookup could not be completed; policy status is unknown." };
  }
  const dmarcRecords = lookup.records.filter((r) => /^v=DMARC1(?:\s*;|$)/.test(r));

  if (dmarcRecords.length === 0) {
    return {
      name: "dmarc",
      status: "warn",
      message: "No DMARC policy record was found for this domain.",
      detail: "Receivers do not apply a DMARC policy for this domain based on this lookup; they may still use local handling policies. A DMARC record can request a policy and reporting.",
    };
  }
  if (dmarcRecords.length > 1) {
    return {
      name: "dmarc",
      status: "fail",
      message: `Multiple DMARC policy records were found (${dmarcRecords.length}).`,
      detail: "Publish at most one DMARC policy record at this DNS name.",
    };
  }
  const dmarcRecord = dmarcRecords[0];

  const tags = dmarcRecord.split(";").map((tag) => tag.trim());
  const policyTag = tags.find((tag) => /^p=/i.test(tag));
  const policy = policyTag?.slice(2).trim().toLowerCase();
  const testMode = tags.find((tag) => /^t=/i.test(tag))?.slice(2).trim().toLowerCase();
  if (!policy || !["none", "quarantine", "reject"].includes(policy)) {
    return {
      name: "dmarc",
      status: "warn",
      message: "A DMARC record was found, but it has no valid p= policy tag.",
      detail: "This checker does not treat an unknown or missing policy value as enforced. Check the record syntax and receiver behavior against RFC 9989.",
      record: dmarcRecord,
    };
  }

  if (policy === "none") {
    return {
      name: "dmarc",
      status: "warn",
      message: "DMARC policy is p=none; it requests no message handling change for DMARC failures.",
      record: dmarcRecord,
      detail: "A p=none policy can be used with aggregate reporting. Receiver local policies can still affect delivery.",
    };
  }

  if (testMode === "y") {
    return {
      name: "dmarc",
      status: "warn",
      message: `DMARC publishes p=${policy} with t=y test mode.`,
      record: dmarcRecord,
      detail: "RFC 9989 defines t=y as a request not to apply the published policy; for failing messages, the requested treatment is one level below p=. Receiver behavior can vary.",
    };
  }

  return {
    name: "dmarc",
    status: "pass",
    message: `DMARC record requests p=${policy} handling for applicable DMARC failures.`,
    record: dmarcRecord,
    detail: "The receiver makes the final delivery decision and may apply local policy or overrides.",
  };
}

async function checkBIMI(domain: string, dns: DnsResolver): Promise<DeliverabilityCheck> {
  const lookup = await resolveTxtSafe(`default._bimi.${domain}`, dns);
  if (lookup.unavailable) {
    return { name: "bimi", status: "skip", message: "The BIMI lookup could not be completed; BIMI status is unknown." };
  }
  const bimiRecord = lookup.records.find((r) => /^v=BIMI1(?:\s*;|$)/.test(r));

  if (!bimiRecord) {
    return {
      name: "bimi",
      status: "skip",
      message: "No default BIMI record was found; BIMI is optional.",
      detail: "This lookup checks only default._bimi. Provider requirements and actual logo display vary.",
    };
  }

  return {
    name: "bimi",
    status: "pass",
    message: "A default BIMI record was found; this does not confirm that any provider will display a logo.",
    record: bimiRecord,
    detail: "This checker does not validate provider eligibility, sender reputation, or certificate requirements.",
  };
}

const DKIM2_STATUS = {
  status: "not-evaluated" as const,
  message: "DKIM2 is an active IETF Internet-Draft; this checker evaluates DKIM v1 records only.",
  signatureDraft: "draft-ietf-dkim-dkim2-spec-09",
  signatureDraftUrl: "https://datatracker.ietf.org/doc/draft-ietf-dkim-dkim2-spec/",
  dnsDraft: "draft-ietf-dkim-dkim2-dns-03",
  dnsDraftUrl: "https://datatracker.ietf.org/doc/draft-ietf-dkim-dkim2-dns/",
};

// ── Main API ─────────────────────────────────────────────────────────────────

/**
 * Check email deliverability for a domain.
 *
 * Validates MX, SPF, DKIM, DMARC, and BIMI DNS records.
 * All DNS queries have a 5-second timeout.
 *
 * @example
 * ```ts
 * const report = await checkDeliverability("example.com");
 * console.log(report.score); // 0-100
 * console.log(report.checks); // individual check results
 * ```
 */
export async function checkDeliverability(
  domain: string,
  options?: { _resolver?: DnsResolver },
): Promise<DeliverabilityReport> {
  const dns: DnsResolver = options?._resolver ?? defaultDns;

  // Normalize domain: strip protocol, path, and port
  const cleanDomain = domain.trim().toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "")
    .replace(/:\d+$/, "");

  if (!cleanDomain || !cleanDomain.includes(".")) {
    return {
      domain: cleanDomain,
      checks: [],
      score: 0,
      issues: [{
        rule: "invalid-domain",
        severity: "error",
        message: `Invalid domain: "${cleanDomain}"`,
      }],
      dkim2: DKIM2_STATUS,
    };
  }

  // Run all checks in parallel: use allSettled so one failure can't crash the rest
  const checkNames: DeliverabilityCheck["name"][] = ["mx", "spf", "dkim", "dmarc", "bimi"];
  const settled = await Promise.allSettled([
    checkMX(cleanDomain, dns),
    checkSPF(cleanDomain, dns),
    checkDKIM(cleanDomain, dns),
    checkDMARC(cleanDomain, dns),
    checkBIMI(cleanDomain, dns),
  ]);

  const checks: DeliverabilityCheck[] = settled.map((result, i) =>
    result.status === "fulfilled"
      ? result.value
      : { name: checkNames[i], status: "skip" as const, message: `Check failed: ${result.reason?.message ?? "unknown error"}` },
  );

  // Calculate score; skip checks are excluded from the denominator
  const weights: Record<string, number> = {
    mx: 25,
    spf: 25,
    dkim: 20,
    dmarc: 20,
    bimi: 10,
  };

  let totalWeight = 0;
  let earnedScore = 0;
  for (const check of checks) {
    const weight = weights[check.name] || 0;
    if (check.status === "skip") continue; // exclude from denominator
    totalWeight += weight;
    if (check.status === "pass") earnedScore += weight;
    else if (check.status === "warn") earnedScore += weight * 0.5;
    // "fail" = 0 points
  }

  let score = totalWeight > 0 ? Math.round((earnedScore / totalWeight) * 100) : 0;
  score = Math.max(0, Math.min(100, score));

  // Build issues list
  const issues: DeliverabilityIssue[] = [];
  for (const check of checks) {
    if (check.status === "fail") {
      issues.push({
        rule: check.name,
        severity: "error",
        message: check.message,
        detail: check.detail,
      });
    } else if (check.status === "warn") {
      issues.push({
        rule: check.name,
        severity: "warning",
        message: check.message,
        detail: check.detail,
      });
    }
  }

  return { domain: cleanDomain, checks, score, issues, dkim2: DKIM2_STATUS };
}
