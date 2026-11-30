import { AXE_COLOR_CONTRAST, AXE_IMAGE_ALT, axeMessages } from "../test/fixtures";
import { axeCatalogFrom, fixGuidance, ruleTitle } from "./axeMessages";

const catalog = axeCatalogFrom(axeMessages());
const help = "Images must have alternative text";

describe("ruleTitle: título de uma regra com as mensagens do axe (RF-RA007, feature 003)", () => {
  it("o mesmo objeto de catálogo para a mesma resposta (as telas compartilham o resultado)", () => {
    const response = axeMessages();
    expect(axeCatalogFrom(response)).toBe(axeCatalogFrom(response));
  });

  it("CA1.1, CA2.2: regra do axe conhecida (achado ou aprovada): o título em português, sem lang", () => {
    expect(ruleTitle({ rule_id: "image-alt", help }, "axe", catalog)).toEqual({ text: AXE_IMAGE_ALT.title, lang: undefined });
    expect(ruleTitle({ rule_id: "image-alt", help }, "passed", catalog)).toEqual({ text: AXE_IMAGE_ALT.title, lang: undefined });
    // Sem `help` (dado legado), a tradução ainda aparece.
    expect(ruleTitle({ rule_id: "image-alt", help: null }, "axe", catalog).text).toBe(AXE_IMAGE_ALT.title);
  });

  it.each([null, undefined])("CA3.1: sem catálogo (%s), o help original em inglês marcado", (missing) => {
    expect(ruleTitle({ rule_id: "image-alt", help }, "axe", missing)).toEqual({ text: help, lang: "en" });
    expect(ruleTitle({ rule_id: "image-alt", help }, "passed", missing)).toEqual({ text: help, lang: "en" });
  });

  it("CA3.1: regra fora do catálogo: help em inglês; sem help (ou só espaços), 'Regra <id>' em português", () => {
    expect(ruleTitle({ rule_id: "document-title", help: "Documents must have <title>" }, "axe", catalog)).toEqual({
      text: "Documents must have <title>",
      lang: "en",
    });
    expect(ruleTitle({ rule_id: "regra-x", help: null }, "axe", catalog)).toEqual({ text: "Regra regra-x", lang: undefined });
    expect(ruleTitle({ rule_id: "regra-x", help: "  " }, "axe", catalog)).toEqual({ text: "Regra regra-x", lang: undefined });
  });

  it("CA3.2: IA e heurística nunca recebem a tradução do axe e o título próprio não é marcado como inglês", () => {
    for (const origin of ["ai", "heuristic"] as const) {
      expect(ruleTitle({ rule_id: "image-alt", help: "Texto alternativo genérico" }, origin, catalog)).toEqual({
        text: "Texto alternativo genérico",
        lang: undefined,
      });
      expect(ruleTitle({ rule_id: "image-alt", help: null }, origin, catalog)).toEqual({ text: "Regra image-alt", lang: undefined });
    }
  });

  it("CA3.2: top 5 sem source (backend anterior): não traduz, help em inglês", () => {
    expect(ruleTitle({ rule_id: "image-alt", help }, undefined, catalog)).toEqual({ text: help, lang: "en" });
  });
});

describe("fixGuidance: orientação de 'Como corrigir'", () => {
  const axe = { rule_id: "image-alt", source: "axe" as const, how_to_fix: null, needs_review: false };

  it("CA1.1: regra do axe conhecida, sem orientação própria: a do catálogo", () => {
    expect(fixGuidance(axe, catalog)).toEqual({ text: AXE_IMAGE_ALT.how_to_fix, review: false });
  });

  it("CA1.4: needs_review do axe: a orientação vem enquadrada como verificação", () => {
    expect(fixGuidance({ ...axe, rule_id: "color-contrast", needs_review: true }, catalog)).toEqual({
      text: AXE_COLOR_CONTRAST.how_to_fix,
      review: true,
    });
  });

  it("a orientação própria do achado tem precedência; vazia, não conta", () => {
    expect(fixGuidance({ ...axe, how_to_fix: "Própria." }, catalog)).toEqual({ text: "Própria.", review: false });
    expect(fixGuidance({ ...axe, how_to_fix: " " }, catalog)?.text).toBe(AXE_IMAGE_ALT.how_to_fix);
  });

  it("CA3.1: sem catálogo ou regra ausente: nenhuma orientação inventada", () => {
    expect(fixGuidance(axe, null)).toBeNull();
    expect(fixGuidance({ ...axe, rule_id: "document-title" }, catalog)).toBeNull();
  });

  it("CA3.2: outra origem com o mesmo rule_id: só a orientação própria, nunca a do axe, sem enquadramento de revisão", () => {
    expect(fixGuidance({ ...axe, source: "heuristic", needs_review: true }, catalog)).toBeNull();
    expect(fixGuidance({ ...axe, source: "ai", needs_review: true, how_to_fix: "Da IA." }, catalog)).toEqual({ text: "Da IA.", review: false });
  });
});
