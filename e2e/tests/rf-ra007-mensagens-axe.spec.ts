import { expect, test, type Locator, type Page } from "@playwright/test";
import { attachObserved, requireObserved, requirement } from "../integrado/support/evidence.js";
import { A11Y_MEDIA, axeViolations, emulateOnly, expectNoHorizontalScroll, reflowOverflow, revealAll } from "./a11y.js";
import { COLOR_CONTRAST, HTML_HAS_LANG, IMAGE_ALT, MESSAGES, MESSAGES_WITHOUT_IMAGE_ALT, mockAxeReport } from "./fixtures/mensagens-axe.js";
import { AXE_MESSAGES_PATH } from "./simulado.js";

const detailHeading = (page: Page) => page.getByRole("heading", { level: 1 });
const correction = (page: Page) => page.getByRole("region", { name: "Como corrigir" });
const findingLink = (page: Page, path: string) => page.getByRole("link").and(page.locator(`a[href="${path}"]`));
const documentedLink = (page: Page) => correction(page).getByRole("link", { name: /documentação do axe-core.*em inglês.*nova aba/i });
const englishTitle = "Images must have alternative text";
const locale = (locator: Locator) => locator.evaluate((node) => node.closest("[lang]")?.getAttribute("lang"));

async function visibleDiagnosis(page: Page, message: string) {
  const diagnosis = correction(page).getByText(message, { exact: true });
  const disclosure = correction(page).locator("summary");
  if ((await disclosure.count()) > 0 && !(await diagnosis.isVisible())) {
    await disclosure.press("Enter");
  }
  await expect(diagnosis).toBeVisible();
  expect(await locale(diagnosis)).toBe("en");
  return diagnosis;
}

async function focusRing(link: Locator) {
  return link.evaluate((node) => {
    const style = getComputedStyle(node);
    return { keyboard: node.matches(":focus-visible"), style: style.outlineStyle, width: parseFloat(style.outlineWidth) };
  });
}

async function openDetail(page: Page, path: string, title: string) {
  await page.goto(path);
  await expect(detailHeading(page)).toHaveText(title);
  await expect(correction(page)).toBeVisible();
}

test.use({ reducedMotion: "reduce" });
test.afterEach(({}, testInfo) => requireObserved(testInfo));

test("T008 CA1.1 e CA1.2: título e orientação em PT-BR, diagnóstico em inglês e documentação", {
  annotation: [
    requirement("CA1.1: Dado um achado do axe de uma regra com tradução revisada, quando abro o detalhe, então vejo o título em PT-BR e uma orientação em PT-BR em “Como corrigir”, com o link de documentação quando disponível."),
    requirement("CA1.2: Dado um achado que contém detalhes sobre a ocorrência específica, quando consulto a orientação, então ainda posso consultar a mensagem original, com o idioma inglês identificado para tecnologias assistivas."),
  ],
}, async ({ page }, testInfo) => {
  const report = await mockAxeReport(page);
  await openDetail(page, report.findingPath, IMAGE_ALT.title);
  const diagnosis = await visibleDiagnosis(page, report.finding.message!);
  const documentation = documentedLink(page);
  await attachObserved(testInfo, {
    title: await detailHeading(page).innerText(),
    language: await locale(detailHeading(page)),
    correction: await correction(page).innerText(),
    diagnosis: await diagnosis.innerText(),
    diagnosisLanguage: await locale(diagnosis),
    documentation: await documentation.getAttribute("href"),
  });
  expect(await locale(detailHeading(page))).toBe("pt-BR");
  await expect(correction(page).getByText(IMAGE_ALT.how_to_fix, { exact: true })).toBeVisible();
  await expect(documentation).toHaveAttribute("href", report.finding.help_url!);
});

