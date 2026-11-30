// Hooks finos sobre o cliente da API, um por endpoint do relatório (PRD §9).
import { queryOptions, useInfiniteQuery, useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { axeCatalogFrom } from "../axeMessages";
import { catalogFrom } from "../criteria";
import {
  createAudit,
  getAudit,
  getAxeMessages,
  getFinding,
  getPage,
  getWcagCriteria,
  isApiError,
  listFindings,
  listPages,
} from "./client";
import { isRunning } from "../report";
import { queryKeys } from "./queryKeys";
import type { CreateAuditRequest, FindingsFilters } from "./types";

/**
 * Novas buscas periódicas das telas do relatório: `refetchInterval` em ms enquanto a auditoria
 * anda; `false` (padrão) não busca de novo sozinho.
 */
export interface LiveOptions {
  refetchInterval?: number | false;
}

/**
 * Resumo da auditoria. Com `liveMs`, busca de novo a cada `liveMs` enquanto a auditoria está na
 * fila ou em varredura, e para no estado final (as telas internas, que não têm o canal).
 */
export function useAudit(auditId: string, { liveMs }: { liveMs?: number } = {}) {
  return useQuery({
    queryKey: queryKeys.audit(auditId),
    queryFn: ({ signal }) => getAudit(auditId, { signal }),
    refetchInterval: liveMs ? (query) => (isRunning(query.state.data) ? liveMs : false) : false,
  });
}

export function usePages(auditId: string, { refetchInterval = false }: LiveOptions = {}) {
  return useQuery({
    queryKey: queryKeys.pages(auditId),
    queryFn: ({ signal }) => listPages(auditId, { signal }),
    refetchInterval,
  });
}

export function usePage(auditId: string, pageId: string, { refetchInterval = false }: LiveOptions = {}) {
  return useQuery({
    queryKey: queryKeys.page(auditId, pageId),
    queryFn: ({ signal }) => getPage(auditId, pageId, { signal }),
    refetchInterval,
  });
}

/** Achados com paginação por cursor: `fetchNextPage` segue o `next_cursor` (`null` = fim). */
export function useFindings(auditId: string, filters: FindingsFilters = {}, { refetchInterval = false }: LiveOptions = {}) {
  return useInfiniteQuery({
    queryKey: queryKeys.findings(auditId, filters),
    queryFn: ({ signal, pageParam }) => listFindings(auditId, filters, pageParam, { signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor,
    refetchInterval,
  });
}

/** Só o `total` de achados de cada filtro (`limit` 1), um pedido por filtro, em paralelo. */
export function useFindingsTotals(auditId: string, filtersList: readonly FindingsFilters[], { refetchInterval = false }: LiveOptions = {}) {
  return useQueries({
    queries: filtersList.map((filters) => ({
      queryKey: queryKeys.findingsTotal(auditId, filters),
      queryFn: ({ signal }: { signal: AbortSignal }) => listFindings(auditId, filters, null, { signal }),
      select: (page: { total: number | null; data: unknown[] }) => page.total ?? page.data.length,
      refetchInterval,
    })),
  });
}

export function useFinding(auditId: string, findingId: string, { refetchInterval = false }: LiveOptions = {}) {
  return useQuery({
    queryKey: queryKeys.finding(auditId, findingId),
    queryFn: ({ signal }) => getFinding(auditId, findingId, { signal }),
    refetchInterval,
  });
}

// O catálogo é conteúdo fixo do deploy: uma busca por sessão, nunca descartada do cache. Sem
// novas tentativas: na falha, o detalhe monta na hora sem o catálogo (FR-017), em vez de esperar
// o limite de `CATALOG_WAIT_MS`; a próxima tela que montar busca de novo.
const wcagCriteriaQuery = queryOptions({
  queryKey: queryKeys.wcagCriteria,
  queryFn: ({ signal }) => getWcagCriteria({ signal }),
  staleTime: Infinity,
  gcTime: Infinity,
  retry: false,
});

/**
 * Catálogo dos critérios WCAG (RF-RA007), já como `CriteriaCatalog` (procura por número). Em
 * qualquer falha, quem usa mostra só os números, como no M2.
 */
export function useWcagCriteria() {
  return useQuery({ ...wcagCriteriaQuery, select: catalogFrom });
}

/**
 * Busca o catálogo antes de alguém precisar dele (rotas do relatório): quem abre o detalhe de
 * um problema por link direto já o encontra no cache. Não busca de novo o que já chegou.
 */
export function usePrefetchWcagCriteria(enabled = true) {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (enabled) void queryClient.prefetchQuery(wcagCriteriaQuery);
  }, [enabled, queryClient]);
}

// Mesma política do catálogo WCAG: uma busca por sessão, sem novas tentativas. Na falha (404,
// 5xx, rede, corpo fora do contrato) as telas mostram os textos originais do axe (FR-004).
const axeMessagesQuery = queryOptions({
  queryKey: queryKeys.axeMessages,
  queryFn: ({ signal }) => getAxeMessages({ signal }),
  staleTime: Infinity,
  gcTime: Infinity,
  retry: false,
});

/**
 * Mensagens do axe em português (RF-RA007), já como `AxeCatalog` (procura por `rule_id`). Quem
 * usa passa `data` (ou `undefined`, enquanto carrega ou na falha) a `src/axeMessages.ts`.
 */
export function useAxeMessages() {
  return useQuery({ ...axeMessagesQuery, select: axeCatalogFrom });
}

/** Busca as mensagens do axe antes de alguém precisar delas (rotas do relatório). */
export function usePrefetchAxeMessages(enabled = true) {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (enabled) void queryClient.prefetchQuery(axeMessagesQuery);
  }, [enabled, queryClient]);
}

