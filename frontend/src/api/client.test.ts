import { jsonResponse } from "../../test/render";
import {
  AUDIT_ID,
  AXE_COLOR_CONTRAST,
  AXE_HTML_HAS_LANG,
  AXE_IMAGE_ALT,
  AXE_LINK_NAME,
  PAGE_ID,
  auditSummary,
  axeMessages,
} from "../../test/fixtures";
import {
  ApiError,
  createAudit,
  fetchAuditExport,
  getAudit,
  getAxeMessages,
  getFinding,
  getPage,
  isAxeMessagesResponse,
  listFindings,
  listPages,
} from "./client";

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function lastCall() {
  const [url, init] = fetchMock.mock.calls.at(-1)!;
  return { url: String(url), init: init ?? {} };
}

async function caught(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error("a promessa não falhou");
}

describe("cliente da API", () => {
  it("busca o resumo da auditoria e devolve o corpo tipado", async () => {
    fetchMock.mockResolvedValue(jsonResponse(auditSummary({ revision: 7 })));
    const audit = await getAudit(AUDIT_ID);
    expect(audit.revision).toBe(7);
    expect(lastCall().url).toBe(`/api/audits/${AUDIT_ID}`);
    expect(new Headers(lastCall().init.headers).get("Accept")).toBe("application/json");
  });

  it("monta os caminhos aninhados sob a auditoria, com os ids codificados", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ data: [] }));
    await listPages(AUDIT_ID);
    expect(lastCall().url).toBe(`/api/audits/${AUDIT_ID}/pages`);
    await getPage(AUDIT_ID, PAGE_ID);
    expect(lastCall().url).toBe(`/api/audits/${AUDIT_ID}/pages/${PAGE_ID}`);
    await getFinding(AUDIT_ID, "a/b?c");
    expect(lastCall().url).toBe(`/api/audits/${AUDIT_ID}/findings/a%2Fb%3Fc`);
  });

  it("passa filtros e cursor dos achados na query, sem os vazios", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ data: [], next_cursor: null, total: 0 }));
    await listFindings(AUDIT_ID, { severity: "critical", needs_review: "false", sort: "severity" }, "abc+/=");
    const url = new URL(lastCall().url, "http://x");
    expect(url.pathname).toBe(`/api/audits/${AUDIT_ID}/findings`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      severity: "critical",
      needs_review: "false",
      sort: "severity",
      cursor: "abc+/=",
    });
    await listFindings(AUDIT_ID);
    expect(lastCall().url).toBe(`/api/audits/${AUDIT_ID}/findings`);
  });

  it("cria a auditoria com POST, JSON e Idempotency-Key", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ id: AUDIT_ID }, { status: 202 }));
    const created = await createAudit({ url: "exemplo.com.br" }, "chave-1");
    expect(created.id).toBe(AUDIT_ID);
    const { url, init } = lastCall();
    expect(url).toBe("/api/audits");
    expect(init.method).toBe("POST");
    const headers = new Headers(init.headers);
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(headers.get("Idempotency-Key")).toBe("chave-1");
    expect(JSON.parse(String(init.body))).toEqual({ url: "exemplo.com.br" });
  });

  it("erro da API sai com o code, a message em português e o status", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        { error: { code: "audit_not_found", message: "Auditoria não encontrada. Confira o endereço do relatório." } },
        { status: 404 },
      ),
    );
    const error = await caught(getAudit(AUDIT_ID));
    expect(error).toMatchObject({
      code: "audit_not_found",
      message: "Auditoria não encontrada. Confira o endereço do relatório.",
      status: 404,
      retryAfter: null,
    });
  });

  it("422 de URL recusada mantém a mensagem da API", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        { error: { code: "unsupported_scheme", message: "Só endereços web (http:// ou https://) podem ser auditados." } },
        { status: 422 },
      ),
    );
    const error = await caught(createAudit({ url: "ftp://exemplo.com" }));
    expect(error.code).toBe("unsupported_scheme");
    expect(error.message).toBe("Só endereços web (http:// ou https://) podem ser auditados.");
  });

  it("429 traz o retry_after do corpo como data", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        {
          error: {
            code: "rate_limited",
            message: "Você atingiu o limite de auditorias por hora. Tente de novo a partir das 14:32.",
            retry_after: "2026-11-12T17:32:00Z",
          },
        },
        { status: 429, headers: { "Retry-After": "120" } },
      ),
    );
    const error = await caught(createAudit({ url: "exemplo.com.br" }));
    expect(error.code).toBe("rate_limited");
    expect(error.status).toBe(429);
    expect(error.retryAfter?.toISOString()).toBe("2026-11-12T17:32:00.000Z");
    expect(error.message).toMatch(/14:32/);
  });

  it("429 sem retry_after no corpo usa o cabeçalho Retry-After (segundos)", async () => {
    vi.useFakeTimers({ now: new Date("2026-11-12T10:00:00Z") });
    fetchMock.mockResolvedValue(
      jsonResponse({ error: { code: "rate_limited", message: "Limite." } }, { status: 429, headers: { "Retry-After": "90" } }),
    );
    const error = await caught(getAudit(AUDIT_ID));
    expect(error.retryAfter?.toISOString()).toBe("2026-11-12T10:01:30.000Z");
  });

  it("erro sem message usa a mensagem do i18n para o código", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ error: { code: "daily_limit_reached" } }, { status: 429 }));
    const error = await caught(createAudit({ url: "exemplo.com.br" }));
    expect(error.message).toBe("O limite de auditorias de hoje acabou. Tente de novo amanhã.");
  });

  it("queda de rede vira network_error, com status 0 e mensagem em português", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const error = await caught(getAudit(AUDIT_ID));
    expect(error).toMatchObject({ code: "network_error", status: 0 });
    expect(error.message).toBe("Não conseguimos falar com o Rampa. Confira a sua conexão e tente de novo.");
  });

  it("resposta fora do formato (502 do proxy em HTML) vira unexpected_response", async () => {
    fetchMock.mockResolvedValue(new Response("<html>Bad Gateway</html>", { status: 502 }));
    const error = await caught(getAudit(AUDIT_ID));
    expect(error).toMatchObject({ code: "unexpected_response", status: 502 });
  });

  it("200 sem corpo JSON também é unexpected_response", async () => {
    fetchMock.mockResolvedValue(new Response("", { status: 200 }));
    const error = await caught(getAudit(AUDIT_ID));
    expect(error.code).toBe("unexpected_response");
  });

  it("cancelamento passa adiante como AbortError, sem virar erro de rede", async () => {
    const controller = new AbortController();
    fetchMock.mockImplementation(async () => {
      controller.abort();
      throw new DOMException("Aborted", "AbortError");
    });
    await expect(getAudit(AUDIT_ID, { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("mensagens do axe (GET /api/axe/messages, RF-RA007)", () => {
  it("busca o catálogo e devolve o corpo na forma do contrato", async () => {
    const body = axeMessages();
    fetchMock.mockResolvedValue(jsonResponse(body));
    expect(await getAxeMessages()).toEqual(body);
    expect(lastCall().url).toBe("/api/axe/messages");
  });

  it("200 com JSON ilegível vira unexpected_response; 404 e rede, os erros de sempre", async () => {
    fetchMock.mockResolvedValue(new Response("{", { status: 200, headers: { "Content-Type": "application/json" } }));
    expect((await caught(getAxeMessages())).code).toBe("unexpected_response");
    fetchMock.mockResolvedValue(new Response("Not Found", { status: 404 }));
    expect(await caught(getAxeMessages())).toMatchObject({ code: "unexpected_response", status: 404 });
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    expect((await caught(getAxeMessages())).code).toBe("network_error");
  });
});

// CA3.1, FR-004 (T013): o corpo é conferido por inteiro contra `AxeMessagesResponse` e
// `AxeMessage` (shared/openapi.json) e contra as regras do backend (`Rampa.AxeMessages.Catalog`,
// `Rampa.CompiledCatalog`). Qualquer desvio: `unexpected_response` e o catálogo fica indisponível.
describe("mensagens do axe: validação integral do catálogo (CA3.1, FR-004)", () => {
  const VERSION = "5c124158d2b5";
  /** Catálogo com `image-alt` alterado (a única mensagem, então a ordem não interfere). */
  const withImageAlt = (changes: Record<string, unknown>) => ({ content_version: VERSION, messages: [{ ...AXE_IMAGE_ALT, ...changes }] });
  const NBSP = "\u00A0";
  // Um grafema cada: astral (2 unidades UTF-16), "é" decomposto (2 code points), família com ZWJ.
  const EMOJI = "\u{1F600}";
  const E_ACUTE = "e\u0301";
  const FAMILY = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}";

  async function expectAccepted(body: unknown) {
    expect(isAxeMessagesResponse(body)).toBe(true);
    fetchMock.mockResolvedValue(jsonResponse(body));
    expect(await getAxeMessages()).toEqual(body);
  }

  async function expectRejected(body: unknown) {
    expect(isAxeMessagesResponse(body)).toBe(false);
    fetchMock.mockResolvedValue(jsonResponse(body));
    expect(await caught(getAxeMessages())).toMatchObject({ code: "unexpected_response", status: 200 });
  }

  it.each<[string, unknown]>([
    ["título com 80 caracteres", withImageAlt({ title: "x".repeat(80) })],
    ["orientação com 400 caracteres", withImageAlt({ how_to_fix: "x".repeat(400) })],
    ["título e orientação com 1 caractere", withImageAlt({ title: "x", how_to_fix: "y" })],
    ["rule_id com 128 caracteres", withImageAlt({ rule_id: `a${"-b".repeat(63)}a` })],
    ["título com 80 emojis astrais (160 unidades UTF-16)", withImageAlt({ title: EMOJI.repeat(80) })],
    ["título com 80 'é' decompostos (160 code points)", withImageAlt({ title: E_ACUTE.repeat(80) })],
    ["orientação com 400 grafemas de família com ZWJ", withImageAlt({ how_to_fix: FAMILY.repeat(400) })],
    ["título com 79 letras e um emoji", withImageAlt({ title: `${"x".repeat(79)}${EMOJI}` })],
    ["NBSP e acentos no meio do texto", withImageAlt({ title: `Texto${NBSP}alternativo das imagens`, how_to_fix: "Descreva a função da imagem." })],
    ["U+FEFF na ponta (o String.trim do Elixir não remove)", withImageAlt({ title: "\uFEFFTexto" })],
    ["lista vazia", { content_version: VERSION, messages: [] }],
    ["rule_id em ordem de bytes ('a' < 'a-b' < 'a0')", { content_version: VERSION, messages: ["a", "a-b", "a0"].map((rule_id) => ({ ...AXE_IMAGE_ALT, rule_id })) }],
  ])("aceita %s", async (_case, body) => {
    await expectAccepted(body);
  });

  it.each<[string, unknown]>([
    // Tamanho, contado em grafemas como o `String.length/1` do backend.
    ["título com 81 caracteres", withImageAlt({ title: "x".repeat(81) })],
    ["orientação com 401 caracteres", withImageAlt({ how_to_fix: "x".repeat(401) })],
    ["rule_id com 129 caracteres", withImageAlt({ rule_id: `a${"-b".repeat(64)}` })],
    ["título com 81 emojis astrais", withImageAlt({ title: EMOJI.repeat(81) })],
    ["título com 81 'é' decompostos", withImageAlt({ title: E_ACUTE.repeat(81) })],
    ["título com 80 letras e um emoji", withImageAlt({ title: `${"x".repeat(80)}${EMOJI}` })],
    ["título vazio", withImageAlt({ title: "" })],
    ["orientação vazia", withImageAlt({ how_to_fix: "" })],
    // Caractere de controle (`@control_chars`: U+0000–U+001F, U+007F–U+009F), em qualquer lugar.
    ["U+0085 no meio do título", withImageAlt({ title: "Texto\u0085alternativo" })],
    ["U+009F no meio da orientação", withImageAlt({ how_to_fix: "Descreva\u009Fa imagem." })],
    ["U+007F no meio do título", withImageAlt({ title: "Texto\u007Falternativo" })],
    ["U+0000 no meio do título", withImageAlt({ title: "Texto\u0000alternativo" })],
    ["tab no meio do título", withImageAlt({ title: "Texto\talternativo" })],
    ["quebra de linha no meio da orientação", withImageAlt({ how_to_fix: "Descreva a imagem.\nUse alt." })],
    // Espaço nas pontas (o que o `String.trim/1` do Elixir remove).
    ["espaço no fim do título", withImageAlt({ title: "Texto alternativo " })],
    ["espaço no começo da orientação", withImageAlt({ how_to_fix: " Descreva a imagem." })],
    ["NBSP no começo do título", withImageAlt({ title: `${NBSP}Texto alternativo` })],
    ["NBSP no fim da orientação", withImageAlt({ how_to_fix: `Descreva a imagem.${NBSP}` })],
    ["U+3000 no fim do título", withImageAlt({ title: "Texto alternativo\u3000" })],
    ["U+2028 no começo do título", withImageAlt({ title: "\u2028Texto alternativo" })],
    ["título só com espaços", withImageAlt({ title: "  " })],
    // rule_id
    ["rule_id com maiúscula e sublinhado", withImageAlt({ rule_id: "Image_Alt" })],
    ["rule_id com espaço", withImageAlt({ rule_id: "image alt" })],
    ["rule_id com hífen na ponta", withImageAlt({ rule_id: "image-alt-" })],
    ["rule_id com hífen duplo", withImageAlt({ rule_id: "image--alt" })],
    ["rule_id vazio", withImageAlt({ rule_id: "" })],
    ["rule_id com quebra de linha no fim", withImageAlt({ rule_id: "image-alt\n" })],
    ["rule_id que não é texto", withImageAlt({ rule_id: 7 })],
    // Ordem canônica do backend: estritamente crescente.
    ["rule_id repetido", axeMessages([AXE_COLOR_CONTRAST, AXE_IMAGE_ALT, { ...AXE_IMAGE_ALT, title: "Outra" }])],
    ["rule_id fora de ordem", axeMessages([AXE_IMAGE_ALT, AXE_COLOR_CONTRAST])],
    ["rule_id fora de ordem só no fim", axeMessages([AXE_COLOR_CONTRAST, AXE_HTML_HAS_LANG, AXE_LINK_NAME, AXE_IMAGE_ALT])],
    // content_version: 12 dígitos hexadecimais minúsculos.
    ["content_version com maiúsculas", { ...axeMessages(), content_version: "5C124158D2B5" }],
    ["content_version com 11 caracteres", { ...axeMessages(), content_version: "5c124158d2b" }],
    ["content_version com 13 caracteres", { ...axeMessages(), content_version: "5c124158d2b5a" }],
    ["content_version fora do hexadecimal", { ...axeMessages(), content_version: "5c124158d2bg" }],
    ["content_version com quebra de linha no fim", { ...axeMessages(), content_version: "5c124158d2b5\n" }],
    ["content_version que não é texto", { ...axeMessages(), content_version: 5124158 }],
    // Propriedades (`additionalProperties: false`, `required`) e tipos.
    ["propriedade extra no item", withImageAlt({ severity: "critical" })],
    ["propriedade extra na raiz", { ...axeMessages(), novo: true }],
    ["sem messages", { content_version: VERSION }],
    ["sem content_version", { messages: [AXE_IMAGE_ALT] }],
    ["item sem how_to_fix", { content_version: VERSION, messages: [{ rule_id: "image-alt", title: "Texto alternativo das imagens" }] }],
    ["orientação que não é texto", withImageAlt({ how_to_fix: null })],
    ["título que não é texto", withImageAlt({ title: ["Texto"] })],
    ["item que não é objeto", { content_version: VERSION, messages: ["image-alt"] }],
    ["messages que não é lista", { content_version: VERSION, messages: {} }],
    ["lista em vez de objeto", [AXE_IMAGE_ALT]],
    ["null", null],
  ])("recusa %s", async (_case, body) => {
    await expectRejected(body);
  });
});

// --- Exportação em JSON (RF-RA016, T007) ------------------------------------------------------

const EXPORT_PATH = `/api/audits/${AUDIT_ID}/export.json`;
// Acentos e espaços de propósito: o tamanho em bytes (UTF-8) difere do número de caracteres, e
// um parse seguido de `JSON.stringify` mudaria o texto. Zero, nulo e listas vazias no documento.
const DOCUMENT = '{"schema_version": "1", "audit": {"score": 0, "error": null}, "pages": [], "nota": "Conteúdo não textual"}';
const byteLength = (text: string) => new TextEncoder().encode(text).length;

function exportResponse(body: string = DOCUMENT, headers: Record<string, string | null> = {}, status = 200) {
  const all: Record<string, string> = {};
  const defaults: Record<string, string | null> = {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(byteLength(body)),
    "Content-Disposition": `attachment; filename="rampa-auditoria-${AUDIT_ID}.json"`,
    ...headers,
  };
  for (const [name, value] of Object.entries(defaults)) if (value !== null) all[name] = value;
  return new Response(body, { status, headers: all });
}

describe("exportação em JSON (GET /api/audits/:id/export.json, RF-RA016)", () => {
  it("devolve o Blob completo, sem parse, com o nome montado do id canônico", async () => {
    const json = vi.spyOn(Response.prototype, "json");
    const text = vi.spyOn(Response.prototype, "text");
    // O cabeçalho diz outro nome: quem manda é o id pedido.
    fetchMock.mockResolvedValue(exportResponse(DOCUMENT, { "Content-Disposition": 'attachment; filename="../outro.json"' }));
    const file = await fetchAuditExport(AUDIT_ID);
    expect(file.filename).toBe(`rampa-auditoria-${AUDIT_ID}.json`);
    expect(file.blob.size).toBe(byteLength(DOCUMENT));
    expect(byteLength(DOCUMENT)).toBeGreaterThan(DOCUMENT.length);
    // Byte a byte o que chegou: zero, nulo, lista vazia e espaços preservados.
    expect(await file.blob.text()).toBe(DOCUMENT);
    expect(json).not.toHaveBeenCalled();
    expect(text).not.toHaveBeenCalled();
    const { url, init } = lastCall();
    expect(url).toBe(EXPORT_PATH);
    expect(new Headers(init.headers).get("Accept")).toBe("application/json");
    expect(init.method ?? "GET").toBe("GET");
    json.mockRestore();
    text.mockRestore();
  });

  it("aceita application/json sem parâmetros e arquivo vazio com Content-Length 0", async () => {
    fetchMock.mockResolvedValue(exportResponse("", { "Content-Type": "application/json", "Content-Length": "0" }));
    const file = await fetchAuditExport(AUDIT_ID);
    expect(file.blob.size).toBe(0);
  });

  it.each<[string, string | null]>([
    ["ausente", null],
    ["vazio", ""],
    ["negativo", "-1"],
    ["decimal", "10.5"],
    ["não numérico", "dez"],
    ["lista repetida", `${byteLength(DOCUMENT)}, ${byteLength(DOCUMENT)}`],
    ["acima do inteiro seguro", "9007199254740993"],
  ])("Content-Length %s: unexpected_response, sem arquivo", async (_case, length) => {
    fetchMock.mockResolvedValue(exportResponse(DOCUMENT, { "Content-Length": length }));
    expect(await caught(fetchAuditExport(AUDIT_ID))).toMatchObject({ code: "unexpected_response", status: 200 });
  });

  it.each<[string, number]>([
    ["menor (transferência cortada)", byteLength(DOCUMENT) + 10],
    ["maior", byteLength(DOCUMENT) - 1],
  ])("corpo %s que o Content-Length: export_incomplete, recuperável", async (_case, declared) => {
    fetchMock.mockResolvedValue(exportResponse(DOCUMENT, { "Content-Length": String(declared) }));
    const error = await caught(fetchAuditExport(AUDIT_ID));
    expect(error).toMatchObject({ code: "export_incomplete", status: 200 });
    expect(error.message).toBe("O arquivo JSON chegou incompleto, então o download não foi iniciado. Tente de novo.");
  });

  it("corpo interrompido no meio da leitura: export_incomplete", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"schema_version":'));
        controller.error(new TypeError("terminated"));
      },
    });
    fetchMock.mockResolvedValue(
      new Response(stream, { headers: { "Content-Type": "application/json", "Content-Length": "500" } }),
    );
    expect((await caught(fetchAuditExport(AUDIT_ID))).code).toBe("export_incomplete");
  });

  it.each<[string, string | null]>([
    ["HTML", "text/html; charset=utf-8"],
    ["texto", "text/plain"],
    ["schema+json", "application/schema+json"],
    ["ausente", null],
  ])("Content-Type %s: unexpected_response", async (_case, type) => {
    fetchMock.mockResolvedValue(exportResponse(DOCUMENT, { "Content-Type": type }));
    expect((await caught(fetchAuditExport(AUDIT_ID))).code).toBe("unexpected_response");
  });

  it("2xx que não é 200 (204, 206): unexpected_response", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204, headers: { "Content-Type": "application/json", "Content-Length": "0" } }));
    expect(await caught(fetchAuditExport(AUDIT_ID))).toMatchObject({ code: "unexpected_response", status: 204 });
    fetchMock.mockResolvedValue(exportResponse(DOCUMENT, {}, 206));
    expect(await caught(fetchAuditExport(AUDIT_ID))).toMatchObject({ code: "unexpected_response", status: 206 });
  });

  it.each<[number, string, string]>([
    [404, "audit_not_found", "Auditoria não encontrada. Confira o endereço do relatório."],
    [
      409,
      "export_not_ready",
      "O relatório completo só pode ser exportado quando a auditoria termina com resultado. Se ela ainda está em andamento, aguarde a conclusão; se foi interrompida ou cancelada, audite de novo.",
    ],
    [503, "export_unavailable", "Não conseguimos gerar o arquivo JSON agora. Seu relatório continua salvo. Tente de novo em alguns minutos."],
    [500, "internal_error", "Ocorreu um erro inesperado. Tente de novo em alguns instantes."],
  ])("HTTP %i preserva o code e a message da API", async (status, code, message) => {
    fetchMock.mockResolvedValue(jsonResponse({ error: { code, message: `${message} (da API)` } }, { status }));
    expect(await caught(fetchAuditExport(AUDIT_ID))).toMatchObject({ code, message: `${message} (da API)`, status });
    // Sem `message` no corpo, o texto do i18n para o mesmo código.
    fetchMock.mockResolvedValue(jsonResponse({ error: { code } }, { status }));
    expect(await caught(fetchAuditExport(AUDIT_ID))).toMatchObject({ code, message, status });
  });

  it("queda de rede: network_error, status 0", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await caught(fetchAuditExport(AUDIT_ID))).toMatchObject({ code: "network_error", status: 0 });
  });

  it("id fora da forma canônica: audit_not_found sem chamar a API", async () => {
    expect((await caught(fetchAuditExport(AUDIT_ID.toUpperCase()))).code).toBe("audit_not_found");
    expect((await caught(fetchAuditExport("../health"))).code).toBe("audit_not_found");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("cancelamento antes da resposta passa adiante como AbortError", async () => {
    const controller = new AbortController();
    fetchMock.mockImplementation(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
        }),
    );
    const pending = fetchAuditExport(AUDIT_ID, { signal: controller.signal });
    expect(lastCall().init.signal).toBe(controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  it("cancelamento durante a leitura do corpo também é AbortError, não arquivo incompleto", async () => {
    const controller = new AbortController();
    const stream = new ReadableStream<Uint8Array>({
      start(stream) {
        stream.enqueue(new TextEncoder().encode("{"));
        controller.signal.addEventListener("abort", () => stream.error(new DOMException("Aborted", "AbortError")));
      },
    });
    fetchMock.mockResolvedValue(new Response(stream, { headers: { "Content-Type": "application/json", "Content-Length": "500" } }));
    const pending = fetchAuditExport(AUDIT_ID, { signal: controller.signal });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
});
