// Cliente da API REST (PRD §9), tipado pelos tipos gerados de shared/openapi.json.
// Todo erro sai como `ApiError` com o `{code, message}` da API; sem resposta (rede caiu,
// servidor fora do ar) o código é `network_error`, e resposta fora do formato vira
// `unexpected_response`. O 429 traz `retryAfter` (de `error.retry_after` ou do cabeçalho
// `Retry-After`).
import { errorMessage } from "../i18n";
import { isRecord } from "./json";
import type { operations } from "./schema.gen";
import type { AxeMessage, AxeMessagesResponse, CreateAuditRequest, FindingsFilters, KnownErrorCode } from "./types";

// Corpo JSON da resposta de sucesso de uma operação do OpenAPI (`operationId`).
type Responses<O extends keyof operations> = operations[O]["responses"];
type JsonOk<O extends keyof operations, S extends keyof Responses<O> = 200 & keyof Responses<O>> =
  Responses<O>[S] extends { content: { "application/json": infer Body } } ? Body : never;

export class ApiError extends Error {
  /** Código estável do erro (`audit_not_found`, `network_error`...). Pode ser um código novo da API. */
  readonly code: KnownErrorCode | (string & {});
  /** Status HTTP; 0 quando não houve resposta. */
  readonly status: number;
  /** A partir de quando dá para tentar de novo (429); `null` se a API não disse. */
  readonly retryAfter: Date | null;

  constructor(code: string, message: string, status: number, retryAfter: Date | null = null) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

type RequestOptions = { signal?: AbortSignal };

const API_BASE = "/api";

function encode(segment: string) {
  return encodeURIComponent(segment);
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text === "") return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function parseRetryAfter(body: Record<string, unknown> | undefined, header: string | null): Date | null {
  const fromBody = body?.["retry_after"];
  if (typeof fromBody === "string") {
    const date = new Date(fromBody);
    if (!Number.isNaN(date.getTime())) return date;
  }
  if (header !== null) {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0) return new Date(Date.now() + seconds * 1000);
    const date = new Date(header);
    if (!Number.isNaN(date.getTime())) return date;
  }
  return null;
}

function errorFromResponse(response: Response, body: unknown): ApiError {
  const error = isRecord(body) && isRecord(body["error"]) ? body["error"] : undefined;
  const code = typeof error?.["code"] === "string" ? error["code"] : undefined;
  const retryAfter = parseRetryAfter(error, response.headers.get("Retry-After"));
  if (code === undefined) {
    return new ApiError("unexpected_response", errorMessage("unexpected_response"), response.status, retryAfter);
  }
  const message = typeof error?.["message"] === "string" && error["message"] !== "" ? error["message"] : errorMessage(code);
  return new ApiError(code, message, response.status, retryAfter);
}

/**
 * Faz a requisição e devolve o corpo JSON. Cancelamento (`AbortSignal`) passa adiante como
 * `AbortError`, para o TanStack Query tratar; o resto vira `ApiError`.
 */
async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...init,
      headers: { Accept: "application/json", ...init.headers },
      credentials: "same-origin",
    });
  } catch (cause) {
    if (init.signal?.aborted) throw cause;
    throw new ApiError("network_error", errorMessage("network_error"), 0);
  }

  const body = await readJson(response);
  if (!response.ok) throw errorFromResponse(response, body);
  if (body === undefined) {
    throw new ApiError("unexpected_response", errorMessage("unexpected_response"), response.status);
  }
  return body as T;
}

function query(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) search.set(key, String(value));
  }
  const text = search.toString();
  return text === "" ? "" : `?${text}`;
}

// --- Endpoints ---------------------------------------------------------------------------

export function getAudit(id: string, options: RequestOptions = {}) {
  return request<JsonOk<"getAudit">>(`/audits/${encode(id)}`, options);
}

export function listPages(auditId: string, options: RequestOptions = {}) {
  return request<JsonOk<"listPages">>(`/audits/${encode(auditId)}/pages`, options);
}

export function getPage(auditId: string, pageId: string, options: RequestOptions = {}) {
  return request<JsonOk<"getPage">>(`/audits/${encode(auditId)}/pages/${encode(pageId)}`, options);
}

export function listFindings(
  auditId: string,
  filters: FindingsFilters = {},
  cursor: string | null = null,
  options: RequestOptions = {},
) {
  const params = { ...filters, cursor: cursor ?? undefined };
  return request<JsonOk<"listFindings">>(`/audits/${encode(auditId)}/findings${query(params)}`, options);
}

export function getFinding(auditId: string, findingId: string, options: RequestOptions = {}) {
  return request<JsonOk<"getFinding">>(`/audits/${encode(auditId)}/findings/${encode(findingId)}`, options);
}

/** Catálogo dos critérios WCAG (conteúdo fixo, igual para todas as auditorias). */
export function getWcagCriteria(options: RequestOptions = {}) {
  return request<JsonOk<"listWcagCriteria">>("/wcag/criteria", options);
}

