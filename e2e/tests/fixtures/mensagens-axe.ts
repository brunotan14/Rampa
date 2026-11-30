import type { Page, Route } from "@playwright/test";
import type { components } from "../../../frontend/src/api/schema.gen.js";
import { AUDIT_ID, AXE_MESSAGES_PATH, PAGE_ID, PhoenixMock, WCAG_CRITERIA_PATH, ZERO, fulfillWcagCriteria, progress, summary } from "../simulado.js";
import legacy from "./img-sem-alt-legado.json" with { type: "json" };

type Finding = components["schemas"]["FindingDetail"];
type PageDetail = components["schemas"]["PageDetail"];
type AuditSummary = components["schemas"]["AuditSummary"];
type TopIssue = components["schemas"]["TopIssue"] & { source?: Finding["source"] };

export const IMAGE_ALT = {
  rule_id: "image-alt",
  title: "Imagens precisam de texto alternativo",
  how_to_fix: "Adicione um texto alternativo que descreva a informação da imagem.",
};
export const COLOR_CONTRAST = {
  rule_id: "color-contrast",
  title: "Contraste de texto abaixo do mínimo",
  how_to_fix: "Ajuste as cores do texto e do fundo para aumentar o contraste.",
};
export const HTML_HAS_LANG = {
  rule_id: "html-has-lang",
  title: "A página precisa declarar seu idioma",
  how_to_fix: "Informe o idioma no atributo lang do elemento html.",
};
export const MESSAGES = {
  content_version: "000000000003",
  messages: [COLOR_CONTRAST, HTML_HAS_LANG, IMAGE_ALT],
} satisfies components["schemas"]["AxeMessagesResponse"];

export const MESSAGES_WITHOUT_IMAGE_ALT = {
  content_version: "000000000004",
  messages: [HTML_HAS_LANG],
} satisfies components["schemas"]["AxeMessagesResponse"];

const FINDING_ID = "5e6f7a8b-9c0d-4e1f-a2b3-c4d5e6f7a8b9";
const CAPTURED = {
  ...legacy.finding,
  source: "axe" as const,
  severity: "critical" as const,
  ai_model: null,
  ai_reason: null,
  ai_suggestion: null,
  confidence: null,
  how_to_fix: null,
  other_pages: [],
  prompt_version: null,
  who_is_affected: null,
} satisfies Finding;

type Options = {
  legacy?: boolean;
  finding?: Partial<Finding>;
  sampleSource?: Finding["source"] | null;
  translatedControl?: boolean;
  messages?: (route: Route) => Promise<void>;
};

export async function mockAxeReport(page: Page, options: Options = {}) {
  const auditId = options.legacy ? legacy.audit.id : AUDIT_ID;
  const pageId = options.legacy ? CAPTURED.page_id : PAGE_ID;
  const finding: Finding = {
    ...CAPTURED,
    ...(!options.legacy && {
      id: FINDING_ID,
      audit_id: auditId,
      inserted_at: "2026-11-30T12:00:00Z",
      page_id: pageId,
      page: { ...CAPTURED.page, id: pageId },
      message: "Fix any of the following:\n  Element does not have an alt attribute",
    }),
    ...options.finding,
  };
  const done = progress({
    status: "completed",
    pages_scanned: 1,
    totals_by_severity: { ...ZERO, [finding.severity]: finding.needs_review ? 0 : 1 },
    needs_review_count: finding.needs_review ? 1 : 0,
  });
  const sample: TopIssue = {
    help: finding.help,
    rule_id: finding.rule_id,
    wcag_criteria: finding.wcag_criteria,
    severity: finding.severity,
    pages_affected: 1,
    occurrences: 1,
    sample_finding_id: finding.id,
    ...(options.sampleSource !== null && !options.legacy ? { source: options.sampleSource ?? finding.source } : {}),
  };
  const topIssues = finding.needs_review ? [] : [sample];
  if (options.translatedControl) {
    topIssues.push({
      ...sample,
      rule_id: COLOR_CONTRAST.rule_id,
      wcag_criteria: ["1.4.3"],
      severity: "serious",
      help: "Elements must meet minimum color contrast ratio thresholds",
      source: "axe",
      sample_finding_id: "7a8b9c0d-1e2f-4a3b-8c4d-e5f6a7b8c9d0",
    });
  }
  const audit: AuditSummary = {
    ...summary(3, done, finding.page.url),
    ...(options.legacy ? { ...legacy.audit, status: "completed" as const } : {}),
    error: null,
    needs_review_by_severity: { ...ZERO, [finding.severity]: finding.needs_review ? 1 : 0 },
    top_issues: topIssues,
  };
  const pageData: PageDetail = {
    ...finding.page,
    axe_version: finding.axe_version,
    counts_by_severity: done.totals_by_severity,
    error: null,
    http_status: 200,
    login_wall: false,
    needs_review_count: done.needs_review_count,
    passed_count: 1,
    passed_rules: [{ rule_id: HTML_HAS_LANG.rule_id, help: "<html> element must have a lang attribute", wcag_criteria: ["3.1.1"], nodes_total: 1 }],
    scanned_at: audit.finished_at,
    status: "done",
  };
  const api = `/api/audits/${auditId}`;
  const report = `/auditorias/${auditId}`;
  const requests: { method: string; path: string }[] = [];
  await new PhoenixMock({ revision: audit.revision, progress: done }).install(page);
  await page.route("**/api/**", async (route) => {
    const method = route.request().method();
    const path = new URL(route.request().url()).pathname;
    requests.push({ method, path });
    if (method === "GET") {
      if (path === AXE_MESSAGES_PATH) return options.messages ? options.messages(route) : route.fulfill({ json: MESSAGES });
      if (path === WCAG_CRITERIA_PATH) return fulfillWcagCriteria(route);
      if (path === api) return route.fulfill({ json: audit });
      if (path === `${api}/pages`) return route.fulfill({ json: { data: [pageData] } });
      if (path === `${api}/pages/${pageId}`) return route.fulfill({ json: pageData });
      if (path === `${api}/findings`) return route.fulfill({ json: { data: [finding], next_cursor: null, total: 1 } });
      if (path === `${api}/findings/${finding.id}`) return route.fulfill({ json: finding });
    }
    return route.fulfill({ status: 404, json: { error: { code: "not_found", message: "Fixture local." } } });
  });

  return {
    audit,
    finding,
    requests,
    report,
    pagePath: `${report}/paginas/${pageId}`,
    findingPath: `${report}/problemas/${finding.id}`,
    findingApi: `${api}/findings/${finding.id}`,
  };
}
