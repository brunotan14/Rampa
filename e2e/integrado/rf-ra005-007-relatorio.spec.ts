import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import {
  A11Y_MEDIA,
  axeViolations,
  emulateOnly,
  LOGO_MIN_PARTS,
  belowContrast,
  expectNoHorizontalScroll,
  headerLogoContrast,
  reflowOverflow,
  revealAll,
} from "../tests/a11y.js";
import {
  createAudit,
  fixtureHits,
  fixtureUrl,
  getAudit,
  getAxeMessages,
  getFinding,
  getPage,
  getWcagCriteria,
  listFindings,
  listPages,
  newClientIp,
  waitForAuditEnd,
  type AuditSummary,
  type AxeCatalog,
  type Finding,
  type Severity,
  type TopIssue,
} from "./support/api.js";
import { openBrowserPage } from "./support/browser.js";
import { attachObserved, requireObserved, requirement } from "./support/evidence.js";
import { downloadReport, EXPORT_ACTION, exportPath, type ExportDocument, type ExportFinding } from "./support/export.js";
import { env } from "./support/env.js";
import { screenTexts } from "./support/messages.js";

// RF-RA005, RF-RA006, RF-RA007 e RF-RA017 pelo navegador, contra o backend real: o relatório da
// `relatorio-variado.html` (achados críticos, sérios, moderados e menores, e dois que pedem
// confirmação), com a API como oráculo de cada número e texto. A mesma tela com a API simulada
// fica em `e2e/tests/relatorio.spec.ts`. São 9 achados, menos que uma página da API (50): o
// "Mostrar mais problemas" não aparece aqui.
//
// Os casos só leem o relatório: uma auditoria serve o arquivo inteiro (`serial`, criada no
// `beforeAll`), e cada caso abre o próprio contexto do navegador com o IP dela.

const FIXTURE = "relatorio-variado.html";
const HOST = "fixtures";
const PAGE_TITLE = "Problemas de severidades diferentes";
const SCORE_LABEL = "Indicador de problemas encontrados automaticamente";
const SCORE_SUPPORT = "Achados que pedem confirmação manual ficam fora do cálculo.";
const SCORE_WEIGHTS = { critical: 10, serious: 5, moderate: 2, minor: 1 } satisfies Record<Severity, number>;
type ExpectedRule = { id: string; impact: Severity; nodes: number };

// Resultados de scanner/test/fixtures/{relatorio-variado,limpa}.expected.json. O runner
// recebe só o contexto e2e/. Cada linha é uma regra distinta, mesmo com mais de um nó.
const VARIED_RULES: ExpectedRule[] = [
  { id: "aria-deprecated-role", impact: "minor", nodes: 1 },
  { id: "button-name", impact: "critical", nodes: 1 },
  { id: "color-contrast", impact: "serious", nodes: 1 },
  { id: "image-alt", impact: "critical", nodes: 2 },
  { id: "link-name", impact: "serious", nodes: 1 },
  { id: "meta-viewport", impact: "moderate", nodes: 1 },
];
const CLEAN_RULES: ExpectedRule[] = [];
const VARIED_SCORE = 100 - VARIED_RULES.reduce((cost, rule) => cost + SCORE_WEIGHTS[rule.impact], 0);
const CLEAN_SCORE = 100 - CLEAN_RULES.reduce((cost, rule) => cost + SCORE_WEIGHTS[rule.impact], 0);

const SCORE_CALCULATION =
  "CA1.1: Dado que uma página analisada tem uma regra crítica com várias ocorrências, uma séria, uma moderada e uma menor, além de verificações aprovadas e achados pendentes de revisão, quando a auditoria termina, então o resumo mostra 82 de 100.";
const SCORE_READABLE =
  "CA1.2: Dado que uma auditoria concluída tem um indicador disponível, quando consulto o resumo, então encontro o número junto do rótulo “Indicador de problemas encontrados automaticamente” e o aviso sobre os limites da verificação automática. As duas informações podem ser lidas sem depender da cor ou do anel.";
const SCORE_CLEAN =
  "CA1.3: Dado que uma página foi analisada com sucesso e não tem problemas automáticos confirmados, quando a auditoria termina, então o resumo exibe 100 de 100.";
const SCORE_REOPEN =
  "CA2.2: Dado que acompanho uma auditoria em andamento, quando a varredura termina com sucesso e o resumo fica disponível, então vejo a mesma pontuação ao chegar ao relatório pelo fluxo de progresso e ao reabri-lo.";

const EXPORT_COMPLETE = "CA1.1: Dada uma auditoria concluída, quando aciono “Exportar JSON” no resumo, então recebo um arquivo JSON válido, identificado com a auditoria, contendo seu resumo, todas as páginas e todos os achados persistidos, com os vínculos entre eles.";
const EXPORT_EMPTY_PAGE = "CA1.3: Dada uma auditoria concluída com uma página analisada e outra com falha, quando exporto o relatório, então recebo ambas as páginas, seus estados, contagens e erros disponíveis, além da mesma pontuação do resumo. Uma página sem achados aparece no arquivo.";
const EXPORT_LOCALIZED = "CA1.4: Dado um relatório com conteúdo localizado disponível, quando abro o JSON exportado, então encontro os títulos e orientações em português, as referências WCAG/eMAG aplicáveis e o diagnóstico original disponível. “Quem é afetado” segue a precedência do PRD, usando o texto próprio do achado ou o dos critérios conhecidos quando disponível.";
const EXPORT_VERSION = "CA2.1: Dado um arquivo exportado, quando verifico seu formato, então ele identifica a versão do schema e atende à definição publicada dessa versão, incluindo o aviso sobre os limites da verificação automática e o significado da pontuação quando disponível.";
const EXPORT_UNAVAILABLE = "CA2.2: Dada uma auditoria ainda em andamento ou uma auditoria encerrada sem resultado bem-sucedido, quando consulto a tela correspondente ou solicito uma exportação diretamente, então a exportação completa fica indisponível e recebo uma explicação adequada ao estado.";
const EXPORT_MISSING = "CA2.3: Dada uma auditoria removida ou inexistente, ou uma falha de rede durante a solicitação, quando tento exportar, então recebo uma mensagem em português e consigo continuar a navegação. Após uma falha temporária, posso repetir a solicitação.";
const EXPORT_PUBLIC = "CA2.5: Dada uma auditoria com metadados internos preenchidos, quando exporto seu relatório, então o arquivo contém apenas os dados públicos do relatório e o conteúdo necessário para interpretá-los. Hash do IP do solicitante, chave de idempotência, dados de infraestrutura, segredos e dados brutos internos ficam ausentes.";