test("T008 CA1.3 e SC-002: relatório legado e novo usam a mesma orientação sem reauditar", {
  annotation: [
    requirement("CA1.3: Dado um relatório gravado antes dessa entrega e uma regra traduzida, quando reabro o relatório, então recebo o mesmo título e a mesma orientação revisada, sem precisar repetir a auditoria."),
    requirement("SC-002: O caso representativo de imagem sem texto alternativo apresenta orientação equivalente em relatórios anteriores e novos e permite acessar o diagnóstico original."),
  ],
}, async ({ page }, testInfo) => {
  const observed = [];
  for (const legacy of [true, false]) {
    const report = await mockAxeReport(page, { legacy });
    const [response] = await Promise.all([
      page.waitForResponse((item) => new URL(item.url()).pathname === report.findingApi && item.status() === 200),
      openDetail(page, report.findingPath, IMAGE_ALT.title),
    ]);
    const { id, audit_id, inserted_at } = await response.json();
    const guidance = correction(page).getByText(IMAGE_ALT.how_to_fix, { exact: true });
    const diagnosis = await visibleDiagnosis(page, report.finding.message!);
    await expect(guidance).toBeVisible();
    observed.push({
      legacy,
      id,
      audit_id,
      inserted_at,
      title: await detailHeading(page).innerText(),
      guidance: await guidance.innerText(),
      diagnosis: await diagnosis.innerText(),
      requests: [...report.requests],
    });
    expect({ id, audit_id, inserted_at }).toEqual({
      id: report.finding.id, audit_id: report.finding.audit_id, inserted_at: report.finding.inserted_at,
    });
    expect(report.requests.filter(({ method, path }) => method === "POST" && path === "/api/audits")).toEqual([]);
  }
  await attachObserved(testInfo, observed);
  const [legacy, current] = observed;
  expect(legacy?.title).toBe(current?.title);
  expect(legacy?.guidance).toBe(current?.guidance);
  expect(legacy?.diagnosis).not.toBe(current?.diagnosis);
});

test("T008 CA1.4: orientação condicional mantém o aviso de confirmação manual", {
  annotation: requirement("CA1.4: Dado um achado que o axe marcou para revisão, quando abro o detalhe, então a orientação mantém o caráter de verificação manual e o aviso de revisão permanece visível."),
}, async ({ page }, testInfo) => {
  const report = await mockAxeReport(page, {
    finding: {
      rule_id: COLOR_CONTRAST.rule_id,
      help: "Elements must meet minimum color contrast ratio thresholds",
      message: "Element has insufficient color contrast",
      needs_review: true,
      severity: "serious",
      wcag_criteria: ["1.4.3"],
      help_url: null,
    },
  });
  await openDetail(page, report.findingPath, COLOR_CONTRAST.title);
  const review = page.getByText("O axe não conseguiu decidir: confirme manualmente", { exact: true });
  await attachObserved(testInfo, { title: await detailHeading(page).innerText(), correction: await correction(page).innerText(), review: await review.textContent() });
  await expect(review).toBeVisible();
  await expect(correction(page)).toContainText(/verifi|inspecion|confir/i);
  await expect(correction(page)).toContainText(/\b(?:se|caso)\b/i);
  await expect(correction(page)).toContainText(COLOR_CONTRAST.how_to_fix);
});

test("T008 CA2.1: título e links consistentes no resumo, lista e detalhe", {
  annotation: requirement("CA2.1: Dado um problema traduzido presente no resumo e na lista da página, quando navego entre eles e o detalhe, então encontro o mesmo título, inclusive nos links que identificam o achado."),
}, async ({ page }, testInfo) => {
  const report = await mockAxeReport(page);
  await page.goto(report.report);
  const topLink = findingLink(page, report.findingPath);
  await expect(page.getByRole("heading", { name: new RegExp(IMAGE_ALT.title) })).toBeVisible();
  await expect(topLink).toHaveAccessibleName(new RegExp(IMAGE_ALT.title));
  const top = await topLink.ariaSnapshot();
  await topLink.press("Enter");
  await expect(detailHeading(page)).toHaveText(IMAGE_ALT.title);
  await expect(detailHeading(page)).toBeFocused();

  await page.getByRole("navigation", { name: "Você está em" })
    .getByRole("link", { name: report.finding.page.title!, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`${report.pagePath}$`));
  const listLink = findingLink(page, report.findingPath);
  await expect(page.getByRole("heading", { name: IMAGE_ALT.title, exact: true })).toBeVisible();
  await expect(listLink).toHaveAccessibleName(new RegExp(IMAGE_ALT.title));
  await expect(listLink).toContainText(report.finding.selector!);
  const list = await listLink.ariaSnapshot();
  await listLink.press("Enter");
  await expect(detailHeading(page)).toHaveText(IMAGE_ALT.title);
  await expect(detailHeading(page)).toBeFocused();
  await attachObserved(testInfo, { top, list, detail: await detailHeading(page).ariaSnapshot() });
});

