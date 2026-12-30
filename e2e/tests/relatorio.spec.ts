import { readFile } from "node:fs/promises";
import { expect, test, type Download, type Page, type Route } from "@playwright/test";
import {
  A11Y_MEDIA,
  axeViolations,
  emulateOnly,
  expectNoHorizontalScroll,
  horizontalOverflow,
  reflowOverflow,
  revealAll,
} from "./a11y.js";
import { AUDIT_ID, AXE_MESSAGES_PATH, PAGE_ID, PhoenixMock, WCAG_CATALOG, WCAG_CRITERIA_PATH, ZERO, fulfillAxeMessages, fulfillWcagCriteria, progress, summary } from "./simulado.js";

// Telas do relatório (M2, feat/tela-relatorio) com a API e o canal simulados: resumo
// (RF-RA005), páginas (RF-RA006), uma página com as abas Problemas e Aprovados (RF-RA006,
// RF-RA017), detalhe do problema (RF-RA007), barreira de login (RF-RA028) e a falha com
// "Auditar de novo" (RF-RA029). Axe nos temas e com forced-colors, h1 igual ao título, teclado,
// 320px, zoom de 200%, espaçamento de texto e movimento.

const FINDING_ID = "5e6f7a8b-9c0d-4e1f-a2b3-c4d5e6f7a8b9";
const FINDING_2 = "6f7a8b9c-0d1e-4f2a-b3c4-d5e6f7a8b9c0";
const NEW_ID = "11111111-2222-4333-8444-555555555555";

const REPORT = `/auditorias/${AUDIT_ID}`;
const PAGES = `/auditorias/${AUDIT_ID}/paginas`;
const PAGE = `/auditorias/${AUDIT_ID}/paginas/${PAGE_ID}`;
const FINDING = `/auditorias/${AUDIT_ID}/problemas/${FINDING_ID}`;

const LOGIN_WALL = "Esta página pede login. O Rampa auditou a tela de entrada; áreas logadas ainda não são cobertas.";
const DISCLAIMER =
  "A verificação automática não garante conformidade e não substitui a avaliação com pessoas e tecnologias assistivas.";
const SCORE_LABEL = "Indicador de problemas encontrados automaticamente";
const SCORE_DESCRIPTION = "Achados que pedem confirmação manual ficam fora do cálculo.";

const done = progress({
  status: "completed",
  pages_scanned: 1,
  totals_by_severity: { ...ZERO, critical: 2, serious: 1 },
  needs_review_count: 1,
});

interface Options {
  loginWall?: boolean;
  /** Resposta do `POST /api/audits` ("Auditar de novo"). */
  create?: { status: number; json: unknown };
  /** Estado da auditoria (canal e resumo); padrão: concluída. */
  state?: ReturnType<typeof progress>;
  score?: number | null;
  findings?: typeof findings;
}

function pageSummary(loginWall: boolean) {
  return {
    id: PAGE_ID,
    url: loginWall ? "https://exemplo.com.br/painel" : "https://exemplo.com.br/servicos/agendamento-online",
    final_url: loginWall ? "https://exemplo.com.br/entrar" : "https://exemplo.com.br/servicos/agendamento-online",
    title: "Agendamento on-line de serviços da prefeitura",
    status: "done",
    http_status: 200,
    error: null,
    login_wall: loginWall,
    scanned_at: new Date().toISOString(),
    counts_by_severity: { ...ZERO, critical: 2, serious: 1 },
    needs_review_count: 1,
    passed_count: 2,
  };
}

const findings = [
  {
    id: FINDING_ID,
    page_id: PAGE_ID,
    source: "axe",
    rule_id: "image-alt",
    help: "Images must have alternative text",
    wcag_criteria: ["1.1.1"],
    severity: "critical",
    needs_review: false,
    confidence: null,
    selector: "main > section.mapa-dos-postos-de-vacinacao-da-cidade > img.mapa-interativo-grande",
    html_snippet: '<img class="mapa-interativo-grande" src="/imagens/mapa-dos-postos-de-vacinacao-da-cidade-2026.png">',
    message: "Fix any of the following:\n  Element does not have an alt attribute",
  },
  {
    id: FINDING_2,
    page_id: PAGE_ID,
    source: "axe",
    rule_id: "image-alt",
    help: "Images must have alternative text",
    wcag_criteria: ["1.1.1"],
    severity: "critical",
    needs_review: false,
    confidence: null,
    selector: "footer img",
    html_snippet: '<img src="selo.png">',
    message: "Fix any of the following:\n  Element does not have an alt attribute",
  },
  {
    id: "7a8b9c0d-1e2f-4a3b-8c4d-e5f6a7b8c9d0",
    page_id: PAGE_ID,
    source: "axe",
    rule_id: "color-contrast",
    help: "Elements must meet minimum color contrast ratio thresholds",
    wcag_criteria: ["1.4.3"],
    severity: "serious",
    needs_review: true,
    confidence: null,
    selector: "footer p.legal",
    html_snippet: '<p class="legal">Texto do rodapé</p>',
    message: "Fix any of the following:\n  Element has insufficient color contrast",
  },
];