const TOTALS =
  "RF-RA005: Totais por severidade, separando \"automático\" de \"revisão necessária\". (M2: Totais numa tabela com \"Confirmados automaticamente\" × \"Pedem confirmação manual\" (`totals_by_severity` × `needs_review_by_severity`).)";
const TOP5 = "RF-RA005: Os 5 problemas mais frequentes, com quantas páginas cada um afeta.";
const DISCLAIMER =
  "RF-RA005: Aviso fixo: a verificação automática não garante conformidade nem substitui a avaliação com pessoas e tecnologias assistivas.";
const URL_FILTERS = "RF-RA006: Filtros refletidos na URL (link compartilhável mantém o filtro).";
const PAGE_LIST =
  "RF-RA006 (M2): a lista de páginas (`/paginas`) ordena (mais graves, endereço exibido `final_url ?? url`, status) e filtra por severidade e \"revisão necessária\"; [...] o link leva os filtros e nunca abre uma página vazia por diferença de regra.";
const PAGE_FILTERS =
  "RF-RA006 (M2): origem e critério WCAG filtram os problemas na tela da página (`/paginas/:pageId`, pela API de achados).";
const PASSED_CA2 =
  "RF-RA017 CA2: Dado qualquer página, quando vejo a aba \"Aprovados\", então nenhum texto afirma que a página ou o site é acessível.";
const PASSED_RULES =
  "RF-RA017: A aba mostra \"Aprovado\" (selo `sucesso`) por regra, nunca \"página acessível\".";
const DETAIL_SEVERITY = "RF-RA007: Severidade (cor + ícone + rótulo), origem e, se for IA, confiança e justificativa.";
const DETAIL_ELEMENT = "RF-RA007: Elemento afetado: seletor, trecho de HTML e recorte de tela do elemento (M4).";
const A11Y =
  "RNF-RA001: Acessibilidade da própria interface: WCAG 2.2 AA. CI falha com qualquer violação do axe nas telas do Rampa.";

const NO_SELECTOR = "Elemento sem seletor";

test.describe.configure({ mode: "serial" });

let report: { id: string; clientIp: string; audit: AuditSummary; pageId: string };

test.beforeAll(async ({ playwright }) => {
  const request = await playwright.request.newContext({ extraHTTPHeaders: { accept: "application/json" } });
  try {
    const clientIp = newClientIp();
    const { id } = await createAudit(request, fixtureUrl(FIXTURE), { clientIp });
    const audit = await waitForAuditEnd(request, id);
    expect(audit.status, JSON.stringify(audit)).toBe("completed");
    const [pageInfo] = await listPages(request, id);
    report = { id, clientIp: clientIp!, audit, pageId: pageInfo!.id };
  } finally {
    await request.dispose();
  }
});

test.afterEach(async ({}, testInfo) => requireObserved(testInfo));

/** Abre o navegador com o IP da auditoria, roda `body` e fecha o contexto mesmo se falhar. */
async function withBrowserPage(browser: Browser, body: (page: Page) => Promise<void>): Promise<void> {
  const { context, page } = await openBrowserPage(browser, report.clientIp);
  try {
    await body(page);
  } finally {
    await context.close();
  }
}

/** Contagem que a tela anuncia na região viva da lista de problemas. */
function countText(n: number, filtered: boolean): string {
  return `${n} ${n === 1 ? "problema" : "problemas"}${filtered ? " com estes filtros." : "."}`;
}

function expectExportInterpretation(exported: ExportDocument) {
  expect(exported.schema_version).toBe("1");
  expect(exported.locale).toBe("pt-BR");
  expect(exported.score_label).toBe(SCORE_LABEL);
  expect(exported.disclaimer).toBe(screenTexts.disclaimer);
}

function expectPublicFields(value: unknown): void {
  if (!value || typeof value !== "object") return;
  const privateFields = ["requester_ip_hash", "idempotency_key", "raw", "crop_path", "job", "job_id", "jobs", "password", "secret"];
  for (const [key, child] of Object.entries(value)) {
    expect(privateFields).not.toContain(key);
    expectPublicFields(child);
  }
}

function findingLinks(page: Page): Locator {
  const path = `/auditorias/${report.id}/problemas/`;
  return page.getByRole("tabpanel").getByRole("link").and(page.locator(`[href^="${path}"]`));
}

/** Seletor mostrado em cada link de achado, em ordem alfabética. */
async function shownSelectors(page: Page): Promise<string[]> {
  const selectors = await findingLinks(page).evaluateAll(
    (links, noSelector) =>
      links.map((link) => {
        const selector = link.querySelector("code")?.textContent?.replace(/\s+/g, " ").trim();
        if (selector !== undefined) return selector;
        return link.textContent?.includes(noSelector) ? noSelector : "";
      }),
    NO_SELECTOR,
  );
  return selectors.sort();
}

const selectorsOf = (findings: Finding[]) => findings.map((f) => f.selector ?? NO_SELECTOR).sort();

/** O link de um achado na lista da página, pelo endereço exato do detalhe. */
function findingLink(page: Page, findingId: string): Locator {
  return findingLinks(page).and(page.locator(`[href="/auditorias/${report.id}/problemas/${findingId}"]`));
}

function scoreFigure(page: Page): Locator {
  return page.getByRole("figure").filter({ has: page.getByText(SCORE_LABEL, { exact: true }) });
}

function reportHeading(page: Page): Locator {
  return page.getByRole("heading", { level: 1, name: `Relatório de ${HOST}`, exact: true });
}

function reportStats(page: Page): Locator {
  return page.getByText("Problemas confirmados", { exact: true });
}