test("T008 CA2.2: aba Aprovados conserva estado e contagens com o título traduzido", {
  annotation: requirement("CA2.2: Dada uma verificação aprovada com regra traduzida, quando abro a aba “Aprovados”, então vejo o título em português, com o estado e a contagem existentes."),
}, async ({ page }, testInfo) => {
  const report = await mockAxeReport(page);
  await page.goto(report.pagePath);
  const problems = page.getByRole("tab", { name: /Problemas/ });
  const approved = page.getByRole("tab", { name: "Aprovados 1" });
  await problems.press("ArrowRight");
  await expect(approved).toBeFocused();
  await expect(approved).toHaveAttribute("aria-selected", "true");
  const rules = page.getByRole("list", { name: "Regras aprovadas" });
  const rule = rules.getByRole("listitem").filter({ hasText: HTML_HAS_LANG.rule_id });
  await expect(rule).toBeVisible();
  await attachObserved(testInfo, { tab: await approved.ariaSnapshot(), rules: await rules.ariaSnapshot() });
  await expect(rules.getByRole("listitem")).toHaveCount(1);
  await expect(rule).toContainText(HTML_HAS_LANG.title);
  await expect(rule).toContainText("Aprovado");
  await expect(rule).toContainText("Em 1 elemento");
});

const fallbackCriterion = requirement("CA3.1: Dada uma regra sem tradução ou um catálogo indisponível ou ilegível, quando consulto o relatório, então vejo os textos originais disponíveis marcados como inglês, ou o identificador da regra na ausência de título, e continuo a navegar com o foco preservado durante a chegada ou a falha da tradução.");

for (const mode of ["sem regra", "HTTP 500", "JSON inválido"] as const) {
  test(`T008 CA3.1: fallback com catálogo ${mode}`, { annotation: fallbackCriterion }, async ({ page }, testInfo) => {
    const report = await mockAxeReport(page, {
      messages: (route) => {
        if (mode === "HTTP 500") return route.fulfill({ status: 500, json: { error: { code: "internal_error", message: "Fixture indisponível." } } });
        if (mode === "JSON inválido") return route.fulfill({ status: 200, contentType: "application/json", body: "{" });
        return route.fulfill({ json: MESSAGES_WITHOUT_IMAGE_ALT });
      },
    });
    const response = page.waitForResponse((item) => new URL(item.url()).pathname === AXE_MESSAGES_PATH);
    await page.goto(report.report);
    const status = (await response).status();
    const link = findingLink(page, report.findingPath);
    await expect(link).toHaveAccessibleName(new RegExp(englishTitle));
    await link.press("Enter");
    await expect(detailHeading(page)).toHaveText(englishTitle);
    const diagnosis = await visibleDiagnosis(page, report.finding.message!);
    await attachObserved(testInfo, { mode, status, heading: await detailHeading(page).ariaSnapshot(), titleLanguage: await locale(detailHeading(page)), diagnosis: await diagnosis.innerText() });
    expect(await locale(detailHeading(page))).toBe("en");
    await expect(correction(page).getByText(IMAGE_ALT.how_to_fix, { exact: true })).toHaveCount(0);
  });
}

