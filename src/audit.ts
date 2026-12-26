import type { CheerioAPI } from "cheerio";
import { analyzeDocument, generateCompatibilityScore, type CompatibilityPass } from "./analyze";
import { analyzeSpamFromDom } from "./spam-scorer";
import { validateLinksFromDom } from "./link-validator";
import { checkAccessibilityFromDom, checkAppleMailDarkContrast, checkDarkModeContrast, checkMobileContrastFromDom, checkDarkStylesContrastFromDom } from "./accessibility-checker";
import { analyzeImagesFromDom } from "./image-analyzer";
import { extractInboxPreviewFromDom } from "./inbox-preview";
import { checkSizeFromDom } from "./size-checker";
import { checkStyleSurvivalFromDom } from "./style-survival";
import { checkTemplateVariablesFromDom } from "./template-checker";
import { checkOverflowFromDom } from "./overflow-checker";
import { checkVisualFromDom } from "./visual-checker";
import { checkVml } from "./vml-checker";
import { checkDesignConsistencyFromDom } from "./design-consistency";
import { checkTargetingHacks, type TargetingReport } from "./targeting-checker";
import { fromHtml, type AnalysisOptions } from "./parse-html";
import {
  EMPTY_SPAM, EMPTY_LINKS, EMPTY_ACCESSIBILITY, EMPTY_IMAGES,
  EMPTY_INBOX_PREVIEW, EMPTY_SIZE, EMPTY_STYLE_SURVIVAL, EMPTY_TEMPLATE, EMPTY_OVERFLOW, EMPTY_VISUAL, EMPTY_DESIGN,
  EMPTY_VML, EMPTY_TARGETING,
} from "./constants";
import type {
  AccessibilityIssue,
  CSSWarning,
  Framework,
  SpamAnalysisOptions,
  SpamReport,
  LinkReport,
  AccessibilityReport,
  ImageReport,
  InboxPreview,
  SizeReport,
  StyleSurvivalReport,
  TemplateReport,
  OverflowReport,
  VisualReport,
  VmlReport,
  DesignReport,
} from "./types";

export interface AuditOptions extends AnalysisOptions {
  framework?: Framework;
  /** Options for spam analysis */
  spam?: SpamAnalysisOptions;
  /** Skip specific checks */
  skip?: Array<"spam" | "links" | "accessibility" | "images" | "compatibility" | "inboxPreview" | "size" | "templateVariables" | "overflow" | "visual" | "darkContrast" | "mobileContrast" | "design" | "vml" | "styleSurvival" | "targeting">;
}

export interface AuditReport {
  compatibility: {
    warnings: CSSWarning[];
    scores: Record<string, { score: number; errors: number; warnings: number; info: number }>;
  };
  targeting: TargetingReport;
  spam: SpamReport;
  links: LinkReport;
  accessibility: AccessibilityReport;
  images: ImageReport;
  inboxPreview: InboxPreview;
  size: SizeReport;
  /** Rules about clients discarding CSS they parsed fine. */
  styleSurvival: StyleSurvivalReport;
  templateVariables: TemplateReport;
  overflow: OverflowReport;
  visual: VisualReport;
  /** Structural faults in Outlook-only VML, which lives inside conditional comments. */
  vml: VmlReport;
  /** Contrast failures present only once a client inverts colours. */
  darkContrast: AccessibilityIssue[];
  /** Contrast failures present only below the email's mobile breakpoint. */
  mobileContrast: AccessibilityIssue[];
  /** Design drift: near-identical colours, and properties with no system left. */
  design: DesignReport;
}

/** Unified empty report for blank input: hands out the same singletons every checker uses. */
export const EMPTY_AUDIT: AuditReport = {
  compatibility: { warnings: [], scores: {} },
  targeting: EMPTY_TARGETING,
  spam: EMPTY_SPAM,
  links: EMPTY_LINKS,
  accessibility: EMPTY_ACCESSIBILITY,
  images: EMPTY_IMAGES,
  inboxPreview: EMPTY_INBOX_PREVIEW,
  size: EMPTY_SIZE,
  styleSurvival: EMPTY_STYLE_SURVIVAL,
  templateVariables: EMPTY_TEMPLATE,
  overflow: EMPTY_OVERFLOW,
  visual: EMPTY_VISUAL,
  vml: EMPTY_VML,
  darkContrast: [],
  mobileContrast: [],
  design: EMPTY_DESIGN,
};

/** Keep the first issue reported for each element. */
function dedupeByElement(issues: AccessibilityIssue[]): AccessibilityIssue[] {
  const seen = new Set<string | undefined>();
  return issues.filter((issue) => {
    if (seen.has(issue.element)) return false;
    seen.add(issue.element);
    return true;
  });
}

