import { expect, test, type Locator } from "@playwright/test";
import { createAudit, fixtureUrl, getAxeMessages, getFinding, newClientIp, waitForAuditEnd } from "./support/api.js";
import { openBrowserPage } from "./support/browser.js";
import { attachObserved, requireObserved, requirement } from "./support/evidence.js";

const CA1_1 =
  "RF-RA007 (mensagens do axe) CA1.1: Dado um achado do axe de uma regra com tradução revisada, quando abro o detalhe, então vejo o título em PT-BR e uma orientação em PT-BR em “Como corrigir”, com o link de documentação quando disponível.";
const CA1_2 =
  "RF-RA007 (mensagens do axe) CA1.2: Dado um achado que contém detalhes sobre a ocorrência específica, quando consulto a orientação, então ainda posso consultar a mensagem original, com o idioma inglês identificado para tecnologias assistivas.";
const CA2_1 =
  "RF-RA007 (mensagens do axe) CA2.1: Dado um problema traduzido presente no resumo e na lista da página, quando navego entre eles e o detalhe, então encontro o mesmo título, inclusive nos links que identificam o achado.";
const SC_002 =
  "RF-RA007 (mensagens do axe) SC-002: O caso representativo de imagem sem texto alternativo apresenta orientação equivalente em relatórios anteriores e novos e permite acessar o diagnóstico original.";

function effectiveLanguage(locator: Locator) {
  return locator.evaluate((element) => element.closest("[lang]")?.getAttribute("lang") ?? null);
}

test.afterEach(async ({}, testInfo) => requireObserved(testInfo));

test(
  "RF-RA007 CA1.1, CA1.2, CA2.1 e SC-002: uma nova auditoria traduz image-alt no relatório e preserva o diagnóstico",
  { annotation: [requirement(CA1_1), requirement(CA1_2), requirement(CA2_1), requirement(SC_002)] },
  async ({ browser, request }, testInfo) => {
    const clientIp = newClientIp();
    const { id } = await createAudit(request, fixtureUrl("img-sem-alt.html"), { clientIp });
    const audit = await waitForAuditEnd(request, id);
    expect(audit.status, JSON.stringify(audit)).toBe("completed");

    const issue = audit.top_issues.find((item) => item.rule_id === "image-alt");
    if (!issue) throw new Error("A fixture de imagem sem alt não apareceu entre os problemas mais frequentes.");
    const [finding, catalog] = await Promise.all([
      getFinding(request, id, issue.sample_finding_id),
      getAxeMessages(request),
    ]);
    const translation = catalog.messages.find((entry) => entry.rule_id === finding.rule_id);
    await attachObserved(testInfo, { auditId: id, issue, finding, translation, contentVersion: catalog.content_version }, "observado-api");

    expect(issue.source).toBe("axe");
    expect(issue.source).toBe(finding.source);
    expect(finding.rule_id).toBe(issue.rule_id);
    expect(finding.needs_review).toBe(false);
    if (!translation || !finding.message || !finding.help_url || !finding.selector || !finding.page.title) {
      throw new Error("A fixture precisa de tradução, diagnóstico original, documentação, seletor e título da página.");
    }
    expect(translation.title.trim()).not.toBe("");
    expect(translation.how_to_fix.trim()).not.toBe("");
    expect(translation.title).not.toBe(finding.help);

    const { context, page } = await openBrowserPage(browser, clientIp);
    const reportPath = `/auditorias/${id}`;
    const findingPath = `${reportPath}/problemas/${finding.id}`;
    try {
      await page.goto(reportPath);
      const top = page.getByRole("region", { name: "Os problemas mais frequentes" });
      const topHeading = top.getByRole("heading", { level: 3, name: translation.title });
      const topLink = top.getByRole("link", { name: translation.title });
      await expect(topHeading).toBeVisible();
      await expect(topLink).toBeVisible();
      await expect(topLink).toHaveAttribute("href", findingPath);
      const topShown = { heading: await topHeading.innerText(), link: await topLink.ariaSnapshot() };

      await topLink.press("Enter");
      const heading = page.getByRole("heading", { level: 1 });
      await expect(heading).toHaveText(translation.title);
      await expect(heading).toBeFocused();

      await page.goBack();
      await page.getByRole("link", { name: "Ver páginas e problemas" }).click();
      await page
        .getByRole("list", { name: "Páginas da auditoria" })
        .getByRole("link", { name: finding.page.title, exact: true })
        .click();
      const group = page.getByRole("article", { name: translation.title, exact: true });
      await expect(group.getByRole("heading", { name: translation.title, level: 3 })).toBeVisible();
      const occurrence = group
        .getByRole("link", { name: translation.title })
        .and(group.getByRole("link", { name: finding.selector }));
      await expect(occurrence).toBeVisible();
      await expect(occurrence).toHaveAttribute("href", findingPath);
      const occurrenceShown = await occurrence.ariaSnapshot();

      await occurrence.press("Enter");
      await expect(heading).toHaveText(translation.title);
      await expect(heading).toBeFocused();
      const how = page.getByRole("region", { name: "Como corrigir" });
      const instruction = how.getByText(translation.how_to_fix, { exact: true });
      const diagnosis = how.getByText(finding.message, { exact: true });
      const docs = how.getByRole("link", { name: /image-alt.*documentação.*axe-core.*em inglês.*abre em nova aba/i });
      await expect(instruction).toBeVisible();
      await expect(diagnosis).toBeVisible();
      await expect(docs).toBeVisible();
      const shown = {
        top: topShown,
        occurrence: occurrenceShown,
        title: await heading.innerText(),
        titleLanguage: await effectiveLanguage(heading),
        instruction: await instruction.innerText(),
        instructionLanguage: await effectiveLanguage(instruction),
        diagnosis: await diagnosis.innerText(),
        diagnosisLanguage: await effectiveLanguage(diagnosis),
        docs: await docs.ariaSnapshot(),
        helpUrl: await docs.getAttribute("href"),
      };
      await attachObserved(testInfo, shown);

      expect(shown.titleLanguage).toBe("pt-BR");
      expect(shown.instructionLanguage).toBe("pt-BR");
      expect(shown.diagnosisLanguage).toBe("en");
      expect(shown.helpUrl).toBe(finding.help_url);
    } finally {
      await context.close();
    }
  },
);
