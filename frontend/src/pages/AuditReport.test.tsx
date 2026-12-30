import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { apiError, stubApi, type Handler } from "../../test/api";
import { FakeSocket } from "../../test/fakeSocket";
import {
  AUDIT_ID,
  AXE_COLOR_CONTRAST,
  AXE_IMAGE_ALT,
  AXE_MESSAGES_PATH,
  FINDING_ID,
  WCAG_CRITERIA_PATH,
  auditSummary,
  axeMessages,
  progress,
  wcagCatalog,
} from "../../test/fixtures";
import { axeViolations, jsonResponse, renderRoute } from "../../test/render";
import type { AuditSummary } from "../api/types";
import { SUMMARY_RETRIES, SUMMARY_RETRY_MS } from "./AuditReport";

const PATH = `/auditorias/${AUDIT_ID}`;
const zero = { critical: 0, serious: 0, moderate: 0, minor: 0 };
const NEW_ID = "11111111-2222-4333-8444-555555555555";

function completed(overrides: Partial<AuditSummary> = {}) {
  return auditSummary({
    status: "completed",
    pages_found: 1,
    pages_scanned: 1,
    finished_at: "2026-11-12T10:00:09Z",
    totals_by_severity: { ...zero, critical: 2, serious: 3, minor: 1 },
    needs_review_by_severity: { ...zero, serious: 4 },
    needs_review_count: 4,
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
      {
        rule_id: "color-contrast",
        help: null,
        wcag_criteria: [],
        severity: "serious",
        pages_affected: 1,
        occurrences: 3,
        sample_finding_id: "6f7a8b9c-0d1e-4f2a-b3c4-d5e6f7a8b9c0",
      },
    ],
    ...overrides,
  });
}