async function mockReport(page: Page, options: Options = {}) {
  const loginWall = options.loginWall ?? false;
  const current = options.state ?? done;
  const currentFindings = options.findings ?? findings;
  await new PhoenixMock({ revision: 4, progress: current }).install(page);
  const audit = {
    ...summary(4, current),
    page_limit: current.pages_found,
    score: options.score ?? null,
    login_wall_pages: loginWall ? 1 : 0,
    needs_review_by_severity: { ...ZERO, serious: 1 },
    top_issues: [
      {
        rule_id: "image-alt",
        help: "Images must have alternative text",
        wcag_criteria: ["1.1.1"],
        severity: "critical",
        pages_affected: 1,
        occurrences: 2,
        sample_finding_id: FINDING_ID,
      },
    ],
  };
  const scannedPage = {
    ...pageSummary(loginWall),
    counts_by_severity: current.totals_by_severity,
    needs_review_count: current.needs_review_count,
  };
  const detail = {
    ...scannedPage,
    axe_version: "4.11.0",
    passed_rules: [
      { rule_id: "html-has-lang", help: "<html> element must have a lang attribute", wcag_criteria: ["3.1.1"], nodes_total: 1 },
      { rule_id: "document-title", help: "Documents must have <title> element to aid in navigation", wcag_criteria: ["2.4.2"], nodes_total: 1 },
    ],
  };
  const findingDetail = {
    ...findings[0],
    audit_id: AUDIT_ID,
    inserted_at: new Date().toISOString(),
    help_url: "https://dequeuniversity.com/rules/axe/4.11/image-alt",
    nodes_total: 2,
    axe_version: "4.11.0",
    who_is_affected: null,
    how_to_fix: null,
    ai_reason: null,
    ai_suggestion: null,
    ai_model: null,
    prompt_version: null,
    page: { id: PAGE_ID, url: detail.url, final_url: detail.final_url, title: detail.title },
    occurrences: { page: 2, audit: 2 },
    other_pages: [],
  };
  const posts: unknown[] = [];
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/api/audits" && route.request().method() === "POST") {
      posts.push(route.request().postDataJSON());
      const create = options.create ?? { status: 202, json: { id: NEW_ID } };
      return route.fulfill({ status: create.status, json: create.json });
    }
    if (path === WCAG_CRITERIA_PATH) return fulfillWcagCriteria(route);
    if (path === AXE_MESSAGES_PATH) return fulfillAxeMessages(route);
    if (path === `/api/audits/${NEW_ID}`) return route.fulfill({ json: { ...summary(1, progress({ status: "queued" })), id: NEW_ID } });
    if (path === `/api/audits/${NEW_ID}/pages`) return route.fulfill({ json: { data: [] } });
    if (path === `/api/audits/${AUDIT_ID}`) return route.fulfill({ json: audit });
    if (path === `/api/audits/${AUDIT_ID}/pages`) return route.fulfill({ json: { data: [scannedPage] } });
    if (path === `/api/audits/${AUDIT_ID}/pages/${PAGE_ID}`) return route.fulfill({ json: detail });
    if (path === `/api/audits/${AUDIT_ID}/findings`) {
      const severity = url.searchParams.get("severity");
      const data = severity ? currentFindings.filter((f) => f.severity === severity) : currentFindings;
      const cursor = url.searchParams.get("cursor");
      const start = cursor ? 50 : 0;
      return route.fulfill({
        json: {
          data: data.slice(start, start + 50),
          next_cursor: start + 50 < data.length ? "segunda-pagina" : null,
          total: cursor ? null : data.length,
        },
      });
    }
    if (path === `/api/audits/${AUDIT_ID}/findings/${FINDING_ID}`) return route.fulfill({ json: findingDetail });
    return route.fulfill({ status: 404, json: { error: { code: "not_found", message: "?" } } });
  });
  return { posts };
}

const SCREENS = [
  { name: "resumo", path: REPORT, h1: "Relatório de exemplo.com.br", ready: "Problemas confirmados" },
  { name: "páginas", path: PAGES, h1: "Páginas auditadas em exemplo.com.br", ready: "1 de 1 página" },
  { name: "página (problemas)", path: PAGE, h1: "Agendamento on-line de serviços da prefeitura", ready: "3 problemas." },
  { name: "página (aprovados)", path: `${PAGE}?aba=aprovados`, h1: "Agendamento on-line de serviços da prefeitura", ready: "html-has-lang" },
  { name: "problema", path: FINDING, h1: "Images must have alternative text", ready: "Código encontrado" },
] as const;

function scoreFigure(page: Page) {
  return page.getByRole("figure").filter({ hasText: SCORE_LABEL });
}

for (const screen of SCREENS) {
  test.describe(`Relatório: ${screen.name}`, () => {
    const score = screen.path === REPORT ? 85 : null;
    for (const media of A11Y_MEDIA) {
      test(`sem violações do axe (${JSON.stringify(media)})`, async ({ page }) => {
        await emulateOnly(page, media);
        await mockReport(page, { loginWall: true, score });
        await page.goto(screen.path);
        await expect(page.getByRole("heading", { level: 1, name: screen.h1 })).toBeVisible();
        await expect(page.getByText(screen.ready, { exact: true }).first()).toBeVisible();
        if (score !== null) await expect(scoreFigure(page).getByText(`${score} de 100`, { exact: true })).toBeVisible();
        await revealAll(page);
        expect(await axeViolations(page)).toEqual([]);
      });
    }

    test("h1 igual ao título e marcos", async ({ page }) => {
      await mockReport(page);
      await page.goto(screen.path);
      await expect(page.getByRole("heading", { level: 1, name: screen.h1 })).toBeVisible();
      await expect(page).toHaveTitle(`${screen.h1} – Rampa`);
      await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
      await expect(page.getByRole("main")).toHaveAttribute("id", "conteudo");
      await expect(page.getByRole("navigation", { name: "Principal" })).toBeVisible();
      await expect(page.getByRole("contentinfo")).toBeVisible();
    });

    test("320px, zoom de 200% e espaçamento de texto não criam rolagem horizontal", async ({ page }) => {
      await mockReport(page, { loginWall: true, score });
      const reflow = await reflowOverflow(page, async () => {
        await page.goto(screen.path);
        await expect(page.getByText(screen.ready, { exact: true }).first()).toBeVisible();
        if (score !== null) await expect(scoreFigure(page).getByText(`${score} de 100`, { exact: true })).toBeVisible();
      });
      expectNoHorizontalScroll(reflow);
      await expect(page.getByRole("heading", { level: 1, name: screen.h1 })).toBeVisible();
    });
  });
}