test("T008 CA3.1: regra sem tradução nem título usa o identificador no idioma da interface", {
  annotation: fallbackCriterion,
}, async ({ page }, testInfo) => {
  const report = await mockAxeReport(page, { finding: { rule_id: "regra-local-sem-titulo", help: null } });
  await openDetail(page, report.findingPath, "Regra regra-local-sem-titulo");
  const diagnosis = await visibleDiagnosis(page, report.finding.message!);
  await attachObserved(testInfo, { heading: await detailHeading(page).ariaSnapshot(), language: await locale(detailHeading(page)), diagnosis: await diagnosis.innerText() });
  expect(await locale(detailHeading(page))).toBe("pt-BR");
});

for (const loaded of [true, false]) {
  test(`T008 CA3.1 e SC-003: o foco fica no mesmo link após ${loaded ? "chegada" : "falha"} do catálogo`, {
    annotation: fallbackCriterion,
  }, async ({ page }, testInfo) => {
    let releaseResponse!: () => void;
    const responseGate = new Promise<void>((resolve) => { releaseResponse = resolve; });
    const report = await mockAxeReport(page, {
      messages: async (route) => {
        await responseGate;
        await route.fulfill(loaded ? { json: MESSAGES } : { status: 500, body: "Fixture indisponível." });
      },
    });
    const link = findingLink(page, report.findingPath);
    try {
      await page.goto(report.report);
      await expect(link).toHaveAccessibleName(new RegExp(englishTitle));
      await link.focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      await expect(link).toBeFocused();
      const original = await link.elementHandle();
      const response = page.waitForResponse((item) => new URL(item.url()).pathname === AXE_MESSAGES_PATH);
      releaseResponse();
      const status = (await response).status();
      const title = loaded ? IMAGE_ALT.title : englishTitle;
      await expect(link).toHaveAccessibleName(new RegExp(title));
      const sameNodeFocused = await original.evaluate((node) => node === document.activeElement);
      const focused = await focusRing(link);
      expect(sameNodeFocused).toBe(true);
      expect(focused).toMatchObject({ keyboard: true });
      expect(focused.style).not.toBe("none");
      expect(focused.width).toBeGreaterThanOrEqual(2);
      await page.keyboard.press("Enter");
      await expect(detailHeading(page)).toHaveText(title);
      await expect(detailHeading(page)).toBeFocused();
      await attachObserved(testInfo, { status, sameNodeFocused, focused, destination: page.url(), heading: await detailHeading(page).ariaSnapshot() });
    } finally {
      releaseResponse();
    }
  });
}