// Validação do corpo de `GET /api/axe/messages` contra `AxeMessagesResponse` e `AxeMessage` de
// shared/openapi.json (os dois com `additionalProperties: false`) e contra as regras que o backend
// confere ao compilar o catálogo (`Rampa.AxeMessages.Catalog`, `Rampa.CompiledCatalog`). Qualquer
// desvio torna o catálogo inteiro indisponível (FR-004): as telas mostram os textos originais.
//
// Alinhamento com o backend, que é quem produz o catálogo (o cliente não pode recusar um catálogo
// que o backend aceitou nem aceitar um que ele recusaria):
// - Tamanho (`minLength`/`maxLength`): o `ex_json_schema` conta com `String.length/1` do Elixir,
//   isto é, em grafemas (UAX #29), não em unidades UTF-16 (`string.length`) nem em code points
//   (a letra do JSON Schema). Aqui também se contam grafemas, com `Intl.Segmenter`; sem ele,
//   code points (mais estrito: nunca há menos code points que grafemas).
// - Espaço nas pontas: o backend recusa texto em que `String.trim/1` muda algo. Esse trim remove
//   os caracteres Unicode `White_Space` (inclui U+0085, que já é controle, e não inclui U+FEFF),
//   diferente do `trim()` do JavaScript (que remove U+FEFF e não U+0085). `EDGE_SPACE` é a lista
//   do Elixir.
// - Caractere de controle: `@control_chars` do backend, U+0000–U+001F e U+007F–U+009F.
// - Ordem: `rule_id` estritamente crescente (sem repetição), em ordem de bytes no backend; com o
//   alfabeto do padrão (`a-z`, `0-9`, `-`, só ASCII), é a mesma ordem do `<` entre strings aqui.
// - Padrões (`pattern`): semântica ECMA-262, a do JSON Schema e do OpenAPI. O `$` daqui não
//   aceita uma quebra de linha final (o do PCRE, no backend, aceitaria).
const AXE_RULE_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const AXE_RULE_ID_MAX = 128;
const AXE_TITLE_MAX = 80;
const AXE_HOW_TO_FIX_MAX = 400;
const AXE_CONTENT_VERSION = /^[0-9a-f]{12}$/;
const AXE_MESSAGES_KEYS = ["content_version", "messages"] as const;
const AXE_MESSAGE_KEYS = ["rule_id", "title", "how_to_fix"] as const;
// eslint-disable-next-line no-control-regex -- é exatamente o que se procura
const CONTROL_CHAR = /[\u0000-\u001F\u007F-\u009F]/u;
const EDGE_SPACE =
  /^[\t\n\v\f\r \u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]|[\t\n\v\f\r \u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]$/u;

const graphemes = typeof Intl.Segmenter === "function" ? new Intl.Segmenter("pt-BR", { granularity: "grapheme" }) : null;

/** Tamanho como o backend conta (`String.length/1` do Elixir: grafemas). */
function textLength(value: string): number {
  return graphemes === null ? [...value].length : Array.from(graphemes.segment(value)).length;
}

/** Objeto com exatamente estas chaves (`additionalProperties: false` e `required`). */
function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

/** Texto do catálogo: de 1 a `max` caracteres, sem controle nem espaço nas pontas. */
function isCatalogText(value: unknown, max: number): value is string {
  if (typeof value !== "string" || CONTROL_CHAR.test(value) || EDGE_SPACE.test(value)) return false;
  const length = textLength(value);
  return length >= 1 && length <= max;
}

function isRuleId(value: unknown): value is string {
  return typeof value === "string" && AXE_RULE_ID.test(value) && textLength(value) <= AXE_RULE_ID_MAX;
}

function isAxeMessage(value: unknown): value is AxeMessage {
  return (
    isRecord(value) &&
    hasExactKeys(value, AXE_MESSAGE_KEYS) &&
    isRuleId(value["rule_id"]) &&
    isCatalogText(value["title"], AXE_TITLE_MAX) &&
    isCatalogText(value["how_to_fix"], AXE_HOW_TO_FIX_MAX)
  );
}

/** Cada `rule_id` maior que o anterior: sem repetição e na ordem do backend. */
function isStrictlyIncreasing(messages: readonly AxeMessage[]): boolean {
  return messages.every((message, index) => index === 0 || messages[index - 1]!.rule_id < message.rule_id);
}

/** O corpo de `GET /api/axe/messages` está na forma do contrato (FR-004: senão, catálogo indisponível). */
export function isAxeMessagesResponse(value: unknown): value is AxeMessagesResponse {
  if (!isRecord(value) || !hasExactKeys(value, AXE_MESSAGES_KEYS)) return false;
  const version = value["content_version"];
  const messages = value["messages"];
  return (
    typeof version === "string" &&
    AXE_CONTENT_VERSION.test(version) &&
    Array.isArray(messages) &&
    messages.every(isAxeMessage) &&
    isStrictlyIncreasing(messages)
  );
}

