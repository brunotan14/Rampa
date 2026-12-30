import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { Ajv } from "ajv";
import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AXE_TAGS, axeBuilder } from "../src/axe.js";
import { launchBrowser } from "../src/browser.js";

// SC-001 / FR-001 / FR-006 (specs/003-mensagens-axe-ptbr): toda regra que o axe executa na
// varredura (o `axeBuilder` do scanner, com `AXE_TAGS`) tem título e orientação em PT-BR em
// `shared/axe/messages.pt-BR.json`, o mesmo arquivo que o backend compila (`Rampa.AxeMessages`).
// Roda de novo a cada atualização do axe (Dependabot): regra nova entra no catálogo no mesmo PR.
//
// A lista das regras executadas vem do próprio axe, rodado no Chromium com a configuração da
// varredura: `violations`, `passes`, `incomplete` e `inapplicable` juntas são todas as regras que
// ele rodou. As `experimental` e `deprecated` ficam de fora sozinhas (o axe não as roda com
// seleção por tag), sem lista mantida aqui.

interface AxeRuleMetadata {
  ruleId: string;
  tags: string[];
}

interface AxeCore {
  version: string;
  getRules(tags?: string[]): AxeRuleMetadata[];
}

interface AxeMessage {
  rule_id: string;
  title: string;
  how_to_fix: string;
}

interface AxeMessagesContent {
  source: { package: string; version: string; locale: string; license: string };
  editorial_version: string;
  messages: AxeMessage[];
}

// Regras que saíram do axe-core resolvido e continuam no catálogo para traduzir relatórios
// antigos, cada uma com o motivo (`shared/axe/NOTICE.md`, "Regras de cobertura"). Vazia.
const RETIRED_RULES: readonly string[] = [];

const require = createRequire(import.meta.url);
const fromPlaywright = createRequire(require.resolve("@axe-core/playwright"));
const axe = fromPlaywright("axe-core") as AxeCore;
const axeLocale = fromPlaywright.resolve("axe-core/locales/pt_BR.json");

const read = (path: string): unknown => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const schema = read("../../shared/axe/content.schema.json") as Record<string, unknown>;
const content = read("../../shared/axe/messages.pt-BR.json") as AxeMessagesContent;
const catalogIds = content.messages.map((message) => message.rule_id);

const ajv = new Ajv({ strict: true, allErrors: true });
const validate = ajv.compile(schema);

let browser: Browser;
let executed: string[] = [];

beforeAll(async () => {
  browser = await launchBrowser();
  // O axe abre uma página nova no mesmo contexto para juntar os resultados: precisa de um
  // contexto explícito, como na varredura.
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    // Sem rede: o axe é injetado pelo Playwright e roda sobre um documento local.
    await page.setContent('<!doctype html><html lang="pt-BR"><head><title>Regras</title></head><body><main><h1>Regras</h1></main></body></html>');
    const results = await axeBuilder(page).analyze();
    const ran = [...results.violations, ...results.passes, ...results.incomplete, ...results.inapplicable];
    executed = [...new Set(ran.map((rule) => rule.id))].sort();
  } finally {
    await context.close();
  }
});

afterAll(async () => {
  await browser?.close();
});

describe("SC-001: mensagens do axe em PT-BR para as regras que a varredura roda", () => {
  it("FR-006: o arquivo segue shared/axe/content.schema.json e parte do locale pt_BR do axe-core", () => {
    const valid = validate(content);
    expect(valid, ajv.errorsText(validate.errors, { separator: "; " })).toBe(true);

    expect(content.source).toMatchObject({ package: "axe-core", locale: "pt_BR", license: "MPL-2.0" });
    expect(readFileSync(axeLocale, "utf8")).toContain('"rules"');

    // A base editorial não pode ser de uma versão mais nova que a resolvida.
    const toNumbers = (version: string) => version.split(".").map(Number);
    const [base, resolved] = [toNumbers(content.source.version), toNumbers(axe.version)];
    const newer = base.findIndex((part, index) => part !== resolved[index]);
    expect(newer === -1 || (base[newer] ?? 0) < (resolved[newer] ?? 0), `source.version ${content.source.version} > axe-core ${axe.version}`).toBe(true);
  });

  it("FR-001: rule_id em ordem, sem repetição, com título e orientação sem espaço nas pontas", () => {
    expect(catalogIds).toEqual([...catalogIds].sort());
    expect(new Set(catalogIds).size).toBe(catalogIds.length);

    for (const message of content.messages) {
      for (const field of ["title", "how_to_fix"] as const) {
        expect(message[field].trim(), `${message.rule_id}.${field}`).toBe(message[field]);
        expect(message[field].length, `${message.rule_id}.${field}`).toBeGreaterThan(0);
      }
    }
  });

  it("SC-001: a varredura roda as regras esperadas (inclusive target-size) e nenhuma experimental ou deprecated", () => {
    // Sem isso, uma mudança no builder ou nas tags deixaria o teste vazio e verde.
    expect(executed.length, "o axe rodou poucas regras").toBeGreaterThanOrEqual(60);
    for (const id of ["image-alt", "color-contrast", "target-size", "label"]) expect(executed).toContain(id);

    const byId = new Map(axe.getRules().map((rule) => [rule.ruleId, rule.tags]));
    const flagged = executed.filter((id) => (byId.get(id) ?? []).some((tag) => tag === "experimental" || tag === "deprecated"));
    expect(flagged).toEqual([]);

    // O builder da varredura seleciona por `AXE_TAGS`: nada fora das regras dessas tags.
    const tagged = new Set(axe.getRules(AXE_TAGS).map((rule) => rule.ruleId));
    expect(executed.filter((id) => !tagged.has(id))).toEqual([]);
  });

  it("SC-001: toda regra executada pelo axe-core resolvido tem entrada completa no catálogo", () => {
    const known = new Set(catalogIds);
    const missing = executed.filter((id) => !known.has(id));

    expect(
      missing,
      `regras do axe ${axe.version} (AXE_TAGS) sem mensagem em shared/axe/messages.pt-BR.json: ` +
        "escreva a entrada a partir do locale pt_BR e revise-a (shared/axe/NOTICE.md)",
    ).toEqual([]);
  });

  it("SC-001: entrada extra só para regra que o axe-core ainda conhece ou que está em RETIRED_RULES", () => {
    const all = new Set(axe.getRules().map((rule) => rule.ruleId));
    const ran = new Set(executed);
    const unknown = catalogIds.filter((id) => !ran.has(id) && !all.has(id) && !RETIRED_RULES.includes(id));

    expect(unknown, "rule_id que o axe-core não conhece (erro de digitação ou regra removida)").toEqual([]);
    for (const id of RETIRED_RULES) expect(catalogIds).toContain(id);
  });
});