test("T015 CA1.1, CA1.3, CA3.1 e SC-003: orientação chega ao detalhe legado depois do fallback sem perder o foco", {
  annotation: [
    requirement("CA1.1 e CA1.3: exibir a orientação revisada em PT-BR no detalhe de uma regra traduzida, inclusive em relatório anterior, sem repetir a auditoria."),
    fallbackCriterion,
    requirement("SC-003: preservar a navegação por teclado no detalhe durante o fallback e a chegada da tradução."),
  ],
}, async ({ page, context }, testInfo) => {
  let releaseResponse!: () => void;
  const responseGate = new Promise<void>((resolve) => { releaseResponse = resolve; });
  const report = await mockAxeReport(page, {
    legacy: true,
    messages: async (route) => {
      await responseGate;
      await route.fulfill({ json: MESSAGES });
    },
  });
  const { help_url: documentation, help: originalTitle, message } = report.finding;
  if (!documentation || !originalTitle || !message) throw new Error("O replay precisa de título, diagnóstico e documentação.");
  // A primeira navegação do popup é interceptada pelo contexto, sem acessar a rede externa.
  await context.route(documentation, (route) => route.fulfill({ contentType: "text/plain; charset=utf-8", body: "Documentação simulada." }));

  const link = documentedLink(page);
  const guidance = correction(page).getByText(IMAGE_ALT.how_to_fix, { exact: true });
  try {
    await openDetail(page, report.findingPath, originalTitle);
    const openedUrl = page.url();
    expect(await locale(detailHeading(page))).toBe("en");
    await expect(guidance).toHaveCount(0);
    await visibleDiagnosis(page, message);
    await expect(link).toHaveAttribute("href", documentation);
    await link.focus();
    await page.keyboard.press("Shift+Tab");
    await expect(link).not.toBeFocused();
    await page.keyboard.press("Tab");
    await expect(link).toBeFocused();
    expect((await focusRing(link)).keyboard).toBe(true);
    const originalLink = await link.elementHandle();
    const originalHeading = await detailHeading(page).elementHandle();
    await attachObserved(testInfo, {
      url: openedUrl, title: await detailHeading(page).innerText(), diagnosisLanguage: "en", guidanceVisible: false,
    }, "observado-fallback");

    const catalogResponse = page.waitForResponse((response) => new URL(response.url()).pathname === AXE_MESSAGES_PATH);
    releaseResponse();
    expect((await catalogResponse).status()).toBe(200);
    await expect(detailHeading(page)).toHaveText(IMAGE_ALT.title);
    expect(await locale(detailHeading(page))).toBe("pt-BR");
    await attachObserved(testInfo, {
      url: page.url(),
      title: await detailHeading(page).innerText(),
      correction: await correction(page).innerText(),
      guideVisible: await guidance.isVisible(),
      sameLinkFocused: await originalLink.evaluate((node) => node === document.activeElement),
    }, "observado-apos-catalogo");

    await expect(guidance).toBeVisible();
    expect(await locale(guidance)).toBe("pt-BR");
    const diagnosis = await visibleDiagnosis(page, message);
    await expect(page).toHaveURL(openedUrl);
    expect(report.requests.filter(({ method, path }) => method === "POST" && path === "/api/audits")).toEqual([]);
    expect(await detailHeading(page).evaluate((node, previous) => node === previous, originalHeading)).toBe(true);
    expect(await originalLink.evaluate((node) => node === document.activeElement)).toBe(true);
    await expect(link).toBeFocused();
    const visibleFocus = await focusRing(link);
    expect(visibleFocus.keyboard).toBe(true);
    expect(visibleFocus.style).not.toBe("none");
    expect(visibleFocus.width).toBeGreaterThanOrEqual(2);
    await expect(link).toHaveAttribute("href", documentation);

    const [popup] = await Promise.all([page.waitForEvent("popup"), page.keyboard.press("Enter")]);
    await expect(popup).toHaveURL(documentation);
    await expect(popup.getByText("Documentação simulada.", { exact: true })).toBeVisible();
    const activatedUrl = popup.url();
    await popup.close();
    await attachObserved(testInfo, {
      url: openedUrl,
      activatedUrl,
      guide: await guidance.innerText(),
      diagnosis: await diagnosis.innerText(),
      diagnosisLanguage: await locale(diagnosis),
      visibleFocus,
      requests: report.requests,
    });
  } finally {
    releaseResponse();
  }
});

const originCriterion = requirement("CA3.2: Dado um achado de outra origem com orientação própria, quando abro o detalhe, então a orientação e o título próprios seguem a apresentação dessa origem, mesmo que o identificador também exista no catálogo do axe. O resumo respeita a origem do achado que ele referencia.");

test("T008 CA3.2: a amostra de outra origem mantém seus textos apesar do mesmo identificador", {
  annotation: originCriterion,
}, async ({ page }, testInfo) => {
  const own = { source: "heuristic" as const, help: "Texto alternativo genérico", how_to_fix: "Descreva a função da imagem neste contexto.", message: null, axe_version: null, help_url: null };
  const report = await mockAxeReport(page, { finding: own, translatedControl: true });
  await page.goto(report.report);
  await expect(page.getByRole("heading", { name: new RegExp(COLOR_CONTRAST.title) })).toBeVisible();
  const sample = findingLink(page, report.findingPath);
  await expect(sample).toHaveAccessibleName(new RegExp(own.help));
  const top = await sample.ariaSnapshot();
  await sample.press("Enter");
  await expect(detailHeading(page)).toHaveText(own.help);
  await expect(correction(page).getByText(own.how_to_fix, { exact: true })).toBeVisible();
  await attachObserved(testInfo, { top, title: await detailHeading(page).innerText(), language: await locale(detailHeading(page)), correction: await correction(page).innerText() });
  expect(await locale(detailHeading(page))).toBe("pt-BR");
  await expect(correction(page).getByText(IMAGE_ALT.how_to_fix, { exact: true })).toHaveCount(0);
});

