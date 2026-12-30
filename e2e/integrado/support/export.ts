import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, type APIRequestContext, type Page, type TestInfo } from "@playwright/test";
import { Validator, type Schema } from "jsonschema";
import type { AuditSummary, Finding, PageDetail, WcagCatalog, WcagCriterion } from "./api.js";
import { env } from "./env.js";

export const EXPORT_ACTION = "Exportar JSON";
export const EXPORT_STARTED = "Arquivo preparado. O download foi iniciado.";

type ExportPage = Omit<PageDetail, "passed_rules"> & {
  counts_by_severity: AuditSummary["totals_by_severity"];
  needs_review_count: number;
  passed_count: number | null;
  passed_rules: (NonNullable<PageDetail["passed_rules"]>[number] & { display: unknown })[] | null;
};

export type ExportFinding = Finding & {
  nodes_total: number | null;
  display: {
    title: { text: string; lang: "en" | null };
    how_to_fix: { text: string; review: boolean } | null;
    who_is_affected: unknown;
  };
};

export interface ExportDocument {
  schema_version: "1";
  exported_at: string;
  locale: "pt-BR";
  disclaimer: string;
  score_label: string;
  audit: AuditSummary;
  pages: ExportPage[];
  findings: ExportFinding[];
  rule_occurrences: {
    page_id: string;
    rule_id: string;
    source: Finding["source"];
    needs_review: boolean;
    severity: Finding["severity"];
    findings: number;
    occurrences: number;
  }[];
  criteria: WcagCriterion[];
  catalogs: {
    wcag: Omit<WcagCatalog, "data">;
    axe_messages: { content_version: string; editorial_version: string; source: unknown };
  };
}

export function exportPath(auditId: string) {
  return `/api/audits/${auditId}/export.json`;
}

function localRefs(value: unknown): void {
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (key === "$ref") {
      expect(child).toEqual(expect.stringMatching(/^#\//));
    } else {
      localRefs(child);
    }
  }
}

export async function downloadReport(page: Page, auditId: string, request: APIRequestContext, testInfo: TestInfo) {
  const schemaResponse = await request.get(`${env.apiUrl}/api/exports/schemas/1.json`, {
    headers: { accept: "application/schema+json" },
  });
  expect(schemaResponse.status()).toBe(200);
  expect(schemaResponse.headers()["content-type"]).toMatch(/^application\/schema\+json\b/);
  const schema = (await schemaResponse.json()) as Schema;
  expect(schema.$schema).toBe("http://json-schema.org/draft-07/schema#");
  localRefs(schema);

  const auditPosts: string[] = [];
  page.on("request", (browserRequest) => {
    if (browserRequest.method() === "POST" && new URL(browserRequest.url()).pathname === "/api/audits") {
      auditPosts.push(browserRequest.url());
    }
  });
  const received = page.waitForResponse((response) => new URL(response.url()).pathname === exportPath(auditId));
  const downloaded = page.waitForEvent("download");
  const [response, download] = await Promise.all([
    received,
    downloaded,
    page.getByRole("button", { name: EXPORT_ACTION, exact: true }).click(),
  ]);
  const filename = `rampa-auditoria-${auditId}.json`;
  const headers = response.headers();
  expect(response.request().method()).toBe("GET");
  expect(new URL(response.url()).search).toBe("");
  expect(response.status()).toBe(200);
  expect(headers["content-type"]).toMatch(/^application\/json\b/);
  expect(headers["content-disposition"]).toBe(`attachment; filename="${filename}"`);
  expect(headers["cache-control"]).toBe("no-store, no-transform");
  expect(headers["referrer-policy"]).toBe("no-referrer");
  expect(headers["x-robots-tag"]).toBe("noindex, nofollow");
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["content-encoding"]).toBeUndefined();
  expect(headers["content-length"]).toEqual(expect.stringMatching(/^[1-9]\d*$/));
  expect(download.suggestedFilename()).toBe(filename);
  expect(await download.failure()).toBeNull();
  const path = testInfo.outputPath(filename);
  await download.saveAs(path);
  const bytes = await readFile(path);
  expect(bytes.length).toBe(Number(headers["content-length"]));
  expect(bytes.equals(await response.body())).toBe(true);
  const document: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));

  await testInfo.attach("arquivo baixado", { path, contentType: "application/json" });
  const validator = new Validator();
  const result = validator.validate(document, schema);
  expect(result.errors.map((error) => error.stack)).toEqual([]);
  const report = document as ExportDocument;

  const { schema_version: _version, ...missingVersion } = report;
  const nestedExtra = { ...report, audit: { ...report.audit, requester_ip_hash: "controle-ficticio" } };
  const wrongType = { ...report, audit: { ...report.audit, score: String(report.audit.score) } };
  const negative = [missingVersion, nestedExtra, wrongType].map((control) =>
    validator.validate(control, schema).errors.map(({ name, property }) => ({ name, property })),
  );
  expect(negative[0]).toContainEqual({ name: "required", property: "instance" });
  expect(negative[1]).toContainEqual({ name: "additionalProperties", property: "instance.audit" });
  expect(negative[2]).toContainEqual({ name: "type", property: "instance.audit.score" });

  await expect(page.getByRole("status").filter({ hasText: EXPORT_STARTED })).toHaveCount(1);
  expect(auditPosts).toEqual([]);
  return {
    report,
    transfer: {
      filename,
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      headers,
      auditPosts,
      schemaSha256: createHash("sha256").update(await schemaResponse.body()).digest("hex"),
      negative,
    },
  };
}

