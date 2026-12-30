import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FakeSocket } from "../../test/fakeSocket";
import { AUDIT_ID, PAGE_ID, auditSummary, progress } from "../../test/fixtures";
import { axeViolations, jsonResponse, renderRoute, testQueryClient } from "../../test/render";
import { BATCH_MS, SILENCE_MS } from "../api/channel";
import { queryKeys } from "../api/queryKeys";
import { PAGES_MAX_TRIES, PAGES_REFRESH_MS } from "./AuditPage";
import type { AuditSummary, ChannelProgress, PageSummary } from "../api/types";
import { readRecent } from "../recentAudits";

const fetchMock = vi.fn<typeof fetch>();
const PATH = `/auditorias/${AUDIT_ID}`;
const SUMMARY_URL = `/api/audits/${AUDIT_ID}`;
const PAGES_URL = `/api/audits/${AUDIT_ID}/pages`;

let summary: AuditSummary;
let pages: PageSummary[];

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-11-12T14:00:00Z") });
  summary = auditSummary({ status: "running", pages_found: 5, revision: 1 });
  pages = [];
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input) => {
    const url = String(input);
    if (url === SUMMARY_URL) return jsonResponse(summary);
    if (url === PAGES_URL) return jsonResponse({ data: pages });
    throw new Error(`sem resposta para ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
/** Avança em passos de 250 ms: o React só aplica os estados no fim de cada `act`. */
async function advanceInSteps(ms: number) {
  for (let elapsed = 0; elapsed < ms; elapsed += 250) await advance(Math.min(250, ms - elapsed));
}
const summaryGets = () => fetchMock.mock.calls.filter(([url]) => String(url) === SUMMARY_URL).length;

async function open(path = PATH) {
  const socket = new FakeSocket();
  const view = renderRoute(path, { socket });
  await advance(0);
  return { ...view, socket, channel: () => socket.last };
}

const zero = { critical: 0, serious: 0, moderate: 0, minor: 0 };

function at(revision: number, overrides: Partial<ChannelProgress>) {
  return { revision, progress: progress({ pages_found: 5, ...overrides }) };
}

function stat(term: string) {
  const dt = screen.getAllByRole("term").find((el) => el.textContent === term);
  if (!dt) throw new Error(`sem o termo ${term}`);
  return dt.nextElementSibling as HTMLElement;
}

/** Regiões vivas da exportação em JSON (RF-RA016): a exceção à região única da tela. */
const EXPORT_REGION = '.rp-export [role="status"]';

/**
 * A região viva da tela (`LiveRegion`). O carregando do `StateMessage` também é `status`, sem
 * aria-live; a região da exportação (RF-RA016) fica de fora e tem de ser no máximo uma.
 */
const live = () => {
  const regions = [...document.querySelectorAll<HTMLElement>('[role="status"][aria-live="polite"]')].filter(
    (region) => !region.matches(EXPORT_REGION),
  );
  if (regions.length !== 1) throw new Error(`esperava uma região viva da tela, achei ${regions.length}`);
  return regions[0]!;
};

/** Todos os textos que a região viva teve, na ordem (cada troca de conteúdo). */
function recordLive() {
  const said: string[] = [];
  const region = live();
  const observer = new MutationObserver(() => {
    const text = region.textContent ?? "";
    if (text !== "") said.push(text);
  });
  observer.observe(region, { childList: true, characterData: true, subtree: true });
  return said;
}

describe("AuditPage: tela de progresso (RF-RA004)", () => {
  it("auditoria em andamento: h1 com o host, etapa atual, progresso, feed e achados; uma única região viva", async () => {
    vi.useRealTimers();
    const socket = new FakeSocket();
    const { container } = renderRoute(PATH, { socket });
    expect(await screen.findByRole("heading", { level: 1, name: "Auditando exemplo.com.br" })).toBeInTheDocument();
    act(() => socket.last.reply(at(1, { pages_scanned: 1, totals_by_severity: { ...zero, critical: 2 } })));
    expect(document.title).toBe("Auditando exemplo.com.br – Rampa");
    const steps = screen.getByRole("list", { name: "Etapas da auditoria" });
    expect(within(steps).getByText(/Varredura automática/).closest("li")).toHaveAttribute("aria-current", "step");
    expect(screen.getByRole("progressbar", { name: "Analisando o site…" })).toHaveAttribute("aria-valuenow", "20");
    expect(stat("Analisadas")).toHaveTextContent("1");
    expect(stat("Críticos")).toHaveTextContent("2");
    expect(screen.getByRole("heading", { level: 2, name: "Problemas encontrados até agora" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "Atividade" })).toBeInTheDocument();
    expect(screen.getByText("Ao vivo")).toBeInTheDocument();
    expect(container.querySelectorAll("[aria-live], [role=status], [role=alert], [role=log]")).toHaveLength(1);
    expect(live()).toBeEmptyDOMElement();
    expect(await axeViolations(container)).toEqual([]);
  });

  it("CA1: cada página terminada aumenta o contador de analisadas sem recarregar e sem anunciar cada página", async () => {
    const { channel, router } = await open();
    act(() => channel().reply(at(1, {})));
    const said = recordLive();
    const gets = summaryGets();

    for (let n = 1; n <= 4; n++) {
      act(() =>
        channel().push("page_scanned", {
          ...at(1 + n, { pages_scanned: n }),
          page_id: `${PAGE_ID.slice(0, -1)}${n}`,
          counts_by_severity: zero,
          needs_review_count: 0,
        }),
      );
      await advance(BATCH_MS);
      expect(stat("Analisadas")).toHaveTextContent(String(n));
    }

    expect(router.state.location.pathname).toBe(PATH);
    expect(summaryGets()).toBe(gets);
    // 4 páginas em 2 s: no máximo o primeiro marco (40%), nunca uma frase por página.
    expect(said).toEqual(["40% concluído. 2 de 5 páginas verificadas."]);
  });

  it("CA2: ao terminar, a região viva diz 'Auditoria concluída: N problemas em M páginas' uma única vez", async () => {
    const { channel } = await open();
    act(() => channel().reply(at(1, { pages_scanned: 4 })));
    const said = recordLive();
    const done = at(2, { status: "completed", pages_scanned: 5, totals_by_severity: { ...zero, critical: 2, minor: 1 } });

    act(() => channel().push("audit_completed", { ...done, score: null }));
    await advance(BATCH_MS);
    // O mesmo fim chega de novo: evento repetido e o snapshot de uma reconexão.
    act(() => channel().push("audit_completed", { ...done, score: null }));
    act(() => channel().drop());
    act(() => channel().reply(done));
    await advance(BATCH_MS * 4);

    expect(said).toEqual(["Auditoria concluída: 3 problemas em 5 páginas."]);
    expect(screen.getByRole("heading", { level: 1, name: "Auditoria de exemplo.com.br concluída" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "Varredura concluída" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ver relatório" })).toBeInTheDocument();
    expect(screen.queryByText("Ao vivo")).not.toBeInTheDocument();
  });

  it("resumo em cache velho ('na fila', do prefetch) e join já concluído: vai direto ao relatório, sem anunciar", async () => {
    const socket = new FakeSocket();
    const client = testQueryClient();
    client.setQueryData(queryKeys.audit(AUDIT_ID), auditSummary({ status: "queued", pages_found: 1 }));
    renderRoute(PATH, { socket, client });
    await advance(0);
    expect(screen.getByRole("heading", { level: 1, name: "Auditando exemplo.com.br" })).toBeInTheDocument();
    const said = recordLive();
    act(() => socket.last.reply(at(3, { status: "completed", pages_found: 1, pages_scanned: 1 })));
    await advance(BATCH_MS * 4);
    expect(screen.getByRole("heading", { level: 1, name: "Relatório de exemplo.com.br" })).toBeInTheDocument();
    expect(said).toEqual([]);
    expect(live()).toBeEmptyDOMElement();
  });

  it("a região viva existe vazia desde o primeiro quadro (carregando) e o texto chega depois", async () => {
    let release: (r: Response) => void = () => undefined;
    fetchMock.mockImplementation((input) =>
      String(input) === SUMMARY_URL ? new Promise<Response>((resolve) => (release = resolve)) : Promise.resolve(jsonResponse({ data: [] })),
    );
    const { channel } = await open();
    expect(screen.getByRole("heading", { level: 1, name: "Carregando auditoria" })).toBeInTheDocument();
    const region = live();
    expect(region).toBeEmptyDOMElement();

    act(() => channel().reply(at(1, { pages_found: 1 })));
    act(() => channel().push("audit_completed", { ...at(2, { status: "completed", pages_found: 1, pages_scanned: 1 }), score: null }));
    await advance(BATCH_MS);
    // A mesma região (não uma nova, já com o texto), agora com a conclusão.
    expect(live()).toBe(region);
    expect(region).toHaveTextContent("Auditoria concluída: 0 problemas em 1 página.");
    release(jsonResponse(summary));
  });

  it("CA3: a conexão cai (aviso visível) e, ao voltar, os contadores mostram o estado real", async () => {
    const { channel } = await open();
    act(() => channel().reply(at(1, { pages_scanned: 1 })));
    const said = recordLive();

    act(() => channel().drop());
    await advance(0);
    expect(screen.getByText("Sem conexão. Tentando reconectar; os números podem estar atrasados.")).toBeInTheDocument();
    await advance(10_000);

    // Eventos perdidos na queda: o snapshot do novo join traz o estado atual.
    act(() => channel().reply(at(7, { pages_scanned: 3, pages_failed: 1, totals_by_severity: { ...zero, serious: 4 } })));
    await advance(BATCH_MS);
    expect(screen.queryByText(/Sem conexão/)).not.toBeInTheDocument();
    expect(screen.getByText("Ao vivo")).toBeInTheDocument();
    expect(stat("Analisadas")).toHaveTextContent("3");
    expect(stat("Com falha")).toHaveTextContent("1");
    expect(stat("Sérios")).toHaveTextContent("4");
    // A queda e a volta não falam; o salto de 20% para 80% é um marco só.
    expect(said).toEqual(["80% concluído. 4 de 5 páginas verificadas, 1 com falha."]);
  });

  it("falha: o motivo aparece na tela, a parada é anunciada uma vez e há caminho para uma nova auditoria", async () => {
    const { channel } = await open();
    act(() => channel().reply(at(1, {})));
    const said = recordLive();
    const reason = "A página demorou demais para carregar ou para ser analisada.";
    act(() =>
      channel().push("audit_failed", at(2, { status: "failed", pages_failed: 1, pages_found: 1, error: { code: "timeout", message: reason } })),
    );
    await advance(BATCH_MS);
    expect(said).toEqual([`A auditoria parou. ${reason}`]);
    expect(screen.getByRole("heading", { level: 1, name: "A auditoria de exemplo.com.br parou" })).toBeInTheDocument();
    expect(screen.getByText(reason, { exact: false, selector: "p" })).toBeInTheDocument();
    expect(screen.getByText(/interrompida/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Fazer uma nova auditoria" })).toHaveAttribute("href", "/");
  });

  it("'Ver relatório' leva ao relatório com o foco no h1", async () => {
    const { channel } = await open();
    act(() => channel().reply(at(1, { pages_scanned: 4 })));
    summary = auditSummary({ status: "completed", pages_found: 5, pages_scanned: 5, revision: 2 });
    act(() => channel().push("audit_completed", { ...at(2, { status: "completed", pages_scanned: 5 }), score: null }));
    await advance(BATCH_MS);
    vi.useRealTimers();
    await userEvent.click(screen.getByRole("button", { name: "Ver relatório" }));
    const h1 = screen.getByRole("heading", { level: 1, name: "Relatório de exemplo.com.br" });
    expect(h1).toHaveFocus();
    expect(document.title).toBe("Relatório de exemplo.com.br – Rampa");
    expect(await screen.findByRole("button", { name: "Auditar de novo" })).toBeInTheDocument();
  });

  it("auditoria já concluída ao abrir: mostra o relatório resumido, sem anunciar nada", async () => {
    summary = auditSummary({ status: "completed", pages_found: 1, pages_scanned: 1, totals_by_severity: { ...zero, critical: 1 } });
    const { channel, container } = await open();
    act(() => channel().reply(at(1, { status: "completed", pages_found: 1, pages_scanned: 1, totals_by_severity: { ...zero, critical: 1 } })));
    await advance(BATCH_MS);
    expect(screen.getByRole("heading", { level: 1, name: "Relatório de exemplo.com.br" })).toBeInTheDocument();
    expect(screen.getByText("Problemas confirmados", { selector: "dt" }).nextElementSibling).toHaveTextContent("1");
    expect(live()).toBeEmptyDOMElement();
    vi.useRealTimers();
    expect(await axeViolations(container)).toEqual([]);
  });

  it("auditoria que já tinha falhado ao abrir: mostra o erro", async () => {
    summary = auditSummary({ status: "failed", pages_failed: 1, error: { code: "blocked_address", message: "Este endereço não pode ser auditado." } });
    await open();
    expect(screen.getByRole("heading", { level: 1, name: "A auditoria de exemplo.com.br parou" })).toBeInTheDocument();
    expect(screen.getByText("Este endereço não pode ser auditado.", { exact: false, selector: "p" })).toBeInTheDocument();
  });

  it("RF-RA029 CA1: falha com 404 mostra a mensagem da API e 'Auditar de novo'; o clique cria outra auditoria da mesma URL", async () => {
    const message = "A página não foi encontrada (HTTP 404). Confira o endereço.";
    summary = auditSummary({
      status: "failed",
      page_limit: 1,
      start_url: "https://exemplo.com.br/sumiu",
      pages_failed: 1,
      error: { code: "http_error", http_status: 404, message },
    });
    const newId = "11111111-2222-4333-8444-555555555555";
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === "/api/audits") return jsonResponse({ id: newId }, { status: 202 });
      if (url === `/api/audits/${newId}`) return jsonResponse(auditSummary({ id: newId, status: "queued" }));
      return base(input, init);
    });
    const { container, router } = await open();
    expect(screen.getByText(message, { selector: "p" })).toBeInTheDocument();
    const again = screen.getByRole("button", { name: "Auditar de novo" });
    expect(screen.getByRole("link", { name: "Fazer uma nova auditoria" })).toHaveAttribute("href", "/");
    vi.useRealTimers();
    expect(await axeViolations(container)).toEqual([]);

    await userEvent.click(again);
    expect(await screen.findByRole("heading", { level: 1, name: "Auditando exemplo.com.br" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(`/auditorias/${newId}`);
    const post = fetchMock.mock.calls.find(([url]) => String(url) === "/api/audits")!;
    expect(JSON.parse(String(post[1]?.body))).toEqual({ url: "https://exemplo.com.br/sumiu", page_limit: 1 });
  });

  it("RF-RA029 CA5: no limite de uso, 'Auditar de novo' mostra o horário de liberação e não sai da tela", async () => {
    summary = auditSummary({ status: "failed", pages_failed: 1, error: { code: "timeout", message: "Demorou." } });
    let retryAfter = new Date();
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) =>
      String(input) === "/api/audits"
        ? jsonResponse(
            { error: { code: "rate_limited", message: "Limite.", retry_after: retryAfter.toISOString() } },
            { status: 429 },
          )
        : base(input, init),
    );
    const { router } = await open();
    vi.useRealTimers();
    retryAfter = new Date(Date.now() + 30 * 60_000);
    await userEvent.click(screen.getByRole("button", { name: "Auditar de novo" }));
    const hhmm = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" }).format(retryAfter);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/^Você atingiu o limite de auditorias por hora\. Tente de novo a partir (das|de .*, às) /);
    expect(alert).toHaveTextContent(`${hhmm}.`);
    expect(router.state.location.pathname).toBe(PATH);
  });

  it("na fila: etapa 'Na fila' e título da varredura", async () => {
    summary = auditSummary({ status: "queued" });
    await open();
    expect(screen.getByRole("heading", { level: 2, name: "Na fila para começar" })).toBeInTheDocument();
    const steps = within(screen.getByRole("list", { name: "Etapas da auditoria" })).getAllByRole("listitem");
    expect(steps[0]).toHaveTextContent("1Na fila, em andamento");
    expect(steps[0]).toHaveAttribute("aria-current", "step");
  });

  it("feed: a página terminada aparece com o caminho e a hora, buscados na lista de páginas", async () => {
    const { channel } = await open();
    act(() => channel().reply(at(1, {})));
    pages = [
      {
        id: PAGE_ID,
        url: "https://exemplo.com.br/contato",
        final_url: null,
        title: null,
        status: "done",
        http_status: 200,
        error: null,
        scanned_at: "2026-11-12T14:00:05Z",
        counts_by_severity: { ...zero, serious: 2 },
        needs_review_count: 0,
        passed_count: null,
        login_wall: null,
      },
    ];
    act(() =>
      channel().push("page_scanned", {
        ...at(2, { pages_scanned: 1 }),
        page_id: PAGE_ID,
        counts_by_severity: { ...zero, serious: 2 },
        needs_review_count: 0,
      }),
    );
    await advance(BATCH_MS);
    // A lista foi buscada ao abrir (sem a página); a próxima busca respeita a janela.
    await advanceInSteps(PAGES_REFRESH_MS + BATCH_MS);
    const feed = screen.getByRole("region", { name: "Atividade" });
    expect(within(feed).getByRole("listitem")).toHaveTextContent("/contato analisada: 2 problemas");
    expect(within(feed).getByRole("listitem").querySelector("time")).toHaveAttribute("datetime", "2026-11-12T14:00:05.000Z");
  });

  it("404: auditoria inexistente mostra o erro em alerta, com caminho de volta", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse({ error: { code: "audit_not_found", message: "Auditoria não encontrada. Confira o endereço do relatório." } }, { status: 404 }),
    );
    const { channel } = await open();
    act(() => channel().refuse({ error: { code: "audit_not_found", message: "Auditoria não encontrada. Confira o endereço do relatório." } }));
    await advance(0);
    expect(screen.getByRole("heading", { level: 1, name: "Auditoria não encontrada" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Erro: Não encontramos esta auditoria");
    expect(screen.getByRole("link", { name: "Fazer uma nova auditoria" })).toHaveAttribute("href", "/");
  });

  it("carregando: h1 desde o primeiro quadro e aviso de carregamento; resposta lenta avisa depois de 10 s", async () => {
    fetchMock.mockImplementation(() => new Promise<Response>(() => undefined));
    await open();
    expect(screen.getByRole("heading", { level: 1, name: "Carregando auditoria" })).toBeInTheDocument();
    const loading = screen.getAllByRole("status").find((el) => !el.hasAttribute("aria-live"));
    expect(loading).toHaveTextContent("Carregando a auditoria…");
    await advance(10_000);
    expect(loading).toHaveTextContent(/Está demorando mais do que o normal/);
  });

  it("sem rede e sem canal: erro com a mensagem do cliente e botão para tentar de novo", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await open();
    await advance(0);
    expect(screen.getByRole("heading", { level: 1, name: "Não conseguimos carregar a auditoria" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Não conseguimos falar com o Rampa.");
    fetchMock.mockImplementation(async (input) => jsonResponse(String(input) === SUMMARY_URL ? summary : { data: [] }));
    vi.useRealTimers();
    await userEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Auditando exemplo.com.br" })).toBeInTheDocument();
  });

  it("canal recusado por limite de canais: a tela segue pelo resumo, com aviso, e o GET periódico mantém os números", async () => {
    const { channel } = await open();
    act(() => channel().refuse({ error: { code: "channel_limit_reached", message: "Esta conexão já acompanha auditorias demais." } }));
    await advance(0);
    expect(screen.getByRole("heading", { level: 1, name: "Auditando exemplo.com.br" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText(/Sem atualização ao vivo/).closest("div")).toHaveTextContent(
      "Sem atualização ao vivo. Os números são atualizados a cada 30 segundos.",
    );
    expect(screen.queryByText("Ao vivo")).not.toBeInTheDocument();

    summary = auditSummary({ status: "running", pages_found: 5, pages_scanned: 3, revision: 4 });
    await advance(SILENCE_MS + BATCH_MS);
    expect(stat("Analisadas")).toHaveTextContent("3");
  });

  it("canal recusado e auditoria encerrada: mostra o relatório", async () => {
    summary = auditSummary({ status: "completed", pages_found: 1, pages_scanned: 1 });
    const { channel } = await open();
    act(() => channel().refuse({ error: { code: "channel_limit_reached", message: "Limite." } }));
    await advance(BATCH_MS);
    expect(screen.getByRole("heading", { level: 1, name: "Relatório de exemplo.com.br" })).toBeInTheDocument();
  });

  it("feed: 20 páginas seguidas buscam a lista no máximo uma vez a cada 5 s, mais uma no fim", async () => {
    const { channel } = await open();
    act(() => channel().reply(at(1, { pages_found: 20 })));
    for (let n = 1; n <= 20; n++) {
      const id = `${PAGE_ID.slice(0, -2)}${String(n).padStart(2, "0")}`;
      pages = [...pages, { ...pageOf(id), url: `https://exemplo.com.br/p${n}` }];
      act(() =>
        channel().push("page_scanned", {
          ...at(1 + n, { pages_found: 20, pages_scanned: n }),
          page_id: id,
          counts_by_severity: zero,
          needs_review_count: 0,
        }),
      );
      await advance(BATCH_MS);
    }
    // 10 s de varredura: a do abrir mais uma por janela de 5 s.
    expect(pagesGets()).toBeLessThanOrEqual(3);
    act(() => channel().push("audit_completed", { ...at(30, { status: "completed", pages_found: 20, pages_scanned: 20 }), score: null }));
    await advanceInSteps(BATCH_MS + PAGES_REFRESH_MS);
    expect(pagesGets()).toBeLessThanOrEqual(4);
    const feed = screen.getByRole("region", { name: "Atividade" });
    expect(within(feed).getAllByRole("listitem")[0]).toHaveTextContent("/p20 analisada");
  });

  it("feed: página ausente da lista (ou busca que falhou) tenta de novo na janela seguinte, até o limite", async () => {
    const { channel } = await open();
    act(() => channel().reply(at(1, {})));
    act(() =>
      channel().push("page_scanned", { ...at(2, { pages_scanned: 1 }), page_id: PAGE_ID, counts_by_severity: zero, needs_review_count: 0 }),
    );
    await advanceInSteps(BATCH_MS + PAGES_REFRESH_MS);
    const afterFirstTry = pagesGets();
    expect(within(screen.getByRole("region", { name: "Atividade" })).getByRole("listitem")).toHaveTextContent("Página analisada");

    // A página entra na lista depois: a próxima janela traz o caminho.
    pages = [{ ...pageOf(PAGE_ID), url: "https://exemplo.com.br/contato" }];
    await advanceInSteps(PAGES_REFRESH_MS);
    expect(pagesGets()).toBe(afterFirstTry + 1);
    expect(within(screen.getByRole("region", { name: "Atividade" })).getByRole("listitem")).toHaveTextContent("/contato analisada");

    // Uma página que nunca aparece desiste depois de PAGES_MAX_TRIES buscas.
    const ghost = "99999999-2222-4333-8444-555555555555";
    act(() =>
      channel().push("page_scanned", { ...at(3, { pages_scanned: 2, pages_found: 5 }), page_id: ghost, counts_by_severity: zero, needs_review_count: 0 }),
    );
    await advance(BATCH_MS);
    const before = pagesGets();
    await advanceInSteps(PAGES_REFRESH_MS * (PAGES_MAX_TRIES + 3));
    expect(pagesGets() - before).toBe(PAGES_MAX_TRIES);
  });
});

