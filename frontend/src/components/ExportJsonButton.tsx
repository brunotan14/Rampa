// "Exportar JSON" (RF-RA016): baixa o relatório completo da auditoria concluída. Só aparece nas
// ações do resumo pronto (`AuditReport`); auditoria em andamento ou sem resultado não mostra.
//
// - O botão (design/components/Button, secundário) nunca sai da tela nem fica `disabled`: enquanto
//   prepara, troca o rótulo para "Preparando JSON…" com `aria-busy`/`aria-disabled` e ignora
//   cliques, então o foco continua nele e não há pedido duplicado.
// - Uma região de status, a única deste componente, montada vazia desde o primeiro quadro (região
//   que nasce com texto não é lida por vários leitores de tela), fala cada transição uma vez: o
//   início, o download iniciado ou o erro. É a exceção à região viva única da tela (ver
//   `LiveRegion.tsx`): a `LiveRegion` da `AuditPage` guarda a conclusão da auditoria, e falar
//   por ela esconderia estes avisos ou repetiria a conclusão. Exportar nunca mexe nela. A mesma linha mostra o resultado na tela, com ícone e
//   texto (cor nunca sozinha), e o erro descreve o botão (`aria-describedby`).
// - Falha não esconde nada: a mensagem da API (404, 409, 503) ou o erro do cliente (rede,
//   arquivo incompleto) e o botão disponível para tentar de novo.
// - Desmontar (sair da tela) cancela o pedido; resposta que chega depois não baixa nem muda estado.
import { useEffect, useId, useRef, useState } from "react";
import { ApiError, fetchAuditExport, isApiError } from "../api/client";
import { startDownload } from "../download";
import { errorMessage, t } from "../i18n";
import { Button } from "./Button";
import { Icon } from "./Icon";

type ExportState =
  | { phase: "idle" }
  | { phase: "preparing" }
  | { phase: "done" }
  | { phase: "error"; message: string };

export interface ExportJsonButtonProps {
  /** Id canônico da auditoria (o mesmo da rota). */
  auditId: string;
}

export function ExportJsonButton({ auditId }: ExportJsonButtonProps) {
  const [state, setState] = useState<ExportState>({ phase: "idle" });
  const statusId = useId();
  // Pedido em andamento: impede o segundo antes do próximo render e é cancelado ao desmontar.
  const pending = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      pending.current?.abort();
      pending.current = null;
    },
    [],
  );

  async function exportJson() {
    if (pending.current !== null) return;
    const controller = new AbortController();
    pending.current = controller;
    setState({ phase: "preparing" });
    try {
      const file = await fetchAuditExport(auditId, { signal: controller.signal });
      if (controller.signal.aborted) return;
      startDownload(file.blob, file.filename);
      setState({ phase: "done" });
    } catch (error) {
      if (controller.signal.aborted) return;
      const failure = isApiError(error) ? error : new ApiError("internal_error", errorMessage("internal_error"), 0);
      setState({ phase: "error", message: failure.message });
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }

  const preparing = state.phase === "preparing";
  const tone = state.phase === "error" ? "erro" : state.phase === "done" ? "sucesso" : null;
  return (
    <div className="rp-export">
      <Button
        variant="secondary"
        loading={preparing}
        loadingLabel={t.report.export.loading}
        aria-describedby={state.phase === "error" ? statusId : undefined}
        onClick={() => void exportJson()}
      >
        {t.report.export.action}
      </Button>
      <p
        id={statusId}
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className={tone ? `rp-export__status rp-export__status--${tone}` : "rp-export__status"}
      >
        {state.phase === "preparing" ? (
          // O rótulo do botão já mostra o andamento: o início só é falado.
          <span className="rp-sr">{t.report.export.started}</span>
        ) : state.phase === "done" ? (
          <>
            <Icon name="sucesso" size="sm" />
            <span>{t.report.export.done}</span>
          </>
        ) : state.phase === "error" ? (
          <>
            <Icon name="critico" size="sm" />
            <span>{state.message}</span>
          </>
        ) : null}
      </p>
    </div>
  );
}