test.describe("Relatório: comportamento", () => {
  test("Pontuação CA1.2: resumo mostra número, rótulo, faixa, texto de apoio e aviso", async ({ page }, testInfo) => {
    await mockReport(page, { score: 85 });
    await page.goto(REPORT);
    const indicator = scoreFigure(page);
    await expect(indicator.getByText("85 de 100", { exact: true })).toBeVisible();
    await expect(indicator.getByText(SCORE_LABEL, { exact: true })).toBeVisible();
    await expect(indicator.getByText("Bom", { exact: true })).toBeVisible();
    await expect(indicator.getByText(SCORE_DESCRIPTION, { exact: true })).toBeVisible();
    const disclaimer = page.getByText(DISCLAIMER, { exact: true });
    await expect(disclaimer).toBeVisible();
    const ring = indicator.locator("svg");
    await expect(ring).toHaveAttribute("aria-hidden", "true");
    await expect(ring).toHaveAttribute("focusable", "false");
    await testInfo.attach("resumo-com-pontuacao", {
      body: [await indicator.ariaSnapshot(), await disclaimer.innerText()].join("\n"),
      contentType: "text/plain",
    });
  });

  test("Pontuação CA1.3a: zero é um valor visível no resumo", async ({ page }, testInfo) => {
    await mockReport(page, { score: 0 });
    await page.goto(REPORT);
    const indicator = scoreFigure(page);
    await expect(indicator.getByText("0 de 100", { exact: true })).toBeVisible();
    await expect(indicator.getByText(SCORE_LABEL, { exact: true })).toBeVisible();
    await expect(indicator.getByText("Barreiras graves", { exact: true })).toBeVisible();
    await testInfo.attach("pontuacao-zero", { body: await indicator.ariaSnapshot(), contentType: "text/plain" });
  });

  test("Pontuação CA2.1: resumo de 98 mantém duas páginas analisadas e uma com falha", async ({ page }, testInfo) => {
    const state = progress({
      status: "completed",
      pages_found: 3,
      pages_scanned: 2,
      pages_failed: 1,
      totals_by_severity: { ...ZERO, serious: 1 },
    });
    await mockReport(page, { score: 98, state });
    await page.goto(REPORT);
    const indicator = scoreFigure(page);
    const analyzed = page.getByRole("term").filter({ hasText: /^Páginas analisadas$/ });
    const failed = page.getByRole("term").filter({ hasText: /^Páginas com falha$/ });
    const analyzedCount = analyzed.locator("xpath=following-sibling::dd[1]");
    const failedCount = failed.locator("xpath=following-sibling::dd[1]");
    await expect(indicator.getByText("98 de 100", { exact: true })).toBeVisible();
    await expect(analyzedCount).toHaveText("2");
    await expect(failedCount).toHaveText("1");
    await testInfo.attach("resumo-com-falha-parcial", {
      body: [await indicator.ariaSnapshot(), await analyzed.ariaSnapshot(), await analyzedCount.ariaSnapshot(), await failed.ariaSnapshot(), await failedCount.ariaSnapshot()].join("\n"),
      contentType: "text/plain",
    });
  });

  test("Pontuação CA2.3b: relatório legado nulo continua consultável sem indicador ao reabrir", async ({ page }, testInfo) => {
    await mockReport(page, { score: null });
    await page.goto(REPORT);
    await expect(page.getByRole("heading", { level: 1, name: "Relatório de exemplo.com.br" })).toBeVisible();
    await expect(page.getByText(DISCLAIMER, { exact: true })).toBeVisible();
    await expect(page.getByRole("figure", { includeHidden: true })).toHaveCount(0);
    await expect(page.getByText(SCORE_LABEL, { exact: true })).toHaveCount(0);
    await expect(page.getByText(/^\d{1,3} de 100$/)).toHaveCount(0);

    await page.reload();
    const table = page.getByRole("table", { name: "Problemas confirmados e para confirmar, por severidade" });
    await expect(table.getByRole("row", { name: "Total 3 1", exact: true })).toBeVisible();
    await expect(page.getByText(DISCLAIMER, { exact: true })).toBeVisible();
    await expect(page.getByRole("figure", { includeHidden: true })).toHaveCount(0);
    await expect(page.getByText(SCORE_LABEL, { exact: true })).toHaveCount(0);
    await expect(page.getByText(/^\d{1,3} de 100$/)).toHaveCount(0);
    await testInfo.attach("relatorio-legado-reaberto", { body: await table.ariaSnapshot(), contentType: "text/plain" });
  });

  test("RF-RA005 e RF-RA028: resumo com o aviso fixo, a barreira de login (ícone e texto) e os totais separados", async ({ page }) => {
    await mockReport(page, { loginWall: true });
    await page.goto(REPORT);
    await expect(page.getByText(DISCLAIMER)).toBeVisible();
    const notice = page.locator(".rp-notice", { hasText: LOGIN_WALL });
    await expect(notice).toBeVisible();
    await expect(notice.locator("svg")).toBeVisible();
    const table = page.getByRole("table", { name: "Problemas confirmados e para confirmar, por severidade" });
    await expect(table.getByRole("row", { name: /Sério/ })).toContainText("1");
    await expect(page.getByText("Indicador de problemas encontrados automaticamente")).toHaveCount(0);
  });

  test("RF-RA028: sem barreira, nem resumo nem página mostram o aviso", async ({ page }) => {
    await mockReport(page, { loginWall: false });
    await page.goto(REPORT);
    await expect(page.getByText(DISCLAIMER)).toBeVisible();
    await expect(page.getByText(LOGIN_WALL)).toHaveCount(0);
    await page.goto(PAGE);
    await expect(page.getByText("3 problemas.")).toBeVisible();
    await expect(page.getByText(LOGIN_WALL)).toHaveCount(0);
  });

  test("teclado: ordem do Tab no resumo com indicador, com anel de foco visível", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mockReport(page, { score: 85 });
    await page.goto(REPORT);
    await expect(scoreFigure(page).getByText("85 de 100", { exact: true })).toBeVisible();
    const order = [
      ["link", "Pular para o conteúdo"],
      ["link", "Rampa, página inicial"],
      ["link", "Nova auditoria"],
      ["button", "Auditar de novo"],
      ["button", "Exportar JSON"],
      ["link", "Ver páginas e problemas"],
      ["region", "Problemas confirmados e para confirmar, por severidade"],
      ["link", "Ver detalhes do problema Images must have alternative text"],
    ] as const;
    for (const [role, name] of order) {
      await page.keyboard.press("Tab");
      await expect(page.getByRole(role, { name })).toBeFocused();
      const outline = await page.evaluate(() => {
        const style = getComputedStyle(document.activeElement as Element);
        return { width: parseFloat(style.outlineWidth), style: style.outlineStyle };
      });
      expect(outline.style).not.toBe("none");
      expect(outline.width).toBeGreaterThanOrEqual(2);
    }
  });

  test("RF-RA006: filtro na URL, link da página leva o filtro, e o foco vai para o h1 da página", async ({ page }) => {
    await mockReport(page);
    await page.goto(PAGES);
    await page.getByRole("combobox", { name: "Severidade" }).selectOption("critico");
    await expect(page).toHaveURL(/\?severidade=critico$/);
    await expect(page.getByRole("status")).toHaveText("1 de 1 página");
    const link = page.getByRole("link", { name: "Agendamento on-line de serviços da prefeitura" });
    await expect(link).toHaveAttribute("href", `${PAGE}?severidade=critico`);
    await link.focus();
    await page.keyboard.press("Enter");
    const h1 = page.getByRole("heading", { level: 1, name: "Agendamento on-line de serviços da prefeitura" });
    await expect(h1).toBeFocused();
    await expect(page.getByRole("combobox", { name: "Severidade" })).toHaveValue("critico");
    await expect(page.getByRole("status")).toHaveText("2 problemas com estes filtros.");
  });

  test("RF-RA006: filtros da página pelo teclado; setas trocam de aba; RF-RA017: 'Aprovado' por regra", async ({ page }) => {
    await mockReport(page);
    await page.goto(PAGE);
    await expect(page.getByText("3 problemas.")).toBeVisible();
    await page.getByRole("combobox", { name: "Severidade" }).selectOption("serio");
    await page.getByRole("textbox", { name: "Critério WCAG" }).fill("1.4.3");
    await page.getByRole("textbox", { name: "Critério WCAG" }).press("Enter");
    await expect(page).toHaveURL(/\?severidade=serio&wcag=1\.4\.3$/);
    await expect(page.getByRole("status")).toHaveText("1 problema com estes filtros.");
    await expect(page.getByRole("textbox", { name: "Critério WCAG" })).toBeFocused();

    await page.getByRole("tab", { name: /Problemas/ }).focus();
    await page.keyboard.press("ArrowRight");
    const passed = page.getByRole("tab", { name: /Aprovados/ });
    await expect(passed).toBeFocused();
    await expect(passed).toHaveAttribute("aria-selected", "true");
    await expect(page).toHaveURL(/aba=aprovados/);
    const rules = page.getByRole("list", { name: "Regras aprovadas" }).getByRole("listitem");
    await expect(rules).toHaveCount(2);
    for (const rule of await rules.all()) await expect(rule).toContainText("Aprovado");
    await expect(page.locator("main")).not.toContainText(/acessível|conforme/i);
  });

  test("RF-RA007: do card ao detalhe do problema, com o foco no h1 e o trecho de código sem rolar a tela", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await mockReport(page);
    await page.goto(PAGE);
    await page.getByRole("link", { name: /Ver o problema no elemento main > section/ }).click();
    const h1 = page.getByRole("heading", { level: 1, name: "Images must have alternative text" });
    await expect(h1).toBeFocused();
    await expect(h1).toHaveAttribute("lang", "en");
    await expect(page.getByRole("complementary", { name: "Detalhes do problema" })).toContainText(
      "Automática (axe-core 4.11.0, regra image-alt)",
    );
    await expect(page.locator("pre code")).toContainText("mapa-dos-postos-de-vacinacao-da-cidade-2026.png");
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
  });

  test("RF-RA029: 'Auditar de novo' no relatório concluído leva ao progresso da nova auditoria", async ({ page }) => {
    const { posts } = await mockReport(page);
    await page.goto(REPORT);
    await page.getByRole("button", { name: "Auditar de novo" }).click();
    await expect(page).toHaveURL(new RegExp(`/auditorias/${NEW_ID}$`));
    await expect(page.getByRole("heading", { level: 1, name: "Auditando exemplo.com.br" })).toBeFocused();
    expect(posts).toEqual([{ url: "https://exemplo.com.br/", page_limit: 1 }]);
  });

  test("RF-RA029: na tela de falha, a mensagem da API e 'Auditar de novo'; o 429 mostra o horário de liberação", async ({ page }) => {
    const failed = progress({
      status: "failed",
      pages_failed: 1,
      error: { code: "http_error", http_status: 404, message: "A página não foi encontrada (HTTP 404). Confira o endereço." },
    });
    const retryAfter = new Date(Date.now() + 45 * 60_000).toISOString();
    await mockReport(page, {
      state: failed,
      create: { status: 429, json: { error: { code: "rate_limited", message: "Limite.", retry_after: retryAfter } } },
    });
    await page.goto(REPORT);
    await expect(page.getByRole("heading", { level: 1, name: "A auditoria de exemplo.com.br parou" })).toBeVisible();
    await expect(page.getByText("A página não foi encontrada (HTTP 404). Confira o endereço.")).toBeVisible();
    const again = page.getByRole("button", { name: "Auditar de novo" });
    expect(await axeViolations(page)).toEqual([]);
    await again.click();
    const alert = page.getByRole("alert");
    await expect(alert).toContainText(/Você atingiu o limite de auditorias por hora\. Tente de novo a partir (das|de) /);
    await expect(again).toBeFocused();
    await expect(page).toHaveURL(new RegExp(`${REPORT}$`));
    expect(await axeViolations(page)).toEqual([]);
  });

  test("movimento: com movimento, as seções aparecem ao rolar; com movimento reduzido, já estão prontas", async ({ page }) => {
    await mockReport(page);
    await page.goto(REPORT);
    const top = page.locator("section", { has: page.getByRole("heading", { name: "Os problemas mais frequentes" }) });
    await expect(top).toHaveClass(/rp-reveal/);
    await top.scrollIntoViewIfNeeded();
    await expect(top).toHaveClass(/is-in/);
    await expect(top).toHaveCSS("opacity", "1");

    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.reload();
    await expect(page.getByText("Problemas confirmados", { exact: true })).toBeVisible();
    await expect(top).not.toHaveClass(/rp-reveal/);
    await expect(top).toHaveCSS("opacity", "1");
  });
});

