// "Exportar JSON" (RF-RA016, T007): download do Blob completo, anúncios, foco, falha e nova
// tentativa, pedido único, cancelamento ao desmontar e axe nos estados ocioso, ocupado e de erro.
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { apiError } from "../../test/api";
import { AUDIT_ID } from "../../test/fixtures";
import { axeViolations } from "../../test/render";
import { REVOKE_DELAY_MS } from "../download";
import { ExportJsonButton } from "./ExportJsonButton";

const EXPORT_PATH = `/api/audits/${AUDIT_ID}/export.json`;
const FILENAME = `rampa-auditoria-${AUDIT_ID}.json`;
// Zero, nulo e lista vazia, com espaços e acento: o arquivo tem de sair byte a byte igual.
const DOCUMENT = '{"schema_version": "1", "audit": {"score": 0, "error": null}, "pages": [], "nota": "Conteúdo"}';
const STARTED = "Preparando o arquivo JSON do relatório.";
const DONE = "Arquivo preparado. O download foi iniciado.";
const UNAVAILABLE = "Não conseguimos gerar o arquivo JSON agora. Seu relatório continua salvo. Tente de novo em alguns minutos.";

function exportResponse(body = DOCUMENT, length = new TextEncoder().encode(body).length) {
  return new Response(body, {
    headers: {
      "Content-Type": "application/json",
      "Content-Length": String(length),
      "Content-Disposition": `attachment; filename="${FILENAME}"`,
    },
  });
}

/** Resposta que só chega quando o teste mandar; guarda o `signal` do pedido. */
function deferred() {
  let resolve: (response: Response) => void = () => {};
  const promise = new Promise<Response>((r) => (resolve = r));
  return { promise, resolve };
}

const fetchMock = vi.fn<typeof fetch>();
const createObjectURL = vi.fn<(blob: Blob) => string>(() => "blob:http://localhost/rampa-1");
const revokeObjectURL = vi.fn<(url: string) => void>();
/** Links clicados pelo download (o clique de verdade navegaria no jsdom). */
let clicked: { href: string; download: string; connected: boolean }[] = [];
const original = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };

beforeEach(() => {
  fetchMock.mockReset();
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
  clicked = [];
  vi.stubGlobal("fetch", fetchMock);
  URL.createObjectURL = createObjectURL;
  URL.revokeObjectURL = revokeObjectURL;
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push({ href: this.getAttribute("href") ?? "", download: this.download, connected: this.isConnected });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  URL.createObjectURL = original.create;
  URL.revokeObjectURL = original.revoke;
});

const button = () => screen.getByRole("button", { name: /Exportar JSON|Preparando JSON…/ });
const status = () => screen.getByRole("status");

/** Textos que a região de status teve, em ordem, sem repetir o mesmo seguido. */
function recordStatus() {
  const seen: string[] = [];
  const observer = new MutationObserver(() => {
    const text = status().textContent ?? "";
    if (text !== "" && seen.at(-1) !== text) seen.push(text);
  });
  observer.observe(status(), { childList: true, subtree: true, characterData: true });
  return { seen, stop: () => observer.disconnect() };
}