/**
 * Run every analyzer over an already-parsed DOM and assemble the report.
 * Shared by `auditEmail()` (which parses first) and `EmailSession.audit()`
 * (which reuses the session's DOM) so the check list lives in one place.
 */
export function runAudit(
  $: CheerioAPI,
  html: string,
  framework: Framework | undefined,
  options?: Pick<AuditOptions, "spam" | "skip" | "positions" | "targetingPolicy">,
  precomputed?: CompatibilityPass,
): AuditReport {
  const skip = new Set(options?.skip ?? []);
  const source = options?.positions ? html : undefined;
  const policy = options?.targetingPolicy;
  const skipCompat = skip.has("compatibility");
  const skipTarget = skip.has("targeting");

  let warnings: CSSWarning[] = [];
  let scores: AuditReport["compatibility"]["scores"] = {};
  let targeting: TargetingReport = EMPTY_TARGETING;

  if (!skipCompat) {
    const pass = precomputed ?? analyzeDocument($, html, framework, source, policy);
    warnings = pass.warnings;
    scores = generateCompatibilityScore(warnings);
    if (!skipTarget) targeting = pass.targeting;
  } else if (!skipTarget) {
    targeting = checkTargetingHacks(html, policy);
  }
  const spam = skip.has("spam") ? EMPTY_SPAM : analyzeSpamFromDom($, options?.spam);
  const links = skip.has("links") ? EMPTY_LINKS : validateLinksFromDom($);
  const accessibility = skip.has("accessibility") ? EMPTY_ACCESSIBILITY : checkAccessibilityFromDom($);
  const images = skip.has("images") ? EMPTY_IMAGES : analyzeImagesFromDom($);
  const inboxPreview = skip.has("inboxPreview") ? EMPTY_INBOX_PREVIEW : extractInboxPreviewFromDom($);
  const size = skip.has("size") ? EMPTY_SIZE : checkSizeFromDom($, html);
  const styleSurvival = skip.has("styleSurvival")
    ? EMPTY_STYLE_SURVIVAL
    : checkStyleSurvivalFromDom($, source, framework);
  const templateVariables = skip.has("templateVariables") ? EMPTY_TEMPLATE : checkTemplateVariablesFromDom($, source);
  const overflow = skip.has("overflow") ? EMPTY_OVERFLOW : checkOverflowFromDom($, source);
  const visual = skip.has("visual") ? EMPTY_VISUAL : checkVisualFromDom($, source);
  // Takes raw HTML, not the DOM: VML sits inside conditional comments, so it is
  // a comment node to the parser and invisible to every other checker here.
  const vml = skip.has("vml") ? EMPTY_VML : checkVml(html, { positions: !!source });
  // Reuses the light-mode issues as the baseline, so only the dark render is
  // re-analysed. Skipping accessibility skips this too; without the baseline
  // it would report every contrast failure, not the dark-only ones.
  // Dark mode breaks two different ways: a client inverting colours the author
  // never chose, and the author's own dark block re-painting only half a
  // component. Both land here, deduped by element so one fault is one report.
  const darkContrast = skip.has("darkContrast") || skip.has("accessibility")
    ? []:
    dedupeByElement([
        ...checkDarkModeContrast(html, accessibility.issues),
        ...checkDarkStylesContrastFromDom($, accessibility.issues),
        ...checkAppleMailDarkContrast(html, accessibility.issues),
      ]);
  // Same DOM, resolved against the mobile breakpoint, no re-parse needed.
  const design = skip.has("design") ? EMPTY_DESIGN : checkDesignConsistencyFromDom($);
  const mobileContrast = skip.has("mobileContrast") || skip.has("accessibility")
    ? []:
    checkMobileContrastFromDom($, accessibility.issues);

  return { compatibility: { warnings, scores }, targeting, spam, links, accessibility, images, inboxPreview, size, styleSurvival, templateVariables, overflow, visual, vml, darkContrast, mobileContrast, design };
}

/**
 * Run all email analysis checks in a single call.
 *
 * Returns a unified report with compatibility warnings + scores,
 * spam analysis, link validation, accessibility audit, and image analysis.
 * Use the `skip` option to omit checks you don't need.
 *
 * Internally parses the HTML once and shares the parsed DOM across
 * all analyzers to avoid redundant parsing overhead.
 */
export function auditEmail(html: string, options?: AuditOptions): AuditReport {
  return fromHtml(html, EMPTY_AUDIT, ($, h) => runAudit($, h, options?.framework, options), options);
}
