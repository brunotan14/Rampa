defmodule RampaWeb.AxeMessagesController do
  @moduledoc """
  `GET /api/axe/messages` (RF-RA007): título e orientação em português de cada regra do axe
  que o scanner roda. O corpo é montado e codificado na compilação
  (`Rampa.AxeMessages.body/0`): a resposta só envia o binário. Não depende de auditoria, de
  login nem de rede externa.
  """

  use RampaWeb, :controller
  use OpenApiSpex.ControllerSpecs

  alias RampaWeb.Schemas

  tags(["mensagens do axe"])

  operation(:index,
    operation_id: "listAxeMessages",
    summary: "Mensagens do axe em português",
    description:
      "Título e orientação de correção em português do Brasil para cada regra do axe, por " <>
        "`rule_id`. Sem parâmetros. O cliente busca uma vez por sessão e aplica só aos " <>
        "achados de origem `axe` e às regras aprovadas; regra ausente, ou qualquer falha, " <>
        "mostra os textos originais do axe.",
    responses: [
      ok: {"Catálogo", "application/json", Schemas.AxeMessagesResponse}
    ]
  )

  def index(conn, _params) do
    conn
    |> put_resp_content_type("application/json")
    |> send_resp(200, Rampa.AxeMessages.body())
  end
end
