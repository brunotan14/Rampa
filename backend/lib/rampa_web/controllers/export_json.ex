defmodule RampaWeb.ExportJSON do
  @moduledoc """
  Campos públicos do relatório exportado em JSON (RF-RA016), os mesmos das respostas da API:
  o resumo de `GET /api/audits/:id` (`RampaWeb.AuditJSON`), a página com as regras aprovadas de
  `GET /api/audits/:id/pages/:page_id` (`RampaWeb.PageJSON`) e os campos do detalhe de um achado
  (`RampaWeb.FindingJSON.public/2`). Nada de `requester_ip_hash`, `idempotency_key`, `raw`,
  `crop_path` nem dados de tarefas: a lista de campos é explícita em cada view.

  É o projetor que `Rampa.Audits.Export` usa para montar o documento; a apresentação localizada
  (`display`), os critérios e os catálogos ficam no domínio.
  """

  @behaviour Rampa.Audits.Export.Projector

  alias RampaWeb.{AuditJSON, FindingJSON, PageJSON}

  @impl true
  def audit(summary), do: AuditJSON.show(%{summary: summary})

  @impl true
  def page(page_summary), do: PageJSON.show(%{page: page_summary})

  @impl true
  def finding(finding, axe_version), do: FindingJSON.public(finding, axe_version)
end