function reportRuleTitle(issue: Pick<TopIssue, "rule_id" | "source" | "help">, catalog: AxeCatalog): string {
  const translated = issue.source === "axe" ? catalog.messages.find((entry) => entry.rule_id === issue.rule_id) : undefined;
  return translated?.title ?? issue.help ?? `Regra ${issue.rule_id}`;
}

test.describe("RF-RA005 a RF-RA007: relatório completo contra o backend real", () => {
  test(
    "RF-RA005 CA1.1 e CA1.2: a fixture variada vale 67, com rótulo, faixa, aviso e reabertura",
    { annotation: [requirement(SCORE_CALCULATION), requirement(SCORE_READABLE)] },
    async ({ browser, request }, testInfo) => {
      const { id, pageId, audit } = report;
      const findings = await listFindings(request, id);
      const scannedPage = await getPage(request, id, pageId);
      const confirmed = findings.filter((finding) => finding.source === "axe" && !finding.needs_review);
      const expectedFindings = VARIED_RULES.flatMap(
        ({ id, impact, nodes }) => Array.from({ length: nodes }, () => `${id}:${impact}`),
      ).sort();

      await withBrowserPage(browser, async (page) => {
        const path = `/auditorias/${id}`;
        await page.goto(path);
        await expect(reportStats(page)).toBeVisible();
        const first = {
          text: await scoreFigure(page).allTextContents(),
          visible: await scoreFigure(page).isVisible(),
        };

        await page.reload();
        await expect(reportStats(page)).toBeVisible();
        const reopened = await getAudit(request, id);

        await attachObserved(testInfo, {
          fixture: FIXTURE,
          expected: { rules: VARIED_RULES, score: VARIED_SCORE },
          api: { score: audit.score, revision: audit.revision, reopened: reopened.score, reopenedRevision: reopened.revision },
          findings: findings.map(({ rule_id, severity, source, needs_review }) => ({ rule_id, severity, source, needs_review })),
          passes: scannedPage.passed_rules?.map(({ rule_id }) => rule_id),
          screen: { path, first, reopened: await scoreFigure(page).allTextContents() },
        });

        expect(confirmed.map(({ rule_id, severity }) => `${rule_id}:${severity}`).sort()).toEqual(expectedFindings);
        expect(findings.filter((finding) => finding.needs_review).map(({ rule_id }) => rule_id).sort())
          .toEqual(["color-contrast", "server-side-image-map"]);
        expect(scannedPage.passed_rules?.map(({ rule_id }) => rule_id))
          .toEqual(expect.arrayContaining(["document-title", "html-has-lang"]));
        expect(audit.score).toBe(VARIED_SCORE);
        expect(reopened.score).toBe(VARIED_SCORE);
        expect(reopened.revision).toBe(audit.revision);
        expect(first.visible).toBe(true);
        expect(first.text.join(" ")).toContain(`${VARIED_SCORE} de 100`);
        const figure = scoreFigure(page);
        await expect(figure).toHaveAccessibleName(new RegExp(`${SCORE_LABEL} ${VARIED_SCORE} de 100 Precisa de atenção`));
        await expect(figure.getByText(SCORE_SUPPORT, { exact: true })).toBeVisible();
        await expect(figure.locator("svg")).toHaveAttribute("aria-hidden", "true");
        await expect(figure.locator("svg")).toHaveAttribute("focusable", "false");
        await expect(page.getByText(screenTexts.disclaimer, { exact: true })).toBeVisible();
      });
    },
  );

  test(
    "RF-RA005 CA1.3 e CA2.2: a página limpa vale 100 no relatório da varredura e na reabertura",
    { annotation: [requirement(SCORE_CLEAN), requirement(SCORE_REOPEN), requirement(EXPORT_EMPTY_PAGE), requirement(EXPORT_VERSION)] },
    async ({ browser, request }, testInfo) => {
      const { context, page } = await openBrowserPage(browser);
      const restReads: Promise<Pick<AuditSummary, "status" | "score" | "revision">>[] = [];
      const channelEnds: Pick<AuditSummary, "score" | "revision">[] = [];
      const snapshots: { status: AuditSummary["status"]; revision: number }[] = [];
      page.on("response", (response) => {
        if (response.ok() && /\/api\/audits\/[^/?]+$/.test(response.url())) {
          restReads.push(response.json().then(({ status, score, revision }: AuditSummary) => ({ status, score, revision })));
        }
      });
      page.on("websocket", (socket) => {
        if (new URL(socket.url()).pathname !== "/socket/websocket") return;
        socket.on("framereceived", ({ payload }) => {
          const [, , topic, event, body] = JSON.parse(payload.toString());
          if (typeof topic !== "string" || !topic.startsWith("audit:")) return;
          if (event === "audit_completed") channelEnds.push({ score: body.score, revision: body.revision });
          if (event === "phx_reply" && body.response?.progress) {
            snapshots.push({ status: body.response.progress.status, revision: body.response.revision });
          }
        });
      });

      try {
        const fixture = "limpa.html";
        await page.goto("/");
        await page.getByRole("textbox", { name: "Endereço do site" }).fill(fixtureUrl(fixture));
        const created = page.waitForResponse(
          (response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/audits",
        );
        await page.getByRole("button", { name: "Auditar", exact: true }).click();
        const creation = await created;
        expect(creation.status(), await creation.text()).toBe(202);
        const { id } = (await creation.json()) as { id: string };
        const path = `/auditorias/${id}`;
        await expect(page).toHaveURL(new RegExp(`${path}$`));

        const viewReport = page.getByRole("button", { name: "Ver relatório", exact: true });
        await expect(viewReport.or(reportHeading(page)).first()).toBeVisible({ timeout: 60_000 });
        const enteredViaProgress = await viewReport.isVisible();
        const announcements = (await page.getByRole("status").allTextContents()).filter(Boolean);
        if (enteredViaProgress) {
          await viewReport.press("Enter");
          await expect(reportHeading(page)).toBeFocused();
        }
        await expect(reportStats(page)).toBeVisible();
        const first = {
          text: await scoreFigure(page).allTextContents(),
          visible: await scoreFigure(page).isVisible(),
        };
        const summary = await getAudit(request, id);
        const restBeforeReopen = await Promise.all(restReads);
        const eventsBeforeReopen = [...channelEnds];
        const snapshotsBeforeReopen = [...snapshots];
        let completion = "REST sem evento de conclusão observado";
        if (eventsBeforeReopen.length) completion = "canal: audit_completed";
        else if (snapshotsBeforeReopen.some(({ status }) => status === "completed")) completion = "canal: snapshot já concluído";
        else if (restBeforeReopen[0]?.status === "completed" && !snapshotsBeforeReopen.length) {
          completion = "REST concluído antes do canal";
        }

        await page.reload();
        await expect(reportStats(page)).toBeVisible();
        const reopened = await getAudit(request, id);
        const findings = await listFindings(request, id);
        const pages = await listPages(request, id);
        expect(pages).toHaveLength(1);
        const scannedPage = await getPage(request, id, pages[0]!.id);
        const passes = scannedPage.passed_rules?.map(({ rule_id }) => rule_id);
        const { report: exported, transfer } = await downloadReport(page, id, request, testInfo);
        await attachObserved(testInfo, {
          fixture,
          expected: { rules: CLEAN_RULES, score: CLEAN_SCORE },
          api: { status: summary.status, score: summary.score, revision: summary.revision, reopened: reopened.score, reopenedRevision: reopened.revision },
          channel: { completion, snapshots: snapshotsBeforeReopen, events: eventsBeforeReopen, restBeforeReopen },
          page: { status: scannedPage.status, httpStatus: scannedPage.http_status, passes, findings: findings.length },
          screen: { path, enteredViaProgress, announcements, first, reopened: await scoreFigure(page).allTextContents() },
          export: { transfer, audit: exported.audit, pages: exported.pages, findings: exported.findings.length },
        });

        expect(scannedPage).toMatchObject({ status: "done", http_status: 200 });
        expect(findings).toHaveLength(CLEAN_RULES.length);
        expect(passes).toEqual(expect.arrayContaining(["image-alt", "document-title", "html-has-lang"]));
        expect(summary).toMatchObject({ status: "completed", score: CLEAN_SCORE, pages_scanned: 1, pages_failed: 0 });
        expect(reopened).toMatchObject({ status: "completed", score: CLEAN_SCORE, revision: summary.revision });
        expect(announcements).toEqual(enteredViaProgress ? ["Auditoria concluída: 0 problemas em 1 página."] : []);
        for (const snapshot of restBeforeReopen) {
          if (snapshot.status === "queued" || snapshot.status === "running") expect(snapshot.score).toBeNull();
        }
        if (eventsBeforeReopen.length) {
          expect(eventsBeforeReopen).toEqual([{ score: CLEAN_SCORE, revision: summary.revision }]);
        }
        expect(first.visible).toBe(true);
        expect(first.text.join(" ")).toContain(`${CLEAN_SCORE} de 100`);
        await expect(scoreFigure(page).getByText(`${CLEAN_SCORE} de 100`, { exact: true })).toBeVisible();
        expectExportInterpretation(exported);
        expect(exported.audit).toEqual(reopened);
        expect(await getAudit(request, id)).toEqual(reopened);
        expect(exported.audit).toMatchObject({ id, score: 100, pages_found: 1, pages_scanned: 1, pages_failed: 0, needs_review_count: 0, error: null, top_issues: [] });
        expect(exported.pages).toHaveLength(1);
        expect(exported.pages[0]).toMatchObject({
          id: scannedPage.id, url: fixtureUrl(fixture), status: "done", http_status: 200, error: null,
          counts_by_severity: { critical: 0, serious: 0, moderate: 0, minor: 0 }, needs_review_count: 0,
        });
        const cleanPasses = exported.pages[0]!.passed_rules;
        expect(cleanPasses?.map(({ display: _display, ...rule }) => rule)).toEqual(scannedPage.passed_rules);
        expect(cleanPasses?.map(({ rule_id }) => rule_id)).toEqual(expect.arrayContaining(["image-alt", "document-title", "html-has-lang"]));
        expect(exported.pages[0]!.passed_count).toBe(cleanPasses!.length);
        expect(exported.findings).toEqual([]);
        expect(exported.rule_occurrences).toEqual([]);
        expectPublicFields(exported);
      } finally {
        await context.close();
      }
    },
  );

  test(
    "RF-RA005: resumo com os totais confirmados × para confirmar, o top 5 e o aviso fixo iguais aos da API",
    { annotation: [requirement(TOTALS), requirement(TOP5), requirement(DISCLAIMER)] },
    async ({ browser, request }, testInfo) => {
      const { id, audit } = report;
      const catalog = await getAxeMessages(request);
      const expectedHeadings = audit.top_issues.map((issue, index) => `${index + 1}º: ${reportRuleTitle(issue, catalog)}`);
      await withBrowserPage(browser, async (page) => {
        await page.goto(`/auditorias/${id}`);
        await expect(page.getByRole("heading", { level: 1, name: `Relatório de ${HOST}` })).toBeVisible();
        const table = page.getByRole("table", { name: "Problemas confirmados e para confirmar, por severidade" });
        const rows = await table.getByRole("row").allInnerTexts();
        const top = page.getByRole("region", { name: "Os problemas mais frequentes" }).getByRole("listitem");
        await expect(top.getByRole("heading", { level: 3 })).toHaveText(expectedHeadings);
        const topShown = await top.evaluateAll((items) =>
          items.map((item) => ({
            heading: item.querySelector("h3")?.textContent?.trim() ?? "",
            text: item.textContent ?? "",
            href: item.querySelector("a")?.getAttribute("href") ?? "",
          })),
        );
        const disclaimer = await page.getByText(screenTexts.disclaimer).isVisible();
        await attachObserved(testInfo, { audit, rows, topShown, disclaimer });

        expect(audit.top_issues.length).toBeGreaterThan(1);
        for (const [severity, label] of Object.entries(screenTexts.severity) as [keyof typeof screenTexts.severity, string][]) {
          const auto = audit.totals_by_severity[severity];
          const review = audit.needs_review_by_severity[severity];
          await expect(table.getByRole("row", { name: `${label} ${auto} ${review}`, exact: true })).toBeVisible();
        }
        const confirmed = Object.values(audit.totals_by_severity).reduce((a, b) => a + b, 0);
        await expect(table.getByRole("row", { name: `Total ${confirmed} ${audit.needs_review_count}`, exact: true })).toBeVisible();

        // Mesma ordem e mesmos números da API, com o link para o achado de exemplo.
        expect(topShown).toHaveLength(audit.top_issues.length);
        audit.top_issues.forEach((issue, index) => {
          const shown = topShown[index]!;
          const pages = `Em ${issue.pages_affected} ${issue.pages_affected === 1 ? "página" : "páginas"}`;
          const occurrences = `${issue.occurrences} ${issue.occurrences === 1 ? "ocorrência" : "ocorrências"}`;
          expect(shown.text).toContain(screenTexts.severity[issue.severity]);
          expect(shown.text).toContain(`${pages} · ${occurrences}`);
          expect(shown.href).toBe(`/auditorias/${id}/problemas/${issue.sample_finding_id}`);
        });
        expect(disclaimer).toBe(true);
      });
    },
  );

  test(
    "RF-RA006: filtro de severidade na URL da lista de páginas, no link compartilhado e no link da página",
    { annotation: [requirement(URL_FILTERS), requirement(PAGE_LIST)] },
    async ({ browser, request }, testInfo) => {
      const { id, pageId } = report;
      const critical = await listFindings(request, id, { filters: { page_id: pageId, severity: "critical" } });
      await withBrowserPage(browser, async (page) => {
        await page.goto(`/auditorias/${id}/paginas`);
        await expect(page.getByRole("status")).toHaveText("1 de 1 página");
        await page.getByRole("combobox", { name: "Severidade" }).selectOption("critico");
        await expect(page).toHaveURL(new RegExp(`/auditorias/${id}/paginas\\?severidade=critico$`));
        await expect(page.getByRole("status")).toHaveText("1 de 1 página");
        const link = page.getByRole("list", { name: "Páginas da auditoria" }).getByRole("link", { name: PAGE_TITLE });
        const href = await link.getAttribute("href");

        // O link copiado da barra de endereço abre com o mesmo filtro.
        const shared = await page.context().newPage();
        await shared.goto(page.url());
        await expect(shared.getByRole("status")).toHaveText("1 de 1 página");
        const sharedValue = await shared.getByRole("combobox", { name: "Severidade" }).inputValue();
        await shared.close();

        await link.click();
        await expect(page.getByRole("heading", { level: 1, name: PAGE_TITLE })).toBeFocused();
        const status = page.getByRole("tabpanel").getByRole("status");
        await expect(status).toHaveText(countText(critical.length, true));
        await expect.poll(() => shownSelectors(page)).toEqual(selectorsOf(critical));
        const pageValue = await page.getByRole("combobox", { name: "Severidade" }).inputValue();
        const selectors = await shownSelectors(page);
        await attachObserved(testInfo, { href, sharedValue, pageValue, selectors, api: critical, url: page.url() });

        expect(href).toBe(`/auditorias/${id}/paginas/${pageId}?severidade=critico`);
        expect(sharedValue).toBe("critico");
        expect(pageValue).toBe("critico");
        expect(critical.length).toBeGreaterThan(0);
        expect(selectors).toEqual(selectorsOf(critical));
      });
    },
  );

  test(
    "RF-RA006: na página, os filtros de origem e de critério WCAG vão para a URL e mostram os achados da API",
    { annotation: [requirement(PAGE_FILTERS), requirement(URL_FILTERS)] },
    async ({ browser, request }, testInfo) => {
      const { id, pageId } = report;
      const all = await listFindings(request, id, { filters: { page_id: pageId } });
      const byAxe = await listFindings(request, id, { filters: { page_id: pageId, source: "axe" } });
      const byAi = await listFindings(request, id, { filters: { page_id: pageId, source: "ai" } });
      const byWcag = await listFindings(request, id, { filters: { page_id: pageId, wcag: "1.1.1" } });
      const byAxeAndWcag = await listFindings(request, id, { filters: { page_id: pageId, source: "axe", wcag: "1.4.3" } });

      await withBrowserPage(browser, async (page) => {
        await page.goto(`/auditorias/${id}/paginas/${pageId}`);
        const status = page.getByRole("tabpanel").getByRole("status");
        const origin = page.getByRole("combobox", { name: "Origem" });
        const wcag = page.getByRole("textbox", { name: "Critério WCAG" });
        const apply = page.getByRole("button", { name: "Filtrar" });
        const emptyState = page.getByRole("heading", { name: "Nenhum problema com esses filtros" });
        await expect(status).toHaveText(countText(all.length, false));
        await expect.poll(() => shownSelectors(page)).toEqual(selectorsOf(all));
        const allSelectors = await shownSelectors(page);

        await origin.selectOption("axe");
        await apply.click();
        await expect(page).toHaveURL(/\?origem=axe$/);
        await expect(status).toHaveText(countText(byAxe.length, true));
        await expect.poll(() => shownSelectors(page)).toEqual(selectorsOf(byAxe));
        const axeSelectors = await shownSelectors(page);

        // O que a API devolve para `source=ai`, vazio ou não (no M2 não há IA; no M4 haverá).
        await origin.selectOption("ai");
        await apply.click();
        await expect(page).toHaveURL(/\?origem=ia$/);
        await expect(status).toHaveText(countText(byAi.length, true));
        await expect.poll(() => shownSelectors(page)).toEqual(selectorsOf(byAi));
        const aiStatus = await status.textContent();
        const aiSelectors = await shownSelectors(page);
        const aiEmptyState = await emptyState.isVisible();

        await origin.selectOption("");
        await wcag.fill("1.1.1");
        await wcag.press("Enter");
        await expect(page).toHaveURL(/\?wcag=1\.1\.1$/);
        await expect(status).toHaveText(countText(byWcag.length, true));
        await expect.poll(() => shownSelectors(page)).toEqual(selectorsOf(byWcag));
        const wcagSelectors = await shownSelectors(page);

        await origin.selectOption("axe");
        await wcag.fill("1.4.3");
        await apply.click();
        await expect(page).toHaveURL(/\?origem=axe&wcag=1\.4\.3$/);
        await expect(status).toHaveText(countText(byAxeAndWcag.length, true));
        await expect.poll(() => shownSelectors(page)).toEqual(selectorsOf(byAxeAndWcag));
        const bothSelectors = await shownSelectors(page);
        await attachObserved(testInfo, {
          api: { all: all.length, byAxe: byAxe.length, byAi: byAi.length, byWcag, byAxeAndWcag },
          screen: { allSelectors, axeSelectors, aiStatus, aiSelectors, aiEmptyState, wcagSelectors, bothSelectors },
        });

        expect(allSelectors).toEqual(selectorsOf(all));
        expect(axeSelectors).toEqual(selectorsOf(byAxe));
        expect(aiStatus).toBe(countText(byAi.length, true));
        expect(aiSelectors).toEqual(selectorsOf(byAi));
        // O estado vazio aparece só quando a API não devolve nada.
        expect(aiEmptyState).toBe(byAi.length === 0);
        expect(wcagSelectors).toEqual(selectorsOf(byWcag));
        expect(byWcag.every((f) => f.wcag_criteria.includes("1.1.1"))).toBe(true);
        expect(bothSelectors).toEqual(selectorsOf(byAxeAndWcag));
        // 1.4.3 tem um achado confirmado e um que pede confirmação.
        expect(byAxeAndWcag.map((f) => f.needs_review).sort()).toEqual([false, true]);
      });
    },
  );

  test(
    "RF-RA017: a aba \"Aprovados\" lista as regras aprovadas da API, cada uma com \"Aprovado\", sem prometer acessibilidade",
    { annotation: [requirement(PASSED_RULES), requirement(PASSED_CA2)] },
    async ({ browser, request }, testInfo) => {
      const { id, pageId } = report;
      const detail = await getPage(request, id, pageId);
      await withBrowserPage(browser, async (page) => {
        await page.goto(`/auditorias/${id}/paginas/${pageId}`);
        await page.getByRole("tab", { name: /Aprovados/ }).click();
        await expect(page).toHaveURL(/\?aba=aprovados$/);
        const rules = page.getByRole("list", { name: "Regras aprovadas" }).getByRole("listitem");
        await expect(rules.first()).toBeVisible();
        const shownRules = await rules.locator("code").allTextContents();
        const texts = await rules.allTextContents();
        const mainText = (await page.getByRole("main").textContent()) ?? "";
        await attachObserved(testInfo, { api: detail.passed_rules, shownRules, texts });

        expect(detail.passed_rules?.length).toBeGreaterThan(0);
        expect(shownRules).toEqual(detail.passed_rules!.map((rule) => rule.rule_id));
        for (const text of texts) expect(text).toContain(screenTexts.passed);
        expect(mainText).not.toMatch(/acessível|conforme/i);
      });
    },
  );

  test(
    "RF-RA007: o detalhe de cada problema mostra a severidade, o seletor e o trecho de HTML da API",
    { annotation: [requirement(DETAIL_SEVERITY), requirement(DETAIL_ELEMENT)] },
    async ({ browser, request }, testInfo) => {
      const { id, pageId } = report;
      const [findings, catalog] = await Promise.all([
        listFindings(request, id, { filters: { page_id: pageId } }),
        getAxeMessages(request),
      ]);
      await withBrowserPage(browser, async (page) => {
        // O primeiro pelo caminho de quem usa: o link do elemento na lista da página.
        await page.goto(`/auditorias/${id}/paginas/${pageId}`);
        await findingLink(page, findings[0]!.id).click();
        await expect(page).toHaveURL(new RegExp(`/problemas/${findings[0]!.id}$`));

        const observed = [];
        for (const [index, finding] of findings.entries()) {
          const api = await getFinding(request, id, finding.id);
          if (index > 0) await page.goto(`/auditorias/${id}/problemas/${finding.id}`);
          await expect(page.getByRole("heading", { level: 1 })).toHaveText(reportRuleTitle(api, catalog));
          const aside = page.getByRole("complementary", { name: "Detalhes do problema" });
          const definition = (term: string) => aside.locator("dt", { hasText: term }).locator("xpath=following-sibling::dd[1]");
          const shown = {
            id: finding.id,
            severity: ((await definition("Severidade").textContent()) ?? "").trim(),
            element: ((await definition("Elemento").textContent()) ?? "").trim(),
            snippet: (await page.getByRole("region", { name: "Código encontrado" }).locator("code").textContent()) ?? "",
            severityIcon: await definition("Severidade").locator("svg").count(),
          };
          observed.push({ api: { severity: api.severity, selector: api.selector, html_snippet: api.html_snippet }, shown });

          expect(shown.severity).toBe(screenTexts.severity[api.severity]);
          expect(shown.severityIcon).toBe(1);
          expect(shown.element).toBe(api.selector ?? NO_SELECTOR);
          expect(shown.snippet).toBe(api.html_snippet);
        }
        await attachObserved(testInfo, { count: findings.length, observed });
        expect(new Set(findings.map((f) => f.severity)).size).toBe(4);
      });
    },
  );
});

// Telas do relatório com dados reais: as mesmas checagens do RNF-RA001 que o `make e2e` aplica
// às telas com a API simulada (`e2e/tests/a11y.ts`).
interface Screen {
  name: string;
  path: (ids: { id: string; pageId: string; findingId: string }) => string;
  h1: (help: string) => string;
  ready: (page: Page) => Locator;
}

const SCREENS: Screen[] = [
  {
    name: "resumo",
    path: ({ id }) => `/auditorias/${id}`,
    h1: () => `Relatório de ${HOST}`,
    ready: (page) => scoreFigure(page).getByText(`${VARIED_SCORE} de 100`, { exact: true }),
  },
  {
    name: "páginas",
    path: ({ id }) => `/auditorias/${id}/paginas?severidade=critico`,
    h1: () => `Páginas auditadas em ${HOST}`,
    ready: (page) => page.getByText("1 de 1 página", { exact: true }),
  },
  {
    name: "página (problemas)",
    path: ({ id, pageId }) => `/auditorias/${id}/paginas/${pageId}`,
    h1: () => PAGE_TITLE,
    ready: (page) => page.getByText(/^\d+ problemas\.$/),
  },
  {
    name: "página (aprovados)",
    path: ({ id, pageId }) => `/auditorias/${id}/paginas/${pageId}?aba=aprovados`,
    h1: () => PAGE_TITLE,
    ready: (page) => page.getByText(screenTexts.passed, { exact: true }).first(),
  },
  {
    name: "problema",
    path: ({ id, findingId }) => `/auditorias/${id}/problemas/${findingId}`,
    h1: (help) => help,
    ready: (page) => page.getByText("Código encontrado", { exact: true }),
  },
];

test(
  "RF-RA016: download variado com todos os achados públicos, referências e diagnóstico original",
  { annotation: [requirement(EXPORT_COMPLETE), requirement(EXPORT_LOCALIZED), requirement(EXPORT_VERSION), requirement(EXPORT_PUBLIC)] },
  async ({ browser, request }, testInfo) => {
    const { id, pageId, audit } = report;
    const [listed, scannedPage, axeCatalog, wcagCatalog] = await Promise.all([
      listFindings(request, id),
      getPage(request, id, pageId),
      getAxeMessages(request),
      getWcagCriteria(request),
    ]);
    const details = await Promise.all(listed.map(({ id: findingId }) => getFinding(request, id, findingId)));
    const originalById = new Map(details.map(({ id, ...detail }) => [id, detail]));
    await withBrowserPage(browser, async (page) => {
      await page.goto(`/auditorias/${id}`);
      await expect(scoreFigure(page).getByText(`${VARIED_SCORE} de 100`, { exact: true })).toBeVisible();
      const { report: exported, transfer } = await downloadReport(page, id, request, testInfo);
      await attachObserved(testInfo, {
        fixture: FIXTURE,
        transfer,
        audit: { id, revision: exported.audit.revision, score: exported.audit.score },
        pages: exported.pages.map(({ id, url, passed_count }) => ({ id, url, passed_count })),
        findingIds: exported.findings.map(({ id }) => id),
        occurrenceGroups: exported.rule_occurrences,
        criteria: exported.criteria.map(({ id, title, emag }) => ({ id, title, emag })),
      });

      expectExportInterpretation(exported);
      expect(exported.audit).toEqual(audit);
      expect(await getAudit(request, id)).toEqual(audit);
      expect(exported.audit).toMatchObject({
        score: VARIED_SCORE, pages_found: 1, pages_scanned: 1, pages_failed: 0,
        totals_by_severity: { critical: 3, serious: 2, moderate: 1, minor: 1 },
        needs_review_count: 2,
      });
      expect(exported.pages).toHaveLength(1);
      const { passed_rules: passes, ...exportPage } = exported.pages[0]!;
      const { passed_rules: apiPasses, ...apiPage } = scannedPage;
      expect(exportPage).toEqual(apiPage);
      expect(exportPage).toMatchObject({ id: pageId, url: fixtureUrl(FIXTURE), status: "done", http_status: 200, error: null });
      expect(passes?.map(({ display: _display, ...rule }) => rule)).toEqual(apiPasses);
      expect(passes?.map(({ rule_id }) => rule_id)).toEqual(expect.arrayContaining(["document-title", "html-has-lang"]));
      expect(passes?.map(({ rule_id }) => rule_id)).not.toEqual(expect.arrayContaining(["button-name"]));
      expect(passes?.map(({ rule_id }) => rule_id)).not.toEqual(expect.arrayContaining(["meta-viewport"]));

      const expectedRules = [
        ...VARIED_RULES.map(({ id, nodes }) => ({ rule: id, review: false, nodes })),
        { rule: "color-contrast", review: true, nodes: 1 },
        { rule: "server-side-image-map", review: true, nodes: 1 },
      ];
      expect(exported.findings).toHaveLength(9);
      expect(exported.findings.map(({ id }) => id).sort()).toEqual(listed.map(({ id }) => id).sort());
      expect(new Set(exported.findings.map(({ id }) => id)).size).toBe(9);
      expect(exported.rule_occurrences).toHaveLength(expectedRules.length);
      for (const { rule, review, nodes } of expectedRules) {
        const group = exported.findings.filter(({ rule_id, needs_review }) => rule_id === rule && needs_review === review);
        expect(group).toHaveLength(nodes);
        const [occurrence] = exported.rule_occurrences.filter(({ rule_id, needs_review }) => rule_id === rule && needs_review === review);
        expect(occurrence).toMatchObject({ page_id: pageId, source: "axe", findings: nodes, occurrences: nodes });
      }

      const ids = new Set(exported.findings.map(({ id }) => id));
      for (const issue of exported.audit.top_issues) expect(ids.has(issue.sample_finding_id)).toBe(true);
      for (const { display: _display, id: findingId, ...finding } of exported.findings) {
        const { page: _page, audit_id: _audit, occurrences: _occurrences, other_pages: _others, ...original } =
          originalById.get(findingId)! as Omit<(typeof details)[number], "id"> & Record<string, unknown>;
        expect(finding).toEqual(original);
        expect(finding).toMatchObject({ page_id: pageId, source: "axe", confidence: null });
        if (finding.html_snippet !== null) expect(Buffer.byteLength(finding.html_snippet, "utf8")).toBeLessThanOrEqual(2048);
      }

      const references = new Set([
        ...exported.findings.flatMap(({ wcag_criteria }) => wcag_criteria),
        ...(passes ?? []).flatMap(({ wcag_criteria }) => wcag_criteria),
      ]);
      const { data: criteria, ...wcagAttribution } = wcagCatalog;
      const applicable = criteria.filter(({ id }) => references.has(id));
      expect(exported.criteria).toEqual(applicable);
      expect(new Set(exported.criteria.map(({ id }) => id)).size).toBe(applicable.length);
      expect(exported.catalogs.wcag).toEqual(wcagAttribution);
      expect(exported.catalogs.axe_messages.content_version).toBe(axeCatalog.content_version);
      expectPublicFields(exported);

      const image: ExportFinding = exported.findings.find(({ rule_id }) => rule_id === "image-alt")!;
      const translation = axeCatalog.messages.find(({ rule_id }) => rule_id === "image-alt")!;
      const nonText = applicable.find(({ id }) => id === "1.1.1")!;
      expect(image.wcag_criteria).toContain("1.1.1");
      expect(nonText.title).toBe("Conteúdo Não Textual");
      expect(nonText.emag.map(({ id }) => id)).toEqual(["3.6", "3.7", "6.1", "6.8"]);
      expect(image.display).toMatchObject({
        title: { text: translation.title, lang: null },
        how_to_fix: { text: translation.how_to_fix, review: false },
        who_is_affected: { kind: "criteria", items: [{ id: "1.1.1", label: `1.1.1 ${nonText.title}`, text: nonText.who_is_affected }] },
      });
      expect(image.message).toContain("Element does not have an alt attribute");
      expect(image.html_snippet).toContain("<img");
      await page.goto(`/auditorias/${id}/problemas/${image.id}`);
      await expect(page.getByRole("heading", { level: 1, name: translation.title })).toBeVisible();
      await expect(page.getByText(translation.how_to_fix, { exact: true })).toBeVisible();
      await expect(page.getByText(nonText.who_is_affected, { exact: true })).toBeVisible();
      await expect(page.locator('[lang="en"]').filter({ hasText: "Element does not have an alt attribute" })).toBeVisible();
    });
  },
);

test(
  "RF-RA016: relatório interrompido e UUID inexistente recusam exportação sem anexo",
  { annotation: [requirement(EXPORT_UNAVAILABLE), requirement(EXPORT_MISSING)] },
  async ({ browser, request }, testInfo) => {
    const fixture = `sempre-503/${randomUUID()}`;
    const { id } = await createAudit(request, fixtureUrl(fixture), { clientIp: newClientIp() });
    const audit = await waitForAuditEnd(request, id);
    expect(audit).toMatchObject({ status: "failed", pages_scanned: 0, pages_failed: 1, error: { http_status: 503 } });
    const hitsBefore = await fixtureHits(request, fixture);
    expect(hitsBefore).toBeGreaterThan(0);

    await withBrowserPage(browser, async (page) => {
      await page.goto(`/auditorias/${id}`);
      await expect(page.getByText("A varredura parou", { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Auditar de novo" })).toBeVisible();
      await expect(page.getByRole("button", { name: EXPORT_ACTION, exact: true })).toHaveCount(0);
    });

    const failed = await request.get(`${env.apiUrl}${exportPath(id)}`);
    const missing = await request.get(`${env.apiUrl}${exportPath(randomUUID())}`);
    const failedBody: unknown = await failed.json();
    const missingBody: unknown = await missing.json();
    const hitsAfter = await fixtureHits(request, fixture);
    await attachObserved(testInfo, {
      fixture, id, audit: audit.status, hitsBefore, hitsAfter,
      failed: { status: failed.status(), body: failedBody },
      missing: { status: missing.status(), body: missingBody },
    });
    expect(failed.status()).toBe(409);
    expect(failedBody).toEqual({
      error: { code: "export_not_ready", message: "O relatório completo só pode ser exportado quando a auditoria termina com resultado. Se ela ainda está em andamento, aguarde a conclusão; se foi interrompida ou cancelada, audite de novo." },
    });
    expect(missing.status()).toBe(404);
    expect(missingBody).toEqual({
      error: { code: "audit_not_found", message: "Auditoria não encontrada. Confira o endereço do relatório." },
    });
    for (const response of [failed, missing]) expect(response.headers()["content-disposition"]).toBeUndefined();
    expect(hitsAfter).toBe(hitsBefore);
  },
);


test.describe("RNF-RA001: telas do relatório com dados reais", () => {
  for (const screen of SCREENS) {
    test(
      `${screen.name}: sem violações do axe nos temas e sem rolagem horizontal`,
      { annotation: requirement(A11Y) },
      async ({ browser, request }, testInfo) => {
        const { id, pageId } = report;
        // O achado que pede confirmação mostra também o selo de revisão.
        const [review] = await listFindings(request, id, { filters: { page_id: pageId, needs_review: true } });
        const [finding, catalog] = await Promise.all([
          getFinding(request, id, review!.id),
          getAxeMessages(request),
        ]);
        const path = screen.path({ id, pageId, findingId: finding.id });
        const h1Name = screen.h1(reportRuleTitle(finding, catalog));

        await withBrowserPage(browser, async (page) => {
          const open = async () => {
            await page.goto(path);
            await expect(page.getByRole("heading", { level: 1, name: h1Name })).toBeVisible();
            await expect(screen.ready(page)).toBeVisible();
          };
          const axe: Record<string, string[]> = {};
          // Partes do logotipo abaixo de 3:1 (o axe não mede SVG; ver `headerLogoContrast`).
          const logo: Record<string, { found: number; failing: unknown[] }> = {};
          for (const media of A11Y_MEDIA) {
            await emulateOnly(page, media);
            await open();
            await revealAll(page);
            axe[JSON.stringify(media)] = await axeViolations(page);
            const parts = await headerLogoContrast(page);
            logo[JSON.stringify(media)] = { found: parts.length, failing: belowContrast(parts, 3) };
          }
          const reflow = await reflowOverflow(page, open);
          const audit = await getAudit(request, id);
          await attachObserved(testInfo, { path, status: audit.status, axe, logo, reflow });

          for (const [media, violations] of Object.entries(axe)) expect(violations, media).toEqual([]);
          for (const [media, { found, failing }] of Object.entries(logo)) {
            expect(found, `logo ${media}: partes encontradas`).toBeGreaterThan(LOGO_MIN_PARTS);
            expect(failing, `logo ${media}`).toEqual([]);
          }
          expectNoHorizontalScroll(reflow);
        });
      },
    );
  }
});