async function open(summary: AuditSummary, extra: Record<string, unknown> = {}) {
  const api = stubApi({ [`/api/audits/${AUDIT_ID}`]: summary, [`/api/audits/${AUDIT_ID}/pages`]: { data: [] }, ...extra });
  const view = renderRoute(PATH, { socket: new FakeSocket() });
  await screen.findByRole("heading", { level: 1, name: "Relatório de exemplo.com.br" });
  await screen.findByText("Problemas confirmados");
  return { ...view, api };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** O canal diz "concluída" enquanto o `GET` do resumo ainda diz "em andamento". */
async function endBeforeSummary(responses: () => AuditSummary) {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const api = stubApi({
    [`/api/audits/${AUDIT_ID}`]: () => new Response(JSON.stringify(responses()), { headers: { "Content-Type": "application/json" } }),
    [`/api/audits/${AUDIT_ID}/pages`]: { data: [] },
  });
  const socket = new FakeSocket();
  renderRoute(PATH, { socket });
  await screen.findByRole("heading", { level: 1, name: "Auditando exemplo.com.br" });
  act(() => socket.last.reply({ revision: 5, progress: progress({ status: "completed", pages_scanned: 1 }) }));
  await screen.findByRole("heading", { level: 1, name: "Relatório de exemplo.com.br" });
  return api;
}

describe("Relatório resumido (RF-RA005)", () => {
  it("h1 igual ao título, aviso fixo, totais, tabela separando confirmados e para confirmar, top problemas, sem pontuação inventada", async () => {
    const { container } = await open(completed());
    expect(document.title).toBe("Relatório de exemplo.com.br – Rampa");
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByText(/^Auditado .* · 1 página analisada · WCAG 2.2 nível AA$/)).toBeInTheDocument();
    // Aviso fixo (RF-RA005), com ícone e texto.
    expect(
      screen.getByText(
        "A verificação automática não garante conformidade e não substitui a avaliação com pessoas e tecnologias assistivas.",
      ),
    ).toBeInTheDocument();

    const stat = (term: string) => screen.getByText(term, { selector: "dt" }).nextElementSibling;
    expect(stat("Problemas confirmados")).toHaveTextContent("6");
    expect(stat("Críticos")).toHaveTextContent("2");
    expect(stat("Para confirmar")).toHaveTextContent("4");
    expect(stat("Páginas analisadas")).toHaveTextContent("1");
    expect(screen.queryByText("Páginas com falha")).not.toBeInTheDocument();

    const table = screen.getByRole("table", { name: "Problemas confirmados e para confirmar, por severidade" });
    expect(within(table).getAllByRole("columnheader").map((th) => th.textContent)).toEqual([
      "Severidade",
      "Confirmados automaticamente",
      "Pedem confirmação manual",
    ]);
    const serious = within(table).getByRole("rowheader", { name: "Sério" }).closest("tr")!;
    expect(within(serious).getAllByRole("cell").map((td) => td.textContent)).toEqual(["3", "4"]);
    const total = within(table).getByRole("rowheader", { name: "Total" }).closest("tr")!;
    expect(within(total).getAllByRole("cell").map((td) => td.textContent)).toEqual(["6", "4"]);
    expect(screen.getByRole("region", { name: "Problemas confirmados e para confirmar, por severidade" })).toHaveAttribute(
      "tabindex",
      "0",
    );

    const top = screen.getByRole("heading", { level: 2, name: "Os problemas mais frequentes" }).closest("section")!;
    const items = within(top).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(within(items[0]!).getByRole("heading", { level: 3 })).toHaveTextContent("1º: Images must have alternative text");
    expect(within(items[0]!).getByRole("heading", { level: 3 }).querySelector('[lang="en"]')).toBeInTheDocument();
    expect(items[0]).toHaveTextContent("Crítico");
    expect(items[0]).toHaveTextContent("Em 1 página · 2 ocorrências · WCAG 1.1.1");
    expect(within(items[0]!).getByRole("link", { name: "Ver detalhes do problema Images must have alternative text" })).toHaveAttribute(
      "href",
      `/auditorias/${AUDIT_ID}/problemas/${FINDING_ID}`,
    );
    expect(within(items[1]!).getByRole("heading", { level: 3 })).toHaveTextContent("2º: Regra color-contrast");
    expect(items[1]).toHaveTextContent("Sem critério WCAG associado");
    expect(within(top).getByRole("link", { name: "Ver todos os problemas por página" })).toHaveAttribute(
      "href",
      `/auditorias/${AUDIT_ID}/paginas`,
    );

    const review = screen.getByRole("region", { name: "Achados que pedem confirmação" });
    expect(review).toHaveTextContent("4 achados pedem confirmação manual");
    expect(within(review).getByRole("link", { name: "Ver as páginas com achados para confirmar" })).toHaveAttribute(
      "href",
      `/auditorias/${AUDIT_ID}/paginas?revisao=sim`,
    );

    // Sem pontuação gravada (`score: null`, relatório anterior à feature 004): sem número nem anel.
    expect(screen.queryByText("Indicador de problemas encontrados automaticamente")).not.toBeInTheDocument();
    expect(screen.queryByText("de 100")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Auditar de novo" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ver páginas e problemas" })).toHaveAttribute("href", `/auditorias/${AUDIT_ID}/paginas`);
    // Sem barreira de login, sem aviso (RF-RA028 CA3).
    expect(screen.queryByText(/pede login/)).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/(é|está) (acessível|conforme)/);
    expect(await axeViolations(container)).toEqual([]);
  });

  it("CA1.3: com o catálogo, o top 5 mostra o critério com número e título", async () => {
    const { container } = await open(completed(), { [WCAG_CRITERIA_PATH]: wcagCatalog() });
    const top = screen.getByRole("heading", { level: 2, name: "Os problemas mais frequentes" }).closest("section")!;
    const items = within(top).getAllByRole("listitem");
    await vi.waitFor(() => expect(items[0]).toHaveTextContent("Em 1 página · 2 ocorrências · 1.1.1 Conteúdo Não Textual"));
    expect(items[0]).not.toHaveTextContent("WCAG 1.1.1");
    expect(items[1]).toHaveTextContent("Sem critério WCAG associado");
    expect(await axeViolations(container)).toEqual([]);
  });

  it("RF-RA028: com barreira de login, o aviso aparece com ícone e o texto do PRD", async () => {
    await open(completed({ login_wall_pages: 1 }));
    const notice = screen
      .getByText("Esta página pede login. O Rampa auditou a tela de entrada; áreas logadas ainda não são cobertas.")
      .closest(".rp-notice")!;
    expect(notice.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });

  it("RF-RA028: várias páginas com login dizem quantas", async () => {
    await open(completed({ pages_found: 3, pages_scanned: 3, login_wall_pages: 2 }));
    expect(
      screen.getByText("2 páginas pedem login. O Rampa auditou as telas de entrada; áreas logadas ainda não são cobertas."),
    ).toBeInTheDocument();
  });

  it("sem problemas confirmados: o estado vazio não diz que o site é acessível e lembra da avaliação com pessoas", async () => {
    const { container } = await open(completed({ totals_by_severity: zero, needs_review_by_severity: zero, needs_review_count: 0, top_issues: [] }));
    const empty = screen.getByRole("region", { name: "A verificação automática não confirmou problemas" });
    expect(empty).toHaveTextContent("Isso não quer dizer que o site não tenha barreiras");
    expect(screen.queryByRole("region", { name: "Achados que pedem confirmação" })).not.toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });


  it("páginas com falha numa auditoria concluída aparecem num card próprio", async () => {
    await open(completed({ pages_found: 3, pages_scanned: 2, pages_failed: 1 }));
    expect(screen.getByText("Páginas com falha", { selector: "dt" }).nextElementSibling).toHaveTextContent("1");
  });

  it("RF-RA029: 'Auditar de novo' no relatório concluído leva à nova auditoria", async () => {
    const { router, api } = await open(completed(), {
      "/api/audits": () => new Response(JSON.stringify({ id: NEW_ID }), { status: 202, headers: { "Content-Type": "application/json" } }),
      [`/api/audits/${NEW_ID}`]: auditSummary({ id: NEW_ID, status: "queued" }),
    });
    await userEvent.click(screen.getByRole("button", { name: "Auditar de novo" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Auditando exemplo.com.br" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(`/auditorias/${NEW_ID}`);
    expect(api.calls("/api/audits")).toHaveLength(1);
  });

  it("resumo em cache ainda em andamento, mas o canal diz que acabou: carrega o resumo concluído uma vez", async () => {
    let summary = auditSummary({ status: "running" });
    const api = stubApi({
      [`/api/audits/${AUDIT_ID}`]: () => new Response(JSON.stringify(summary), { headers: { "Content-Type": "application/json" } }),
      [`/api/audits/${AUDIT_ID}/pages`]: { data: [] },
    });
    const socket = new FakeSocket();
    renderRoute(PATH, { socket });
    await screen.findByRole("heading", { level: 1, name: "Auditando exemplo.com.br" });
    summary = completed();
    act(() => socket.last.reply({ revision: 5, progress: progress({ status: "completed", pages_scanned: 1 }) }));
    expect(await screen.findByRole("heading", { level: 1, name: "Relatório de exemplo.com.br" })).toBeInTheDocument();
    expect(await screen.findByText("Problemas confirmados")).toBeInTheDocument();
    expect(api.calls(`/api/audits/${AUDIT_ID}`).length).toBeLessThanOrEqual(3);
  });

  it("resumo que demora a chegar ao estado final: tenta de novo com espera e mostra o relatório quando vier", async () => {
    let gets = 0;
    await endBeforeSummary(() => (++gets >= 4 ? completed() : auditSummary({ status: "running" })));
    for (let i = 0; i < SUMMARY_RETRIES && !screen.queryByText("Problemas confirmados", { selector: "dt" }); i++) {
      await act(() => vi.advanceTimersByTimeAsync(SUMMARY_RETRY_MS));
    }
    expect(await screen.findByText("Problemas confirmados", { selector: "dt" })).toBeInTheDocument();
  });

  it("resumo que nunca chega ao estado final: depois das tentativas, erro com 'Tentar de novo', que recomeça", async () => {
    let done = false;
    const api = await endBeforeSummary(() => (done ? completed() : auditSummary({ status: "running" })));
    await act(() => vi.advanceTimersByTimeAsync(SUMMARY_RETRY_MS * (SUMMARY_RETRIES + 2)));
    const error = await screen.findByRole("alert");
    expect(error).toHaveTextContent("O relatório ainda não ficou pronto");
    expect(error).toHaveTextContent("A auditoria terminou, mas o resumo ainda não chegou.");
    const asked = api.calls(`/api/audits/${AUDIT_ID}`).length;
    await act(() => vi.advanceTimersByTimeAsync(SUMMARY_RETRY_MS * 3));
    expect(api.calls(`/api/audits/${AUDIT_ID}`).length).toBe(asked);

    done = true;
    await userEvent.click(within(error).getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("Problemas confirmados", { selector: "dt" })).toBeInTheDocument();
  });
});

// --- Pontuação no resumo (RF-RA005, PRD §10.6, feature 004) --------------------------------

const SCORE_LABEL = "Indicador de problemas encontrados automaticamente";
const SCORE_TEXT = "Achados que pedem confirmação manual ficam fora do cálculo.";
const DISCLAIMER =
  "A verificação automática não garante conformidade e não substitui a avaliação com pessoas e tecnologias assistivas.";

/** Texto do indicador sem o SVG: o que sobra quando o anel não é visto nem lido. */
function scoreTextWithoutRing(figure: HTMLElement) {
  const copy = figure.cloneNode(true) as HTMLElement;
  copy.querySelectorAll("svg").forEach((svg) => svg.remove());
  return copy.textContent;
}

describe("Pontuação no resumo (RF-RA005, §10.6, feature 004)", () => {
  it("CA1.2: com pontuação, número, rótulo, faixa, texto de apoio e o aviso de limites estão em texto; o anel é decorativo", async () => {
    const { container } = await open(completed({ score: 72 }));
    const figure = screen.getByRole("figure");
    // Toda a informação está no texto, na ordem de leitura, sem depender do anel nem da cor.
    expect(scoreTextWithoutRing(figure)).toBe(`${SCORE_LABEL}72 de 100Precisa de atenção${SCORE_TEXT}`);
    expect(within(figure).getByText(SCORE_LABEL)).toBeInTheDocument();
    expect(within(figure).getByText("de 100")).toBeInTheDocument();
    expect(within(figure).getByText("Precisa de atenção")).toBeInTheDocument();
    expect(within(figure).getByText(SCORE_TEXT)).toBeInTheDocument();
    // O anel: escondido do leitor de tela, sem foco e sem texto próprio.
    const ring = figure.querySelector("svg")!;
    expect(ring).toHaveAttribute("aria-hidden", "true");
    expect(ring).toHaveAttribute("focusable", "false");
    expect(ring.textContent).toBe("");
    expect(figure.querySelectorAll("a, button, input, select, textarea, [tabindex]")).toHaveLength(0);
    expect(within(figure).queryByRole("meter")).not.toBeInTheDocument();
    expect(within(figure).queryByRole("img")).not.toBeInTheDocument();
    // Aviso de limites do RF-RA005 junto com o indicador.
    expect(screen.getByText(DISCLAIMER)).toBeInTheDocument();
    // §10.6: nunca "nota" nem promessa de conformidade.
    expect(document.body).not.toHaveTextContent(/\bnota\b/i);
    expect(document.body).not.toHaveTextContent(/(é|está) (acessível|conforme)/);
    expect(await axeViolations(container)).toEqual([]);
  });

  it.each([
    [0, "Barreiras graves"],
    [100, "Excelente"],
  ])("CA1.3: pontuação %i é um valor válido: aparece 'N de 100' com a faixa '%s' em texto", async (score, band) => {
    const { container } = await open(completed({ score }));
    const figure = screen.getByRole("figure");
    expect(scoreTextWithoutRing(figure)).toBe(`${SCORE_LABEL}${score} de 100${band}${SCORE_TEXT}`);
    expect(screen.getByText(DISCLAIMER)).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/(é|está) (acessível|conforme)/);
    expect(await axeViolations(container)).toEqual([]);
  });

  it("CA2.3: sem pontuação (null), nada de número, rótulo ou anel; contadores, falhas e o resto do relatório continuam", async () => {
    const { container } = await open(completed({ score: null, pages_found: 3, pages_scanned: 2, pages_failed: 1 }));
    expect(screen.queryByRole("figure")).not.toBeInTheDocument();
    // Nem o anel (os ícones dos cards continuam, por isso a busca é pela classe do indicador).
    expect(container.querySelector(".rp-score, .rp-score__ring")).toBeNull();
    expect(screen.queryByText(SCORE_LABEL)).not.toBeInTheDocument();
    expect(screen.queryByText(SCORE_TEXT)).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/de 100/);

    const stat = (term: string) => screen.getByText(term, { selector: "dt" }).nextElementSibling;
    expect(stat("Problemas confirmados")).toHaveTextContent("6");
    expect(stat("Páginas analisadas")).toHaveTextContent("2");
    expect(stat("Páginas com falha")).toHaveTextContent("1");
    expect(screen.getByText(DISCLAIMER)).toBeInTheDocument();
    expect(screen.getByRole("table", { name: "Problemas confirmados e para confirmar, por severidade" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "Os problemas mais frequentes" })).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });
});

