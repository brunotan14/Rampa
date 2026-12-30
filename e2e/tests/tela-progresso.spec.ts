import { expect, test, type Page } from "@playwright/test";
import { A11Y_MEDIA, axeViolations, emulateOnly, expectNoHorizontalScroll, reflowOverflow } from "./a11y.js";
import {
  AUDIT_ID,
  PAGE_ID,
  PhoenixMock,
  ZERO,
  liveRegionTexts,
  mockAuditApi,
  mockReportCatalogs,
  progress,
  recordLiveRegion,
} from "./simulado.js";

// Tela de progresso (TelaVarredura, RF-RA004) com a API e o canal `audit:<id>` simulados.
// Critérios: o contador sobe sem recarregar; a conclusão é anunciada uma única vez; depois de
// uma queda, a tela mostra o estado real. Mais axe nos três temas, reflow e espaçamento.

const PATH = `/auditorias/${AUDIT_ID}`;
const SCORE_LABEL = "Indicador de problemas encontrados automaticamente";

async function openRunning(page: Page, found = 5) {
  const state = { revision: 1, progress: progress({ pages_found: found }) };
  const phoenix = new PhoenixMock(state);
  await phoenix.install(page);
  await mockAuditApi(page, state);
  await page.goto(PATH);
  await expect(page.getByRole("heading", { level: 1, name: "Auditando exemplo.com.br" })).toBeVisible();
  await expect(page.getByText("Ao vivo")).toBeVisible();
  return phoenix;
}

function stat(page: Page, term: string) {
  return page.getByRole("definition").filter({ has: page.locator("xpath=preceding-sibling::dt[1]") }).and(
    page.locator(`xpath=//dt[normalize-space(.)="${term}"]/following-sibling::dd[1]`),
  );
}