const EXPORT_PATH = `/api/audits/${AUDIT_ID}/export.json`;
const EXPORT_NAME = `rampa-auditoria-${AUDIT_ID}.json`;
const EXPORT_ACTION = "Exportar JSON";
const EXPORT_BUSY = "Preparando JSON…";
const EXPORT_STARTED = "Preparando o arquivo JSON do relatório.";
const EXPORT_DONE = "Arquivo preparado. O download foi iniciado.";
const EXPORT_MISSING = "Auditoria não encontrada. Confira o endereço do relatório.";
const EXPORT_UNAVAILABLE =
  "Não conseguimos gerar o arquivo JSON agora. Seu relatório continua salvo. Tente de novo em alguns minutos.";
const EXPORT_NETWORK = "Não conseguimos falar com o Rampa. Confira a sua conexão e tente de novo.";
const EXPORT_INCOMPLETE =
  "O arquivo JSON chegou incompleto, então o download não foi iniciado. Tente de novo.";
const PAGE_ERROR = { code: "http_error", http_status: 503, message: "A página respondeu com um erro HTTP e não foi analisada." };
const EXPORT_TIMESTAMP = "2026-12-03T13:48:57Z";

function exportFinding(finding: (typeof findings)[number]) {
  return {
    ...finding,
    inserted_at: EXPORT_TIMESTAMP,
    help_url: null,
    nodes_total: null,
    axe_version: "4.11.0",
    who_is_affected: null,
    how_to_fix: null,
    ai_reason: null,
    ai_suggestion: null,
    ai_model: null,
    prompt_version: null,
    display: { title: { text: finding.help, lang: "en" }, how_to_fix: null, who_is_affected: null },
  };
}

