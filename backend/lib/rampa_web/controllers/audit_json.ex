defmodule RampaWeb.AuditJSON do
  @moduledoc """
  Resumo da auditoria (`GET /api/audits/:id`, RF-RA005). Nunca expõe `requester_ip_hash` nem
  `idempotency_key`. O `error` interno vira `{ code, message }` com a mensagem pronta
  (`RampaWeb.ErrorMessages`), com o `http_status` da página que falhou quando houver
  (RF-RA029). `login_wall_pages` conta as páginas que pedem login (RF-RA028). `revision` é a
  mesma do canal `audit:<id>` (RF-RA004): o cliente fica com o estado de maior `revision`,
  venha daqui ou do canal. `score` (PRD §10.6) é o inteiro de 0 a 100 gravado na conclusão da
  auditoria, a média das páginas analisadas com sucesso; é `null` quando indisponível
  (auditoria não concluída, sem página analisada com sucesso ou relatório concluído antes da
  entrega da pontuação, o legado).
  """

  alias Rampa.Audits.Audit
  alias RampaWeb.ErrorMessages

  def show(%{summary: %{audit: %Audit{} = audit} = summary}) do
    %{
      id: audit.id,
      revision: audit.revision,
      status: audit.status,
      start_url: audit.start_url,
      page_limit: audit.page_limit,
      pages_found: audit.pages_found,
      pages_scanned: audit.pages_scanned,
      pages_failed: audit.pages_failed,
      score: audit.score,
      totals_by_severity: summary.totals_by_severity,
      needs_review_by_severity: summary.needs_review_by_severity,
      needs_review_count: summary.needs_review_count,
      login_wall_pages: summary.login_wall_pages,
      top_issues: summary.top_issues,
      error: error(audit.error, audit.error_http_status),
      started_at: audit.started_at,
      finished_at: audit.finished_at,
      inserted_at: audit.inserted_at
    }
  end

  defp error(nil, _http_status), do: nil
  defp error(code, http_status), do: ErrorMessages.page_error(code, http_status)
end