function randomKey(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Forma do pedido usada só para decidir a `Idempotency-Key`: sem espaços nas pontas, com
 * `https://` quando falta o esquema, host em minúsculas e sem o fragmento (o servidor
 * normaliza de verdade, RF-RA001). Endereço que o `URL` não entende fica como foi digitado.
 */
export function idempotencyScope(input: CreateAuditRequest): string {
  const raw = input.url.trim();
  let url = raw;
  try {
    const parsed = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`);
    parsed.hash = "";
    url = parsed.href;
  } catch {
    // fica o texto digitado
  }
  return `${url} ${input.page_limit ?? ""}`;
}

// Erro definitivo: repetir o mesmo pedido dá a mesma resposta (URL recusada, corpo inválido).
// O 429 passa com o tempo e o 409 é a corrida da mesma chave: nos dois, a chave continua.
function isDefinitive(error: unknown): boolean {
  return isApiError(error) && error.status >= 400 && error.status < 500 && error.status !== 429 && error.status !== 409;
}

/**
 * Cria a auditoria com `Idempotency-Key`, uma por pedido (`url` normalizada e `page_limit`).
 * Repetir o mesmo pedido depois de uma falha passageira (rede, 5xx, 429) usa a mesma chave:
 * se o primeiro chegou ao servidor e só a resposta se perdeu, volta o mesmo `id` em vez de uma
 * segunda auditoria. Depois do sucesso ou de um erro definitivo (4xx), a chave é nova.
 * Queda de rede é repetida uma vez sozinha, com a mesma chave.
 */
export function useCreateAudit() {
  const pending = useRef<{ scope: string; key: string } | null>(null);

  function keyFor(input: CreateAuditRequest): string {
    const scope = idempotencyScope(input);
    if (pending.current?.scope !== scope) pending.current = { scope, key: randomKey() };
    return pending.current.key;
  }

  return useMutation({
    mutationFn: (input: CreateAuditRequest) => createAudit(input, keyFor(input)),
    retry: (failureCount, error) => failureCount < 1 && isApiError(error) && error.code === "network_error",
    onSuccess: () => {
      pending.current = null;
    },
    onError: (error) => {
      if (isDefinitive(error)) pending.current = null;
    },
  });
}