test.describe("Tela de progresso (RF-RA004)", () => {
  test("RF-RA004 CA1: cada página terminada aumenta o contador de analisadas sem recarregar", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const phoenix = await openRunning(page);
    await recordLiveRegion(page);
    let navigations = 0;
    page.on("framenavigated", () => navigations++);

    for (let n = 1; n <= 5; n++) {
      phoenix.push("page_scanned", 1 + n, progress({ pages_found: 5, pages_scanned: n }), {
        page_id: PAGE_ID,
        counts_by_severity: ZERO,
        needs_review_count: 0,
      });
      await expect(stat(page, "Analisadas")).toHaveText(String(n));
    }
    expect(navigations).toBe(0);
    // Uma frase por página seria 5; os marcos de 25% respeitam o intervalo de 10 s.
    expect((await liveRegionTexts(page)).length).toBeLessThanOrEqual(1);
  });

  test("RF-RA004 CA2 / Pontuação CA2.2: conclusão é anunciada uma vez e o indicador permanece ao reabrir", async ({ page }, testInfo) => {
    const phoenix = await openRunning(page, 1);
    await recordLiveRegion(page);
    await expect(page.getByRole("figure", { includeHidden: true })).toHaveCount(0);
    await expect(page.getByText(SCORE_LABEL, { exact: true })).toHaveCount(0);
    const done = progress({ status: "completed", pages_found: 1, pages_scanned: 1, totals_by_severity: { ...ZERO, critical: 1, serious: 2 } });
    const completion = { revision: 2, score: 80 };
    const waitForFinalSummary = () =>
      page.waitForResponse(async (response) => {
        if (!response.ok() || new URL(response.url()).pathname !== `/api/audits/${AUDIT_ID}`) return false;
        return (await response.json()).status === "completed";
      });

    const finalSummary = waitForFinalSummary();
    phoenix.state.score = completion.score;
    phoenix.push("audit_completed", completion.revision, done, { score: completion.score });
    await expect(page.getByRole("status")).toHaveText("Auditoria concluída: 3 problemas em 1 página.");
    // O fim chega de novo (evento repetido e o snapshot de uma reconexão): nada é repetido.
    phoenix.push("audit_completed", completion.revision, done, { score: completion.score });
    await phoenix.drop();
    await expect.poll(() => phoenix.joins).toBeGreaterThanOrEqual(2);
    await page.waitForTimeout(1200);

    const announcements = await liveRegionTexts(page);
    expect(announcements).toEqual(["Auditoria concluída: 3 problemas em 1 página."]);
    await expect(page.getByRole("heading", { level: 1, name: "Auditoria de exemplo.com.br concluída" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Ver relatório" })).toBeVisible();
    expect(await axeViolations(page)).toEqual([]);

    // "Ver relatório": o relatório resumido com o foco no h1.
    await page.getByRole("button", { name: "Ver relatório" }).press("Enter");
    const heading = page.getByRole("heading", { level: 1, name: "Relatório de exemplo.com.br" });
    await expect(heading).toBeFocused();
    const indicator = page.getByRole("figure").filter({ hasText: SCORE_LABEL });
    await expect(indicator.getByText("80 de 100", { exact: true })).toBeVisible();
    const firstView = await indicator.ariaSnapshot();
    const { revision, score } = await (await finalSummary).json();
    expect({ revision, score }).toEqual(completion);
    expect(await axeViolations(page)).toEqual([]);

    const reopenedSummary = waitForFinalSummary();
    await page.reload();
    await expect(heading).toBeVisible();
    await expect(indicator.getByText("80 de 100", { exact: true })).toBeVisible();
    const statuses = page.getByRole("status");
    await expect(statuses).toHaveCount(2);
    await expect(statuses).toHaveText(["", ""]);
    const { revision: reopenedRevision, score: reopenedScore } = await (await reopenedSummary).json();
    expect({ revision: reopenedRevision, score: reopenedScore }).toEqual(completion);
    await testInfo.attach("indicador-na-conclusao-e-na-reabertura", {
      body: JSON.stringify({
        event: completion,
        rest: { revision, score },
        restAfterReload: { revision: reopenedRevision, score: reopenedScore },
        announcements,
        firstView,
        reopened: await indicator.ariaSnapshot(),
      }),
      contentType: "application/json",
    });
  });

  test("RF-RA004 CA3: depois de perder a conexão, os contadores mostram o estado real quando ela volta", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const phoenix = await openRunning(page);
    phoenix.answerJoins = false;
    await phoenix.drop();
    await expect(page.getByText("Sem conexão. Tentando reconectar; os números podem estar atrasados.")).toBeVisible();
    expect(await axeViolations(page)).toEqual([]);

    // Durante a queda, a auditoria andou sem que a tela soubesse.
    phoenix.silently(9, progress({ pages_found: 5, pages_scanned: 4, pages_failed: 1, totals_by_severity: { ...ZERO, moderate: 6 } }));
    phoenix.answerJoins = true;
    await phoenix.drop(); // a próxima conexão responde o join com o estado atual

    await expect(page.getByText("Ao vivo")).toBeVisible();
    await expect(stat(page, "Analisadas")).toHaveText("4");
    await expect(stat(page, "Com falha")).toHaveText("1");
    await expect(stat(page, "Moderados")).toHaveText("6");
  });

  test("Pontuação CA2.3a: falha total mantém motivo, anúncio e ação de repetir sem indicador", async ({ page }, testInfo) => {
    const phoenix = await openRunning(page, 1);
    await recordLiveRegion(page);
    const reason = "A página demorou demais para carregar ou para ser analisada.";
    phoenix.push("audit_failed", 2, progress({ status: "failed", pages_found: 1, pages_failed: 1, error: { code: "timeout", message: reason } }));
    await expect(page.getByRole("heading", { level: 1, name: "A auditoria de exemplo.com.br parou" })).toBeVisible();
    await expect(page.getByText(reason, { exact: false }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Auditar de novo" })).toBeVisible();
    await expect(stat(page, "Analisadas")).toHaveText("0");
    await expect(stat(page, "Com falha")).toHaveText("1");
    await expect(page.getByRole("figure", { includeHidden: true })).toHaveCount(0);
    await expect(page.getByText(SCORE_LABEL, { exact: true })).toHaveCount(0);
    await expect(page.getByText(/^\d{1,3} de 100$/)).toHaveCount(0);
    expect(await liveRegionTexts(page)).toEqual([`A auditoria parou. ${reason}`]);
    expect(await axeViolations(page)).toEqual([]);
    await testInfo.attach("falha-total", { body: await page.getByRole("main").ariaSnapshot(), contentType: "text/plain" });
  });

  for (const media of A11Y_MEDIA) {
    test(`não tem violações do axe em andamento (${JSON.stringify(media)})`, async ({ page }) => {
      await emulateOnly(page, media);
      await openRunning(page);
      expect(await axeViolations(page)).toEqual([]);
    });
  }

  test("h1 igual ao título, marcos, e uma única região viva", async ({ page }) => {
    await openRunning(page);
    await expect(page).toHaveTitle("Auditando exemplo.com.br – Rampa");
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    await expect(page.getByRole("main")).toHaveAttribute("id", "conteudo");
    await expect(page.locator("[aria-live], [role=status], [role=alert], [role=log]")).toHaveCount(1);
    await expect(page.getByRole("progressbar", { name: "Analisando o site…" })).toHaveAttribute("aria-valuetext", /páginas verificadas/);
  });

  test("320px, zoom de 200% e espaçamento de texto não criam rolagem horizontal", async ({ page }) => {
    const reflow = await reflowOverflow(page, async () => {
      await openRunning(page);
    });
    expectNoHorizontalScroll(reflow);
    await expect(page.getByRole("progressbar")).toBeVisible();
  });

  test("auditoria já concluída ao abrir: relatório resumido, sem anúncio", async ({ page }) => {
    const state = { revision: 3, progress: progress({ status: "completed", pages_scanned: 1, totals_by_severity: { ...ZERO, minor: 2 } }) };
    await new PhoenixMock(state).install(page);
    await mockAuditApi(page, state);
    await page.goto(PATH);
    await expect(page.getByRole("heading", { level: 1, name: "Relatório de exemplo.com.br" })).toBeVisible();
    await expect(page.locator('xpath=//dt[normalize-space(.)="Problemas confirmados"]/following-sibling::dd[1]')).toHaveText("2");
    await expect(page.getByRole("button", { name: "Auditar de novo" })).toBeVisible();
    // As regiões da auditoria e da exportação ficam vazias ao abrir um relatório pronto.
    const statuses = page.getByRole("status");
    await expect(statuses).toHaveCount(2);
    await expect(statuses).toHaveText(["", ""]);
    expect(await axeViolations(page)).toEqual([]);
  });

  test("canal recusado (limite de canais): a tela segue pelo resumo, com o aviso de sem atualização ao vivo", async ({ page }) => {
    const state = { revision: 1, progress: progress({ pages_found: 5, pages_scanned: 2 }) };
    await mockAuditApi(page, state);
    await page.routeWebSocket(/\/socket\/websocket/, (ws) => {
      ws.onMessage((raw) => {
        const [joinRef, ref, topic, event] = JSON.parse(String(raw)) as [string, string, string, string];
        if (event === "phx_join") {
          ws.send(JSON.stringify([joinRef, ref, topic, "phx_reply", { status: "error", response: { error: { code: "channel_limit_reached", message: "Limite de canais." } } }]));
        } else if (event === "heartbeat") {
          ws.send(JSON.stringify([null, ref, "phoenix", "phx_reply", { status: "ok", response: {} }]));
        }
      });
    });
    await page.goto(PATH);
    await expect(page.getByRole("heading", { level: 1, name: "Auditando exemplo.com.br" })).toBeVisible();
    await expect(page.getByText("Os números são atualizados a cada 30 segundos.")).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(stat(page, "Analisadas")).toHaveText("2");
    expect(await axeViolations(page)).toEqual([]);
  });

  test("404: auditoria inexistente mostra o erro e o caminho de volta", async ({ page }) => {
    await mockReportCatalogs(page);
    await page.route(`**/api/audits/${AUDIT_ID}**`, (route) =>
      route.fulfill({ status: 404, json: { error: { code: "audit_not_found", message: "Auditoria não encontrada. Confira o endereço do relatório." } } }),
    );
    await page.routeWebSocket(/\/socket\/websocket/, (ws) => {
      ws.onMessage((raw) => {
        const [joinRef, ref, topic, event] = JSON.parse(String(raw)) as [string, string, string, string];
        if (event === "phx_join") {
          ws.send(JSON.stringify([joinRef, ref, topic, "phx_reply", { status: "error", response: { error: { code: "audit_not_found", message: "Auditoria não encontrada. Confira o endereço do relatório." } } }]));
        } else if (event === "heartbeat") {
          ws.send(JSON.stringify([null, ref, "phoenix", "phx_reply", { status: "ok", response: {} }]));
        }
      });
    });
    await page.goto(PATH);
    await expect(page.getByRole("heading", { level: 1, name: "Auditoria não encontrada" })).toBeVisible();
    await expect(page.getByRole("alert")).toContainText("Auditoria não encontrada. Confira o endereço do relatório.");
    expect(await axeViolations(page)).toEqual([]);
  });
});
