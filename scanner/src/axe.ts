import { AxeBuilder } from "@axe-core/playwright";
import type { Page } from "playwright";
import { CONTRACT_LIMITS, type AxeFacts, type AxeNode, type AxePass, type AxeRule } from "./contract.gen.js";
import { hasMinimumTarget } from "./contract.js";

// Varredura automática com axe-core (RF-RA003). O scanner só repassa os fatos: quem converte
// em achado, corta o HTML em 2 KB para gravar e decide a severidade é o backend.

export const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

type AxeResults = Awaited<ReturnType<AxeBuilder["analyze"]>>;
type RawRule = AxeResults["violations"][number];
type RawNode = RawRule["nodes"][number];

// A configuração única do axe na varredura. O teste de cobertura das mensagens em PT-BR
// (`test/axe-messages-coverage.test.ts`) roda este mesmo builder para saber quais regras o
// axe executa de fato.
export function axeBuilder(page: Page): AxeBuilder {
  return new AxeBuilder({ page }).withTags(AXE_TAGS);
}

export async function runAxe(page: Page): Promise<AxeFacts> {
  const results = await axeBuilder(page).analyze();
  return {
    version: results.testEngine.version,
    violations: results.violations.map(slimRule),
    incomplete: results.incomplete.map(slimRule),
    passes: results.passes.map(slimPass),
  };
}

// Regra que passou (RF-RA017): só identificação e contagem, sem os nós (o HTML deles é da
// página e não serve à aba "Aprovados"). Os cortes ficam em `contract.ts`.
function slimPass(rule: RawRule): AxePass {
  return { id: rule.id, tags: rule.tags, help: rule.help, nodes_total: rule.nodes.length };
}

// Mantém só os campos do contrato (`shared/scanner-contract.schema.json`). `any`/`all`/`none`,
// `relatedNodes`, `xpath` e `ancestry` ficam de fora para o payload não crescer. Só os primeiros
// nós da regra são convertidos (`nodes_total` guarda quantos eram, inclusive os descartados por
// não ter o mínimo de `target`); os cortes de tamanho (HTML, seletores) ficam em `contract.ts`,
// aplicados pelo servidor a toda resposta.
function slimRule(rule: RawRule): AxeRule {
  return {
    id: rule.id,
    impact: rule.impact ?? null,
    tags: rule.tags,
    description: rule.description,
    help: rule.help,
    helpUrl: rule.helpUrl,
    nodes: rule.nodes
      .filter((node) => hasMinimumTarget(node.target))
      .slice(0, CONTRACT_LIMITS.nodes)
      .map(slimNode),
    nodes_total: rule.nodes.length,
  };
}

function slimNode(node: RawNode): AxeNode {
  return {
    target: node.target,
    html: node.html,
    failureSummary: node.failureSummary ?? null,
    impact: node.impact ?? null,
  };
}