// --- Mensagens do axe em português no top 5 (RF-RA007, feature 003) -----------------------

const SAMPLE_AI = "6f7a8b9c-0d1e-4f2a-b3c4-d5e6f7a8b9c1";
const SAMPLE_CONTRAST = "6f7a8b9c-0d1e-4f2a-b3c4-d5e6f7a8b9c0";

/** Top 5 com as três situações de origem da amostra: axe, ausente (backend anterior) e IA. */
function withSources() {
  const [alt, contrast] = completed().top_issues;
  return completed({
    top_issues: [
      { ...alt!, source: "axe" },
      { ...contrast!, help: "Elements must meet minimum color contrast ratio thresholds" },
      { ...alt!, source: "ai", help: "Imagem com texto alternativo genérico", severity: "moderate", sample_finding_id: SAMPLE_AI },
    ],
  });
}

function topItems() {
  const top = screen.getByRole("heading", { level: 2, name: "Os problemas mais frequentes" }).closest("section")!;
  return within(top).getAllByRole("listitem");
}

const detailsLink = (item: HTMLElement) => within(item).getByRole("link", { name: /^Ver detalhes do problema/ });

describe("Top 5 com as mensagens do axe (RF-RA007, CA2.1, CA3.2)", () => {
  it("traduz só a amostra do axe; sem source, o help em inglês marcado; da IA, o título próprio em português", async () => {
    const { container } = await open(withSources(), { [AXE_MESSAGES_PATH]: axeMessages() });
    await vi.waitFor(() => expect(within(topItems()[0]!).getByRole("heading", { level: 3 })).toHaveTextContent(AXE_IMAGE_ALT.title));
    const [axe, unknown, ai] = topItems();

    expect(within(axe!).getByRole("heading", { level: 3 })).toHaveTextContent(`1º: ${AXE_IMAGE_ALT.title}`);
    expect(axe!.querySelector("[lang]")).toBeNull();
    expect(detailsLink(axe!)).toHaveAccessibleName(`Ver detalhes do problema ${AXE_IMAGE_ALT.title}`);
    expect(detailsLink(axe!)).toHaveAttribute("href", `/auditorias/${AUDIT_ID}/problemas/${FINDING_ID}`);

    // Backend anterior (sem `source`): não traduz, mesmo com a regra no catálogo.
    const english = "Elements must meet minimum color contrast ratio thresholds";
    expect(within(unknown!).getByRole("heading", { level: 3 })).toHaveTextContent(`2º: ${english}`);
    expect(unknown).not.toHaveTextContent(AXE_COLOR_CONTRAST.title);
    expect(within(unknown!).getByRole("heading", { level: 3 }).querySelector('[lang="en"]')).toHaveTextContent(english);
    expect(detailsLink(unknown!)).toHaveAccessibleName(`Ver detalhes do problema ${english}`);
    expect(detailsLink(unknown!)).toHaveAttribute("href", `/auditorias/${AUDIT_ID}/problemas/${SAMPLE_CONTRAST}`);

    // Outra origem com o mesmo rule_id: o título da amostra, em português, sem lang="en".
    expect(within(ai!).getByRole("heading", { level: 3 })).toHaveTextContent("3º: Imagem com texto alternativo genérico");
    expect(ai!.querySelector("[lang]")).toBeNull();
    expect(detailsLink(ai!)).toHaveAccessibleName("Ver detalhes do problema Imagem com texto alternativo genérico");
    expect(detailsLink(ai!)).toHaveAttribute("href", `/auditorias/${AUDIT_ID}/problemas/${SAMPLE_AI}`);
    // Severidade e contagens continuam.
    expect(axe).toHaveTextContent("Crítico");
    expect(axe).toHaveTextContent("Em 1 página · 2 ocorrências · WCAG 1.1.1");
    expect(await axeViolations(container)).toEqual([]);
  });

  it.each<[string, Handler]>([
    ["404", () => new Response("Not Found", { status: 404 })],
    ["500", () => apiError(500, "internal_error", "Erro.")],
    ["falha de rede", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["200 fora do contrato", { messages: "nada" }],
  ])("CA3.1: catálogo com %s: a amostra do axe fica com o help em inglês marcado, sem erro na tela", async (_case, messages) => {
    await open(withSources(), { [AXE_MESSAGES_PATH]: messages });
    const [axe] = topItems();
    expect(within(axe!).getByRole("heading", { level: 3 }).querySelector('[lang="en"]')).toHaveTextContent(
      "Images must have alternative text",
    );
    expect(detailsLink(axe!)).toHaveAccessibleName("Ver detalhes do problema Images must have alternative text");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("CA3.1: o catálogo chega com o foco no link do top 5: mesmo link, nome traduzido, foco mantido", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    await open(withSources(), {
      [AXE_MESSAGES_PATH]: async () => {
        await gate;
        return jsonResponse(axeMessages());
      },
    });
    const link = detailsLink(topItems()[0]!);
    expect(link).toHaveAccessibleName("Ver detalhes do problema Images must have alternative text");
    act(() => link.focus());
    await act(async () => release());
    await vi.waitFor(() => expect(link).toHaveAccessibleName(`Ver detalhes do problema ${AXE_IMAGE_ALT.title}`));
    expect(detailsLink(topItems()[0]!)).toBe(link);
    expect(link).toHaveFocus();
  });
});

// --- Exportar JSON no resumo (RF-RA016, feature 005) --------------------------------------

const EXPORT_PATH = `/api/audits/${AUDIT_ID}/export.json`;
const EXPORT_DOCUMENT = '{"schema_version": "1", "audit": {"score": 0}, "findings": []}';

function exportFile() {
  return new Response(EXPORT_DOCUMENT, {
    headers: { "Content-Type": "application/json", "Content-Length": String(new TextEncoder().encode(EXPORT_DOCUMENT).length) },
  });
}

describe("Exportar JSON no resumo (RF-RA016)", () => {
  const originalUrl = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
  let downloads: string[] = [];
  beforeEach(() => {
    downloads = [];
    URL.createObjectURL = vi.fn(() => "blob:http://localhost/relatorio");
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push(this.download);
    });
  });
  afterEach(() => {
    URL.createObjectURL = originalUrl.create;
    URL.revokeObjectURL = originalUrl.revoke;
    vi.restoreAllMocks();
  });

  it("CA1.1/CA2.4: nas ações do resumo concluído, baixa o arquivo pelo teclado, anuncia e mantém o foco", async () => {
    const { container, api } = await open(completed(), { [EXPORT_PATH]: () => exportFile() });
    const exportButton = screen.getByRole("button", { name: "Exportar JSON" });
    expect(exportButton.closest(".rp-actions")).not.toBeNull();
    expect(api.calls(EXPORT_PATH)).toHaveLength(0);

    exportButton.focus();
    await userEvent.keyboard("{Enter}");
    const status = exportButton.closest(".rp-export")!.querySelector('[role="status"]')!;
    await vi.waitFor(() => expect(status).toHaveTextContent("Arquivo preparado. O download foi iniciado."));
    expect(downloads).toEqual([`rampa-auditoria-${AUDIT_ID}.json`]);
    // CA1.2: o pedido não leva filtro nem cursor (o arquivo é sempre o relatório completo).
    expect(api.calls(EXPORT_PATH).map((url) => url.search)).toEqual([""]);
    expect(exportButton).toHaveFocus();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(document.body).not.toHaveTextContent(/(é|está) (acessível|conforme)/);
    expect(await axeViolations(container)).toEqual([]);
  });

  it("CA2.3: auditoria removida durante a visita (404) mostra a mensagem da API e a tela continua navegável", async () => {
    const message = "Auditoria não encontrada. Confira o endereço do relatório.";
    const { container } = await open(completed(), { [EXPORT_PATH]: () => apiError(404, "audit_not_found", message) });
    const exportButton = screen.getByRole("button", { name: "Exportar JSON" });
    await userEvent.click(exportButton);
    await vi.waitFor(() => expect(exportButton).toHaveAccessibleDescription(message));
    expect(downloads).toEqual([]);
    expect(exportButton).toHaveFocus();
    expect(exportButton).not.toHaveAttribute("aria-disabled");
    expect(screen.getByRole("link", { name: "Ver páginas e problemas" })).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it.each<[AuditSummary["status"], string]>([
    ["queued", "Auditando exemplo.com.br"],
    ["running", "Auditando exemplo.com.br"],
    ["failed", "A auditoria de exemplo.com.br parou"],
    ["cancelled", "Auditoria de exemplo.com.br cancelada"],
  ])("CA2.2: auditoria %s não oferece a exportação nem pede o arquivo", async (status, heading) => {
    const api = stubApi({
      [`/api/audits/${AUDIT_ID}`]: auditSummary({
        status,
        error: status === "failed" ? { code: "timeout", message: "A página demorou demais para carregar ou para ser analisada." } : null,
      }),
      [`/api/audits/${AUDIT_ID}/pages`]: { data: [] },
    });
    renderRoute(PATH, { socket: new FakeSocket() });
    await screen.findByRole("heading", { level: 1, name: heading });
    expect(screen.queryByRole("button", { name: "Exportar JSON" })).not.toBeInTheDocument();
    expect(api.calls(EXPORT_PATH)).toHaveLength(0);
  });

  it("CA2.2: resumo que ainda não chegou ao estado concluído não mostra a exportação", async () => {
    await endBeforeSummary(() => auditSummary({ status: "running" }));
    expect(screen.getByText("Carregando o relatório…")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Exportar JSON" })).not.toBeInTheDocument();
  });
});