describe("ExportJsonButton (RF-RA016)", () => {
  it("sucesso: pede uma vez, baixa o Blob intacto com o nome do contrato, revoga a URL e anuncia cada passo uma vez", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const response = deferred();
    fetchMock.mockReturnValue(response.promise);
    const { container } = render(<ExportJsonButton auditId={AUDIT_ID} />);
    // A região existe vazia desde o primeiro quadro.
    expect(status()).toBeEmptyDOMElement();
    expect(status()).toHaveAttribute("aria-live", "polite");
    expect(status()).toHaveAttribute("aria-atomic", "true");
    const announced = recordStatus();

    await userEvent.click(button());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(new URL(String(fetchMock.mock.calls[0]![0]), "http://localhost").pathname).toBe(EXPORT_PATH);
    expect(new URL(String(fetchMock.mock.calls[0]![0]), "http://localhost").search).toBe("");
    expect(button()).toHaveAccessibleName("Preparando JSON…");
    expect(button()).toHaveAttribute("aria-busy", "true");
    expect(button()).toHaveAttribute("aria-disabled", "true");
    expect(button()).toHaveFocus();
    expect(status()).toHaveTextContent(STARTED);
    expect(createObjectURL).not.toHaveBeenCalled();

    await act(async () => response.resolve(exportResponse()));
    await vi.waitFor(() => expect(status()).toHaveTextContent(DONE));
    announced.stop();
    expect(announced.seen).toEqual([STARTED, DONE]);

    // Blob repassado sem parse: o mesmo texto, com zero, nulo e lista vazia.
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(await createObjectURL.mock.calls[0]![0].text()).toBe(DOCUMENT);
    expect(clicked).toEqual([{ href: "blob:http://localhost/rampa-1", download: FILENAME, connected: true }]);
    // O link temporário sai do documento; a URL é revogada depois do clique.
    expect(container.ownerDocument.querySelector("a[download]")).toBeNull();
    expect(revokeObjectURL).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(REVOKE_DELAY_MS));
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:http://localhost/rampa-1");

    // Foco no botão o tempo todo; o resultado com ícone e texto, sem erro ligado ao botão.
    expect(button()).toHaveAccessibleName("Exportar JSON");
    expect(button()).not.toHaveAttribute("aria-disabled");
    expect(button()).toHaveFocus();
    expect(button()).not.toHaveAttribute("aria-describedby");
    expect(status().querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(await axeViolations(container)).toEqual([]);
  });

  it("503 e depois 200: mostra a mensagem da API, o botão continua disponível e a nova tentativa baixa", async () => {
    fetchMock.mockResolvedValueOnce(apiError(503, "export_unavailable", UNAVAILABLE)).mockResolvedValueOnce(exportResponse());
    const { container } = render(<ExportJsonButton auditId={AUDIT_ID} />);
    const announced = recordStatus();
    await userEvent.click(button());
    await vi.waitFor(() => expect(status()).toHaveTextContent(UNAVAILABLE));
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(clicked).toEqual([]);
    expect(button()).toHaveAccessibleName("Exportar JSON");
    expect(button()).not.toHaveAttribute("aria-disabled");
    expect(button()).toHaveFocus();
    // O erro descreve o botão; ícone e texto, não só cor.
    expect(button()).toHaveAccessibleDescription(UNAVAILABLE);
    expect(status().querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(await axeViolations(container)).toEqual([]);

    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(status()).toHaveTextContent(DONE));
    announced.stop();
    expect(announced.seen).toEqual([STARTED, UNAVAILABLE, STARTED, DONE]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(clicked).toHaveLength(1);
    expect(button()).toHaveFocus();
    expect(button()).not.toHaveAttribute("aria-describedby");
  });

  it.each<[string, () => Response | Promise<Response>, string]>([
    ["404", () => apiError(404, "audit_not_found", "Auditoria não encontrada. Confira o endereço do relatório."), "Auditoria não encontrada. Confira o endereço do relatório."],
    [
      "409",
      () => apiError(409, "export_not_ready", "O relatório completo só pode ser exportado quando a auditoria termina com resultado."),
      "O relatório completo só pode ser exportado quando a auditoria termina com resultado.",
    ],
    ["falha de rede", () => Promise.reject(new TypeError("Failed to fetch")), "Não conseguimos falar com o Rampa. Confira a sua conexão e tente de novo."],
    ["arquivo incompleto", () => exportResponse(DOCUMENT, 4096), "O arquivo JSON chegou incompleto, então o download não foi iniciado. Tente de novo."],
  ])("%s: mensagem em português, nenhum download, ação disponível", async (_case, respond, message) => {
    fetchMock.mockImplementation(async () => respond());
    render(<ExportJsonButton auditId={AUDIT_ID} />);
    await userEvent.click(button());
    await vi.waitFor(() => expect(status()).toHaveTextContent(message));
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(clicked).toEqual([]);
    expect(button()).not.toHaveAttribute("aria-disabled");
    expect(button()).toHaveFocus();
  });

  it("duplo clique e Enter durante o preparo não repetem o pedido", async () => {
    const response = deferred();
    fetchMock.mockReturnValue(response.promise);
    render(<ExportJsonButton auditId={AUDIT_ID} />);
    await userEvent.dblClick(button());
    await userEvent.keyboard("{Enter}");
    await userEvent.click(button());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => response.resolve(exportResponse()));
    await vi.waitFor(() => expect(status()).toHaveTextContent(DONE));
    expect(clicked).toHaveLength(1);
  });

  it("dois cliques antes do próximo render (mesmo lote do React) também fazem um pedido só", async () => {
    const response = deferred();
    fetchMock.mockReturnValue(response.promise);
    render(<ExportJsonButton auditId={AUDIT_ID} />);
    const target = button();
    act(() => {
      target.click();
      target.click();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => response.resolve(exportResponse()));
    await vi.waitFor(() => expect(status()).toHaveTextContent(DONE));
    expect(clicked).toHaveLength(1);
  });

  it("estado ocupado sem violações do axe", async () => {
    fetchMock.mockReturnValue(deferred().promise);
    const { container } = render(<ExportJsonButton auditId={AUDIT_ID} />);
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(button());
    expect(button()).toHaveAttribute("aria-busy", "true");
    expect(await axeViolations(container)).toEqual([]);
  });

  it("desmontar durante o preparo cancela o pedido; a resposta tardia não baixa nem muda nada", async () => {
    const response = deferred();
    fetchMock.mockReturnValue(response.promise);
    const errors = vi.spyOn(console, "error");
    const { unmount } = render(
      <StrictMode>
        <ExportJsonButton auditId={AUDIT_ID} />
      </StrictMode>,
    );
    await userEvent.click(button());
    const signal = fetchMock.mock.calls[0]![1]!.signal!;
    expect(signal.aborted).toBe(false);
    unmount();
    expect(signal.aborted).toBe(true);
    // O `fetch` falso ignora o cancelamento e entrega mesmo assim: nada acontece.
    await act(async () => response.resolve(exportResponse()));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(clicked).toEqual([]);
    expect(errors).not.toHaveBeenCalled();
  });
});
