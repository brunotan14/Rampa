// Apresentação localizada das regras do axe (RF-RA007, feature 003): o único lugar que decide o
// título de um achado ou de uma regra aprovada e a orientação de "Como corrigir", a partir das
// mensagens em português (`GET /api/axe/messages`), procuradas pelo `rule_id`.
//
// - A tradução vale só para o que vem do axe: achado de origem `axe` e regra aprovada. Achado da
//   IA ou de heurística mantém o próprio texto, mesmo que o `rule_id` exista no catálogo (CA3.2).
// - Sem a mensagem (catálogo carregando, com falha, fora do contrato, ou regra ausente), fica o
//   `help` original, em inglês (`lang="en"`); sem ele, "Regra <id>" (FR-004, CA3.1).
// - Título próprio de IA e heurística é português: nunca recebe `lang="en"`.
// - Top 5 sem `source` (backend anterior a esta entrega): não traduz, fica o `help` em inglês.
// Os textos saem como texto (nós de texto do React), nunca como HTML.
import type { AxeMessage, AxeMessagesResponse, FindingSource } from "./api/types";
import { t } from "./i18n";

export interface AxeCatalog {
  readonly byRule: ReadonlyMap<string, AxeMessage>;
}

// Um catálogo por resposta: o `select` roda em cada componente que usa o hook, e todos recebem o
// mesmo objeto.
const catalogs = new WeakMap<AxeMessagesResponse, AxeCatalog>();

/** Do corpo da API para a procura por `rule_id` (`select` do `useAxeMessages`). */
export function axeCatalogFrom(response: AxeMessagesResponse): AxeCatalog {
  let catalog = catalogs.get(response);
  if (catalog === undefined) {
    catalog = { byRule: new Map(response.messages.map((message) => [message.rule_id, message])) };
    catalogs.set(response, catalog);
  }
  return catalog;
}

/**
 * De onde vem o texto da regra: a origem do achado; `passed` para regra aprovada (sempre do axe);
 * `undefined` quando não se sabe (top 5 de um backend que ainda não manda `source`).
 */
export type RuleOrigin = FindingSource | "passed" | undefined;

/** Título pronto para a tela: o texto e, se não for português, o idioma (`lang`). */
export interface RuleTitle {
  text: string;
  lang: "en" | undefined;
}

const fromAxe = (origin: RuleOrigin) => origin === "axe" || origin === "passed";

function messageFor(ruleId: string, origin: RuleOrigin, catalog: AxeCatalog | null | undefined): AxeMessage | undefined {
  return fromAxe(origin) ? catalog?.byRule.get(ruleId) : undefined;
}

/**
 * Título de um achado, de um item do top 5 ou de uma regra aprovada: o do catálogo (regra do
 * axe conhecida); senão o `help` original (inglês quando é do axe ou de origem desconhecida);
 * senão "Regra <id>".
 */
export function ruleTitle(
  rule: { rule_id: string; help: string | null },
  origin: RuleOrigin,
  catalog: AxeCatalog | null | undefined,
): RuleTitle {
  const message = messageFor(rule.rule_id, origin, catalog);
  if (message) return { text: message.title, lang: undefined };
  if (rule.help !== null && rule.help.trim() !== "") {
    return { text: rule.help, lang: origin === "ai" || origin === "heuristic" ? undefined : "en" };
  }
  return { text: t.report.finding.ruleTitle(rule.rule_id), lang: undefined };
}

/** Orientação de "Como corrigir" e se ela vem enquadrada como verificação (`needs_review` do axe). */
export interface FixGuidance {
  text: string;
  /** O axe não conseguiu decidir: a orientação vale se a pessoa confirmar o problema (CA1.4). */
  review: boolean;
}

/**
 * A orientação do próprio achado tem precedência; na falta dela, a do catálogo para uma regra do
 * axe conhecida; senão, nenhuma (a seção mostra só o diagnóstico original e o link).
 */
export function fixGuidance(
  finding: { rule_id: string; source: FindingSource; how_to_fix: string | null; needs_review: boolean },
  catalog: AxeCatalog | null | undefined,
): FixGuidance | null {
  const review = finding.source === "axe" && finding.needs_review;
  if (finding.how_to_fix !== null && finding.how_to_fix.trim() !== "") return { text: finding.how_to_fix, review };
  const message = messageFor(finding.rule_id, finding.source, catalog);
  return message ? { text: message.how_to_fix, review } : null;
}