/**
 * Mensagens do axe em português (RF-RA007, conteúdo fixo do deploy). Corpo fora da forma do
 * contrato vira `unexpected_response`, como um JSON ilegível: quem usa cai nos textos originais.
 */
export async function getAxeMessages(options: RequestOptions = {}): Promise<AxeMessagesResponse> {
  const body = await request<unknown>("/axe/messages", options);
  if (!isAxeMessagesResponse(body)) {
    throw new ApiError("unexpected_response", errorMessage("unexpected_response"), 200);
  }
  return body;
}

// --- Exportação em JSON (RF-RA016) -------------------------------------------------------

/** Arquivo da exportação, pronto para baixar: o corpo intacto e o nome montado do id. */
export interface AuditExportFile {
  /** Corpo exatamente como chegou (nem parse, nem `JSON.stringify`): `blob.size` = `Content-Length`. */
  blob: Blob;
  /** `rampa-auditoria-<uuid>.json`, do id canônico pedido (contrato `exportAudit`). */
  filename: string;
}

// Mesma forma que a API aceita: 36 caracteres, minúsculos (o resto seria 404 na API).
const CANONICAL_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// `Content-Length` válido: só dígitos (sem sinal, espaço, decimal ou lista "10, 10").
const CONTENT_LENGTH = /^[0-9]+$/;

/** Nome do arquivo do contrato, montado do id (não do `Content-Disposition`). */
export function exportFilename(auditId: string): string {
  return `rampa-auditoria-${auditId}.json`;
}

function isJsonMediaType(header: string | null): boolean {
  return header !== null && header.split(";")[0]!.trim().toLowerCase() === "application/json";
}

function contentLength(header: string | null): number | null {
  if (header === null || !CONTENT_LENGTH.test(header)) return null;
  const length = Number(header);
  return Number.isSafeInteger(length) ? length : null;
}

/** Libera a conexão de uma resposta que não vai ser lida. */
function discard(response: Response) {
  response.body?.cancel().catch(() => {});
}

const unexpected = (status: number) => new ApiError("unexpected_response", errorMessage("unexpected_response"), status);
const incomplete = (status: number) => new ApiError("export_incomplete", errorMessage("export_incomplete"), status);

/**
 * Baixa o relatório completo da auditoria em JSON (`GET /api/audits/:id/export.json`).
 *
 * O documento vem como `Blob`, sem virar objeto JavaScript: pode ter muitos achados, e o
 * arquivo salvo tem de ser byte a byte o que o backend gerou. Só devolve o arquivo com HTTP 200,
 * `Content-Type: application/json` e `Content-Length` válido, e quando o corpo recebido tem
 * exatamente esse tamanho. Erros:
 * - da API (404 `audit_not_found`, 409 `export_not_ready`, 503 `export_unavailable`, 500), com o
 *   `{code, message}` dela;
 * - `network_error` sem resposta; `unexpected_response` com outro status de sucesso, outro tipo
 *   ou `Content-Length` ausente/inválido; `export_incomplete` com corpo interrompido ou de
 *   tamanho diferente (nada de download parcial).
 * Cancelamento (`signal`) passa adiante como `AbortError`, em qualquer etapa.
 */
export async function fetchAuditExport(auditId: string, options: RequestOptions = {}): Promise<AuditExportFile> {
  const { signal } = options;
  if (!CANONICAL_UUID.test(auditId)) {
    throw new ApiError("audit_not_found", errorMessage("audit_not_found"), 0);
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE}/audits/${encode(auditId)}/export.json`, {
      signal,
      headers: { Accept: "application/json" },
      credentials: "same-origin",
    });
  } catch (cause) {
    if (signal?.aborted) throw cause;
    throw new ApiError("network_error", errorMessage("network_error"), 0);
  }

  if (!response.ok) throw errorFromResponse(response, await readJson(response));
  const expected = contentLength(response.headers.get("Content-Length"));
  if (response.status !== 200 || !isJsonMediaType(response.headers.get("Content-Type")) || expected === null) {
    discard(response);
    throw unexpected(response.status);
  }

  let blob: Blob;
  try {
    blob = await response.blob();
  } catch (cause) {
    // Conexão caiu ou o servidor interrompeu a transferência no meio do corpo.
    if (signal?.aborted) throw cause;
    throw incomplete(response.status);
  }
  if (signal?.aborted) throw signal.reason;
  if (blob.size !== expected) throw incomplete(response.status);
  return { blob, filename: exportFilename(auditId) };
}

/**
 * Cria uma auditoria. Com a mesma `idempotencyKey`, repetir o pedido (depois de uma queda de
 * rede, por exemplo) devolve o mesmo `id` sem criar outra auditoria (PRD §9).
 */
export function createAudit(body: CreateAuditRequest, idempotencyKey?: string, options: RequestOptions = {}) {
  return request<JsonOk<"createAudit", 202>>("/audits", {
    ...options,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
    },
    body: JSON.stringify(body),
  });
}