function exportFixture(state = done, score: number | null = null, items = findings, collected = true) {
  const { data: criteria, ...wcag } = WCAG_CATALOG;
  const occurrences = new Map<string, { page_id: string; rule_id: string; severity: string; source: string; needs_review: boolean; findings: number; occurrences: number }>();
  for (const { page_id, rule_id, severity, source, needs_review } of items) {
    const key = `${rule_id}:${needs_review}`;
    const count = (occurrences.get(key)?.findings ?? 0) + 1;
    occurrences.set(key, { page_id, rule_id, severity, source, needs_review, findings: count, occurrences: count });
  }
  const scanned = {
    ...pageSummary(false),
    counts_by_severity: state.totals_by_severity,
    needs_review_count: state.needs_review_count,
    passed_count: collected ? 0 : null,
    passed_rules: collected ? [] : null,
    axe_version: collected ? "4.11.0" : null,
  };
  const pages: Array<Omit<typeof scanned, "error" | "final_url"> & {
    error: typeof PAGE_ERROR | null;
    final_url: string | null;
  }> = [scanned];
  return {
    schema_version: "1",
    exported_at: EXPORT_TIMESTAMP,
    locale: "pt-BR",
    disclaimer: DISCLAIMER,
    score_label: SCORE_LABEL,
    audit: {
      ...summary(4, state),
      page_limit: state.pages_found,
      score,
      needs_review_by_severity: items.filter((item) => item.needs_review).reduce((totals, item) => {
        const severity = item.severity as keyof typeof ZERO;
        return { ...totals, [severity]: totals[severity] + 1 };
      }, ZERO),
    },
    pages,
    findings: items.map(exportFinding),
    rule_occurrences: [...occurrences.values()],
    criteria: criteria.filter((criterion) => items.some((item) => item.wcag_criteria.includes(criterion.id))),
    catalogs: {
      wcag,
      axe_messages: {
        content_version: "000000000001",
        editorial_version: "2026-11-30",
        source: { package: "axe-core", version: "4.11.0", locale: "pt_BR", license: "MPL-2.0" },
      },
    },
  };
}

function exportButton(page: Page) {
  return page.getByRole("button", { name: /^(Exportar JSON|Preparando JSON…)$/ });
}

function exportStatus(page: Page) {
  return exportButton(page).locator("..").getByRole("status");
}

function holdExportResponse() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

function fulfillExport(route: Route, body: string, length = Buffer.byteLength(body)) {
  return route.fulfill({
    status: 200,
    headers: {
      "content-type": "application/json",
      "content-length": String(length),
      "content-disposition": `attachment; filename="${EXPORT_NAME}"`,
    },
    body,
  });
}