test("T008 CA3.2: top 5 legado sem origem mantém o título original com link para a amostra", {
  annotation: originCriterion,
}, async ({ page }, testInfo) => {
  const report = await mockAxeReport(page, { sampleSource: null, translatedControl: true });
  await page.goto(report.report);
  await expect(page.getByRole("heading", { name: new RegExp(COLOR_CONTRAST.title) })).toBeVisible();
  const sample = findingLink(page, report.findingPath);
  await expect(sample).toHaveAccessibleName(new RegExp(englishTitle));
  const top = await sample.ariaSnapshot();
  await sample.press("Enter");
  await expect(detailHeading(page)).toHaveText(IMAGE_ALT.title);
  await attachObserved(testInfo, { top, destination: page.url(), detail: await detailHeading(page).ariaSnapshot() });
});

const accessibilityCriterion = requirement("SC-003: Os fluxos de detalhe e de indisponibilidade do catálogo preservam a navegação por teclado e passam nas verificações automatizadas de acessibilidade da interface.");

for (const catalog of ["disponível", "indisponível"] as const) {
  for (const media of A11Y_MEDIA) {
    test(`T008 SC-003: axe com catálogo ${catalog} (${JSON.stringify(media)})`, {
      annotation: accessibilityCriterion,
    }, async ({ page }, testInfo) => {
      test.setTimeout(60_000);
      await emulateOnly(page, media);
      const available = catalog === "disponível";
      const report = await mockAxeReport(page, available ? {} : { messages: (route) => route.fulfill({ status: 500, body: "Fixture indisponível." }) });
      const title = available ? IMAGE_ALT.title : englishTitle;
      const screens = [
        { name: "resumo", path: report.report, ready: () => findingLink(page, report.findingPath), linkTitle: true },
        { name: "problemas", path: report.pagePath, ready: () => findingLink(page, report.findingPath), linkTitle: true },
        { name: "aprovados", path: `${report.pagePath}?aba=aprovados`, ready: () => page.getByText(available ? HTML_HAS_LANG.title : "<html> element must have a lang attribute", { exact: true }), linkTitle: false },
        { name: "detalhe", path: report.findingPath, ready: () => page.getByRole("heading", { level: 1, name: title, exact: true }), linkTitle: false },
      ];
      const observations = [];
      for (const screen of screens) {
        const response = page.waitForResponse((item) => new URL(item.url()).pathname === AXE_MESSAGES_PATH);
        await page.goto(screen.path);
        await response;
        const ready = screen.ready();
        await expect(ready).toBeVisible();
        if (screen.linkTitle && (available || screen.name === "resumo")) await expect(ready).toHaveAccessibleName(new RegExp(title));
        await revealAll(page);
        observations.push({ screen: screen.name, violations: await axeViolations(page) });
      }
      await attachObserved(testInfo, { catalog, media, observations });
      for (const { screen, violations } of observations) expect(violations, screen).toEqual([]);
    });
  }

  test(`T008 SC-003: reflow, zoom e espaçamento no detalhe com catálogo ${catalog}`, {
    annotation: accessibilityCriterion,
  }, async ({ page }, testInfo) => {
    const available = catalog === "disponível";
    const report = await mockAxeReport(page, available ? {} : { messages: (route) => route.fulfill({ status: 500, body: "Fixture indisponível." }) });
    const observed = await reflowOverflow(page, async () => {
      const response = page.waitForResponse((item) => new URL(item.url()).pathname === AXE_MESSAGES_PATH);
      await openDetail(page, report.findingPath, available ? IMAGE_ALT.title : englishTitle);
      await response;
    });
    await attachObserved(testInfo, { catalog, reflow: observed });
    expectNoHorizontalScroll(observed);
  });
}