function pageOf(id: string): PageSummary {
  return {
    id,
    url: "https://exemplo.com.br/",
    final_url: null,
    title: null,
    status: "done",
    http_status: 200,
    error: null,
    scanned_at: null,
    counts_by_severity: zero,
    needs_review_count: 0,
    passed_count: null,
    login_wall: null,
  };
}

const pagesGets = () => fetchMock.mock.calls.filter(([url]) => String(url) === PAGES_URL).length;

describe("AuditPage: auditorias recentes deste navegador (RF-RA018)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("CA1.2: abrir o link de uma auditoria grava na lista, com o endereço, a criação e o status", async () => {
    expect(readRecent()).toEqual([]);
    await open();
    expect(readRecent()).toEqual([
      {
        id: AUDIT_ID,
        startUrl: "https://exemplo.com.br/",
        createdAt: "2026-11-12T10:00:00Z",
        status: "running",
        lastOpenedAt: "2026-11-12T14:00:00.000Z",
      },
    ]);
  });

  it("CA1.2: não grava com 'não encontrada' (GET 404 e join recusado)", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse({ error: { code: "audit_not_found", message: "Auditoria não encontrada." } }, { status: 404 }),
    );
    const { channel } = await open();
    act(() => channel().refuse({ error: { code: "audit_not_found", message: "Auditoria não encontrada." } }));
    await advance(0);
    expect(screen.getByRole("heading", { level: 1, name: "Auditoria não encontrada" })).toBeInTheDocument();
    expect(readRecent()).toEqual([]);
  });

  it("CA1.2: não grava com o resumo carregado se o canal disser 'não encontrada' antes", async () => {
    let release: (r: Response) => void = () => undefined;
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => (release = resolve)));
    const { channel } = await open();
    act(() => channel().refuse({ error: { code: "audit_not_found", message: "Auditoria não encontrada." } }));
    release(jsonResponse(summary));
    await advance(0);
    expect(readRecent()).toEqual([]);
  });

  it("CA1.3: o status ao vivo do canal atualiza o item, sem renovar lastOpenedAt", async () => {
    const { channel } = await open();
    const opened = readRecent()[0]!.lastOpenedAt;
    await advance(60_000);
    act(() => channel().reply(at(2, { status: "completed", pages_scanned: 5 })));
    await advance(BATCH_MS);
    expect(readRecent()).toEqual([expect.objectContaining({ id: AUDIT_ID, status: "completed", lastOpenedAt: opened })]);
  });

  it("CA4.2: sem armazenamento local, a tela da auditoria funciona normalmente", async () => {
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new DOMException("bloqueado", "SecurityError");
    });
    await open();
    expect(screen.getByRole("heading", { level: 1, name: "Auditando exemplo.com.br" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

// Exportação em JSON (RF-RA016): a região de status da exportação é a exceção à região viva
// única da tela. Garantias: um anúncio por ação, só na região da exportação; a região da tela
// não muda nem repete a conclusão da auditoria; o foco fica no botão.
describe("AuditPage: exportação em JSON e a região viva da tela (RF-RA016)", () => {
  const EXPORT_URL = `/api/audits/${AUDIT_ID}/export.json`;
  const DOCUMENT = '{"schema_version": "1", "findings": []}';
  const STARTED = "Preparando o arquivo JSON do relatório.";
  const DONE = "Arquivo preparado. O download foi iniciado.";
  const UNAVAILABLE = "Não conseguimos gerar o arquivo JSON agora. Seu relatório continua salvo. Tente de novo em alguns minutos.";
  const NOT_FOUND = "Auditoria não encontrada. Confira o endereço do relatório.";
  const original = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
  let exportReplies: (() => Response)[];
  let downloads: string[];

  const file = () =>
    new Response(DOCUMENT, {
      headers: { "Content-Type": "application/json", "Content-Length": String(new TextEncoder().encode(DOCUMENT).length) },
    });
  const failure = (status: number, code: string, message: string) => () =>
    jsonResponse({ error: { code, message } }, { status });

  /** Textos que uma região teve, a cada troca de conteúdo (repetição aparece duas vezes). */
  function record(region: Element) {
    const said: string[] = [];
    new MutationObserver(() => {
      const text = region.textContent ?? "";
      if (text !== "") said.push(text);
    }).observe(region, { childList: true, characterData: true, subtree: true });
    return said;
  }

  beforeEach(() => {
    exportReplies = [];
    downloads = [];
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input) !== EXPORT_URL) return base(input, init);
      const reply = exportReplies.shift();
      if (!reply) throw new Error("exportação pedida mais vezes que o esperado");
      return reply();
    });
    URL.createObjectURL = vi.fn(() => "blob:http://localhost/relatorio");
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push(this.download);
    });
  });
  afterEach(() => {
    URL.createObjectURL = original.create;
    URL.revokeObjectURL = original.revoke;
    vi.restoreAllMocks();
  });

  it("conclusão ao vivo: anunciada uma vez; o botão aparecer e exportar (sucesso e erro) não mexem na região da tela", async () => {
    const { channel, container } = await open();
    act(() => channel().reply(at(1, { pages_scanned: 4 })));
    const said = recordLive();
    summary = auditSummary({ status: "completed", pages_found: 5, pages_scanned: 5, revision: 2, finished_at: "2026-11-12T14:00:09Z" });
    act(() => channel().push("audit_completed", { ...at(2, { status: "completed", pages_scanned: 5 }), score: null }));
    await advance(BATCH_MS);
    const completed = "Auditoria concluída: 0 problemas em 5 páginas.";
    expect(said).toEqual([completed]);
    // A tela de progresso concluída não oferece a exportação; só o relatório.
    expect(screen.queryByRole("button", { name: "Exportar JSON" })).not.toBeInTheDocument();

    vi.useRealTimers();
    await userEvent.click(screen.getByRole("button", { name: "Ver relatório" }));
    const exportButton = await screen.findByRole("button", { name: "Exportar JSON" });
    // O botão aparece com a região dele vazia, e a região da tela não fala de novo.
    const exportRegion = document.querySelector(EXPORT_REGION)!;
    expect(exportRegion).toBeEmptyDOMElement();
    expect(said).toEqual([completed]);
    const exported = record(exportRegion);

    exportReplies.push(file, failure(503, "export_unavailable", UNAVAILABLE));
    exportButton.focus();
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(exportRegion).toHaveTextContent(DONE));
    expect(exportButton).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(exportRegion).toHaveTextContent(UNAVAILABLE));

    expect(exported).toEqual([STARTED, DONE, STARTED, UNAVAILABLE]);
    expect(said).toEqual([completed]);
    expect(live()).toHaveTextContent(completed);
    expect(downloads).toEqual([`rampa-auditoria-${AUDIT_ID}.json`]);
    expect(exportButton).toHaveFocus();
    // Duas regiões vivas: a da tela e a da exportação; nenhum alerta.
    expect(container.querySelectorAll("[aria-live]")).toHaveLength(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it("auditoria já concluída ao abrir: exportar (erro e depois sucesso) deixa a região da tela vazia", async () => {
    summary = auditSummary({ status: "completed", pages_found: 1, pages_scanned: 1, finished_at: "2026-11-12T14:00:09Z" });
    const { channel } = await open();
    act(() => channel().reply(at(1, { status: "completed", pages_found: 1, pages_scanned: 1 })));
    await advance(BATCH_MS);
    vi.useRealTimers();
    const exportButton = await screen.findByRole("button", { name: "Exportar JSON" });
    const said = recordLive();
    const exportRegion = document.querySelector(EXPORT_REGION)!;
    const exported = record(exportRegion);

    exportReplies.push(failure(404, "audit_not_found", NOT_FOUND), file);
    await userEvent.click(exportButton);
    await vi.waitFor(() => expect(exportRegion).toHaveTextContent(NOT_FOUND));
    await userEvent.click(exportButton);
    await vi.waitFor(() => expect(exportRegion).toHaveTextContent(DONE));

    expect(exported).toEqual([STARTED, NOT_FOUND, STARTED, DONE]);
    expect(said).toEqual([]);
    expect(live()).toBeEmptyDOMElement();
    expect(exportButton).toHaveFocus();
  });
});