async function readExport(download: Download, expectedBody: string) {
  expect(download.suggestedFilename()).toBe(EXPORT_NAME);
  expect(await download.failure()).toBeNull();
  const bytes = await readFile(await download.path());
  expect(bytes).toEqual(Buffer.from(expectedBody, "utf8"));
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as ReturnType<typeof exportFixture>;
}

async function downloadExport(page: Page, body: string) {
  const pending = page.waitForEvent("download");
  await exportButton(page).click();
  return readExport(await pending, body);
}

test.describe("RF-RA016: exportar no resumo", () => {
  test("CA1.2: exportação não envia o filtro nem o cursor da lista de 51 achados", async ({ page }, testInfo) => {
    const items = Array.from({ length: 51 }, (_, i) => ({
      ...(i >= 49 ? findings[2]! : findings[0]!),
      id: `5e6f7a8b-9c0d-4e1f-a2b3-${String(i).padStart(12, "0")}`,
      selector: `main .ocorrencia-${i + 1}`,
    }));
    const state = progress({
      status: "completed",
      pages_scanned: 1,
      totals_by_severity: { ...ZERO, critical: 49 },
      needs_review_count: 2,
    });
    const body = JSON.stringify(exportFixture(state, 90, items));
    const { posts } = await mockReport(page, { state, score: 90, findings: items });
    const requests: { method: string; path: string; query: string }[] = [];
    await page.route(`**${EXPORT_PATH}*`, (route) => {
      const { pathname, search } = new URL(route.request().url());
      requests.push({ method: route.request().method(), path: pathname, query: search });
      return fulfillExport(route, body);
    });
    await page.goto(PAGE);
    await expect(page.getByText("Mostrando 50 de 51", { exact: false })).toBeVisible();
    const cursorRequest = page.waitForRequest(
      (request) => new URL(request.url()).searchParams.get("cursor") === "segunda-pagina",
    );
    await page.getByRole("button", { name: "Mostrar mais problemas", exact: true }).click();
    expect(new URL((await cursorRequest).url()).searchParams.get("page_id")).toBe(PAGE_ID);
    await expect(page.getByText("Mostrando 51 de 51", { exact: false })).toBeVisible();
    await page.getByRole("combobox", { name: "Severidade" }).selectOption("serio");
    await page.getByRole("button", { name: "Filtrar", exact: true }).click();
    await expect(page.getByRole("status")).toHaveText("2 problemas com estes filtros.");
    await expect(page).toHaveURL(/\?severidade=serio$/);
    const filteredUrl = page.url();
    await page.getByRole("link", { name: "Relatório de exemplo.com.br", exact: true }).click();
    const file = await downloadExport(page, body);
    const ids = file.findings.map((finding) => finding.id);
    expect(ids).toEqual(items.map((item) => item.id));
    expect(new Set(ids).size).toBe(51);
    expect(file.findings.filter((finding) => finding.needs_review)).toHaveLength(2);
    expect(file.audit.totals_by_severity).toEqual({ ...ZERO, critical: 49 });
    expect(requests).toEqual([{ method: "GET", path: EXPORT_PATH, query: "" }]);
    expect(posts).toEqual([]);
    await testInfo.attach("filtro-e-exportacao-simulada", {
      body: JSON.stringify({ filteredUrl, cursor: "segunda-pagina", ids, requests }),
      contentType: "application/json",
    });
  });

  test("CA1.3: cobertura parcial no resumo e no arquivo simulado", async ({ page }, testInfo) => {
    const state = progress({ status: "completed", pages_found: 2, pages_scanned: 1, pages_failed: 1 });
    const fixture = exportFixture(state, 100, []);
    fixture.pages.push({
      ...fixture.pages[0]!,
      id: NEW_ID,
      url: "https://exemplo.com.br/indisponivel",
      final_url: null,
      status: "failed",
      http_status: 503,
      error: PAGE_ERROR,
      passed_count: null,
      passed_rules: null,
      axe_version: null,
    });
    const body = JSON.stringify(fixture);
    await mockReport(page, { state, score: 100 });
    await page.route(`**${EXPORT_PATH}`, (route) => fulfillExport(route, body));
    await page.goto(REPORT);
    for (const label of ["Páginas analisadas", "Páginas com falha"]) {
      const term = page.getByRole("term").filter({ hasText: new RegExp(`^${label}$`) });
      await expect(term.locator("xpath=following-sibling::dd[1]")).toHaveText("1");
    }
    await expect(scoreFigure(page).getByText("100 de 100", { exact: true })).toBeVisible();
    const file = await downloadExport(page, body);
    expect(file.audit).toMatchObject({ score: 100, pages_found: 2, pages_scanned: 1, pages_failed: 1 });
    expect(file.findings).toEqual([]);
    expect(file.pages).toMatchObject([
      { id: PAGE_ID, status: "done", counts_by_severity: ZERO, passed_rules: [] },
      { id: NEW_ID, status: "failed", http_status: 503, error: PAGE_ERROR, passed_rules: null },
    ]);
    await testInfo.attach("cobertura-parcial-simulada", { body, contentType: "application/json" });
  });

  for (const variant of ["legado", "limpa", "pontuação zero"] as const) {
    test(`CA1.5: arquivo simulado preserva ${variant}`, async ({ page }, testInfo) => {
      const legacy = {
        ...findings[0]!,
        rule_id: "regra-antiga-sem-traducao",
        help: "Untranslated rule title",
        message: 'Original diagnostic\nInspect the element "imagem".',
        wcag_criteria: [],
      };
      const items = variant === "legado" ? [legacy] : variant === "pontuação zero"
        ? Array.from({ length: 10 }, (_, i) => ({
          ...legacy,
          id: `5e6f7a8b-9c0d-4e1f-a2b3-${String(i).padStart(12, "0")}`,
          rule_id: `regra-simulada-${i}`,
        })) : [];
      const state = progress({
        status: "completed",
        pages_scanned: 1,
        totals_by_severity: { ...ZERO, critical: items.length },
      });
      const score = variant === "legado" ? null : variant === "limpa" ? 100 : 0;
      const body = JSON.stringify(exportFixture(state, score, items, score !== null));
      await mockReport(page, { score, state });
      await page.route(`**${EXPORT_PATH}`, (route) => fulfillExport(route, body));
      await page.goto(REPORT);
      await expect(exportButton(page)).toBeVisible();
      if (score === null) await expect(scoreFigure(page)).toHaveCount(0);
      else await expect(scoreFigure(page).getByText(`${score} de 100`, { exact: true })).toBeVisible();
      const file = await downloadExport(page, body);
      expect(file.audit.score).toBe(score);
      expect(file.pages[0]?.passed_rules).toEqual(score === null ? null : []);
      expect(file.audit.totals_by_severity.critical).toBe(items.length);
      expect(file.findings).toHaveLength(items.length);
      if (variant === "legado") {
        expect(file.findings[0]).toMatchObject({
          help: legacy.help,
          message: legacy.message,
          display: { title: { text: legacy.help, lang: "en" }, how_to_fix: null, who_is_affected: null },
        });
      }
      await testInfo.attach("valores-simulados", { body, contentType: "application/json" });
    });
  }

  for (const item of [
    { status: "queued", heading: "Na fila para começar" },
    { status: "running", heading: "Analisando o site…" },
    { status: "failed", heading: "A varredura parou" },
    { status: "cancelled", heading: "Varredura cancelada" },
  ] as const) {
    test(`CA2.2: a tela ${item.status} explica o estado sem ação de exportação`, async ({ page }, testInfo) => {
      const failed = item.status === "failed";
      const state = progress({ status: item.status, pages_failed: failed ? 1 : 0, error: failed ? PAGE_ERROR : null });
      await mockReport(page, { state });
      const requests: string[] = [];
      page.on("request", (request) => {
        if (new URL(request.url()).pathname === EXPORT_PATH) requests.push(request.method());
      });
      await page.goto(REPORT);
      const heading = page.getByRole("heading", { name: item.heading, exact: true });
      await expect(heading).toBeVisible();
      if (failed) await expect(page.getByText(PAGE_ERROR.message, { exact: false }).first()).toBeVisible();
      await expect(exportButton(page)).toHaveCount(0);
      expect(requests).toEqual([]);
      await testInfo.attach("estado-da-varredura", { body: await heading.ariaSnapshot(), contentType: "text/plain" });
    });
  }

  for (const failure of [
    { name: "auditoria removida", status: 404, code: "audit_not_found", message: EXPORT_MISSING },
    { name: "serviço ocupado", status: 503, code: "export_unavailable", message: EXPORT_UNAVAILABLE },
    { name: "queda de rede", status: null, code: null, message: EXPORT_NETWORK },
    { name: "corpo truncado", status: 200, code: null, message: EXPORT_INCOMPLETE },
  ] as const) {
    test(`CA2.3: ${failure.name} preserva relatório e bloqueia arquivo parcial`, async ({ page }, testInfo) => {
      const body = JSON.stringify(exportFixture());
      const requests: string[] = [];
      const downloads: Download[] = [];
      const length = Buffer.byteLength(body);
      const chunk = body.slice(0, body.length / 2);
      const retry = failure.status !== 404;
      await mockReport(page);
      await page.route(`**${EXPORT_PATH}`, (route) => {
        requests.push(route.request().method());
        if (requests.length > 1) return fulfillExport(route, body);
        if (failure.status === null) return route.abort("connectionfailed");
        if (failure.status === 200) return fulfillExport(route, chunk, length);
        return route.fulfill({ status: failure.status, json: { error: { code: failure.code, message: failure.message } } });
      });
      page.on("download", (download) => downloads.push(download));
      await page.goto(REPORT);
      const button = exportButton(page);
      const truncatedResponse = failure.status === 200
        ? page.waitForResponse((response) => new URL(response.url()).pathname === EXPORT_PATH)
        : undefined;
      await button.click();
      if (truncatedResponse) {
        const response = await truncatedResponse;
        expect(response.status()).toBe(200);
        expect(Number(response.headers()["content-length"])).toBe(length);
      }
      await expect(exportStatus(page)).toHaveText(failure.message);
      await expect(button).toHaveAccessibleDescription(failure.message);
      await expect(button).toBeFocused();
      await expect(button).toBeEnabled();
      await expect(page.getByRole("heading", { level: 1, name: "Relatório de exemplo.com.br" })).toBeVisible();
      expect(downloads).toEqual([]);
      expect(requests).toEqual(["GET"]);
      if (retry) {
        await downloadExport(page, body);
        await expect(exportStatus(page)).toHaveText(EXPORT_DONE);
        expect(downloads.map((download) => download.suggestedFilename())).toEqual([EXPORT_NAME]);
        expect(requests).toEqual(["GET", "GET"]);
      }
      const pagesLink = page.getByRole("link", { name: "Ver páginas e problemas", exact: true });
      await page.keyboard.press("Tab");
      await expect(pagesLink).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(new RegExp(`${PAGES}$`));
      await testInfo.attach("tentativas-de-exportacao", {
        body: JSON.stringify({
          status: failure.status,
          message: failure.message,
          requests,
          downloads: downloads.length,
          ...(truncatedResponse ? { announced: length, furnished: Buffer.byteLength(chunk) } : {}),
        }),
        contentType: "application/json",
      });
    });
  }

  for (const key of ["Enter", "Space"] as const) {
    test(`CA2.4: ${key} inicia uma exportação, preserva o foco e anuncia cada transição uma vez`, async ({ page }, testInfo) => {
      const body = JSON.stringify(exportFixture());
      const responseGate = holdExportResponse();
      const requests: string[] = [];
      await page.emulateMedia({ reducedMotion: "reduce" });
      await mockReport(page);
      await page.route(`**${EXPORT_PATH}`, async (route) => {
        requests.push(route.request().method());
        await responseGate.promise;
        return key === "Enter"
          ? fulfillExport(route, body)
          : route.fulfill({ status: 503, json: { error: { code: "export_unavailable", message: EXPORT_UNAVAILABLE } } });
      });
      await page.goto(REPORT);
      const button = exportButton(page);
      const status = exportStatus(page);
      await expect(status).toHaveText("");
      await expect(status).toHaveAttribute("aria-live", "polite");
      await expect(status).toHaveAttribute("aria-atomic", "true");
      for (let i = 0; i < 5; i++) await page.keyboard.press("Tab");
      await expect(button).toBeFocused();
      const sameButton = await button.elementHandle();
      expect(sameButton).not.toBeNull();
      await status.evaluate((region) => {
        const announcements: string[] = [];
        const other = [...document.querySelectorAll('[role="status"][aria-live="polite"]')]
          .find((node) => node !== region);
        if (!other) throw new Error("Região viva da auditoria ausente");
        const initial = other.textContent;
        const auditMutations: string[] = [];
        const options = { childList: true, characterData: true, subtree: true };
        new MutationObserver(() => announcements.push(region.textContent ?? "")).observe(region, options);
        new MutationObserver(() => auditMutations.push(other.textContent ?? "")).observe(other, options);
        Object.assign(region, { announcements, auditMutations, initial });
      });
      const focus = () => sameButton!.evaluate((node) => ({
        same: node === document.activeElement,
        focusVisible: node.matches(":focus-visible"),
        outline: parseFloat(getComputedStyle(node).outlineWidth),
      }));
      const assertFocus = async () => {
        const observed = await focus();
        expect(observed).toMatchObject({ same: true, focusVisible: true });
        expect(observed.outline).toBeGreaterThanOrEqual(2);
        return observed;
      };
      const focusStates = [await assertFocus()];
      const pending = key === "Enter" ? page.waitForEvent("download") : null;
      try {
        await page.keyboard.press(key);
        await expect(button).toHaveAccessibleName(EXPORT_BUSY);
        await expect(button).toHaveAttribute("aria-busy", "true");
        await expect(button).toHaveAttribute("aria-disabled", "true");
        await expect(status).toHaveText(EXPORT_STARTED);
        focusStates.push(await assertFocus());
        await page.keyboard.press(key);
        await page.keyboard.press(key);
        expect(requests).toEqual(["GET"]);
      } finally {
        responseGate.release();
      }
      await expect(status).toHaveText(key === "Enter" ? EXPORT_DONE : EXPORT_UNAVAILABLE);
      await expect(button).toHaveAccessibleName(EXPORT_ACTION);
      focusStates.push(await assertFocus());
      if (pending) await readExport(await pending, body);
      const notices = await status.evaluate((node) => {
        const { announcements, auditMutations, initial } = node as HTMLElement & {
          announcements: string[];
          auditMutations: string[];
          initial: string;
        };
        return { announcements, auditMutations, initial };
      });
      expect(notices.announcements).toEqual([EXPORT_STARTED, key === "Enter" ? EXPORT_DONE : EXPORT_UNAVAILABLE]);
      expect(notices.auditMutations).toEqual([]);
      expect(requests).toEqual(["GET"]);
      await page.keyboard.press("Tab");
      await expect(page.getByRole("link", { name: "Ver páginas e problemas", exact: true })).toBeFocused();
      await testInfo.attach("anuncios-e-foco", {
        body: JSON.stringify({ key, focusStates, ...notices, requests }),
        contentType: "application/json",
      });
    });
  }

  for (const media of A11Y_MEDIA) {
    test(`CA2.4: axe nos estados da exportação (${JSON.stringify(media)})`, async ({ page }, testInfo) => {
      const body = JSON.stringify(exportFixture());
      const responseGate = holdExportResponse();
      let requests = 0;
      await emulateOnly(page, media);
      await mockReport(page, { score: 85 });
      await page.route(`**${EXPORT_PATH}`, async (route) => {
        if (++requests === 1) {
          await responseGate.promise;
          return route.fulfill({ status: 503, json: { error: { code: "export_unavailable", message: EXPORT_UNAVAILABLE } } });
        }
        return fulfillExport(route, body);
      });
      await page.goto(REPORT);
      const button = exportButton(page);
      await expect(button).toHaveAccessibleName(EXPORT_ACTION);
      await revealAll(page);
      const evidence: Record<string, string[]> = {};
      evidence.disponivel = await axeViolations(page);
      try {
        await button.click();
        await expect(button).toHaveAccessibleName(EXPORT_BUSY);
        await expect(exportStatus(page)).toHaveText(EXPORT_STARTED);
        evidence.preparando = await axeViolations(page);
      } finally {
        responseGate.release();
      }
      await expect(exportStatus(page)).toHaveText(EXPORT_UNAVAILABLE);
      evidence.falha = await axeViolations(page);
      await downloadExport(page, body);
      await expect(exportStatus(page)).toHaveText(EXPORT_DONE);
      evidence.sucesso = await axeViolations(page);
      await testInfo.attach("axe-feedback-exportacao", { body: JSON.stringify(evidence), contentType: "application/json" });
      expect(evidence).toEqual({ disponivel: [], preparando: [], falha: [], sucesso: [] });
    });
  }
});
