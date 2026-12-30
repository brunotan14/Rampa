defmodule RampaWeb.ExportController do
  @moduledoc """
  Exportação do relatório em JSON (RF-RA016, PRD §9):

    * `GET /api/audits/:id/export.json`: o relatório completo como anexo
      (`rampa-auditoria-<uuid>.json`), com `Content-Length` do arquivo inteiro;
    * `GET /api/exports/schemas/1.json`: o JSON Schema draft-07 que define o documento,
      servido como `application/schema+json` a partir do arquivo canônico embutido na
      compilação (`Rampa.Audits.ExportSchema`).

  A preparação do documento (leitura consistente, geração em disco, vaga única e prazos) fica
  no domínio (`Rampa.Audits.export_report/3`); aqui só os cabeçalhos e o envio do arquivo
  pronto. Erros em `RampaWeb.FallbackController`.

  O 200 leva `Cache-Control: no-store, no-transform`: o cliente compara o tamanho recebido com
  o `Content-Length`, e um proxy que comprimisse ou transformasse o corpo quebraria o download.
  O corpo nunca sai com `Content-Encoding`.
  """

  use RampaWeb, :controller
  use OpenApiSpex.ControllerSpecs

  alias OpenApiSpex.{Header, Schema}
  alias Rampa.Audits
  alias Rampa.Audits.ExportSchema
  alias RampaWeb.Schemas

  action_fallback RampaWeb.FallbackController

  tags(["exportação"])

  @schema_url "/api/exports/schemas/#{ExportSchema.version()}.json"

  operation(:show,
    operation_id: "exportAudit",
    summary: "Exporta o relatório completo em JSON",
    description:
      "Relatório completo de uma auditoria concluída (RF-RA016): resumo, pontuação, " <>
        "cobertura, todas as páginas com as regras aprovadas e todos os achados, sem filtro " <>
        "nem paginação, com os textos em português e as referências WCAG/eMAG. Só dados " <>
        "públicos. O documento segue o JSON Schema de `externalDocs` (versão em " <>
        "`schema_version`). Os cabeçalhos de sucesso só saem com o arquivo completo pronto.",
    external_docs: %{
      description: "JSON Schema do documento (versão 1).",
      url: @schema_url
    },
    parameters: [
      id: [
        in: :path,
        required: true,
        description: "Id da auditoria (UUID na forma canônica).",
        schema: %Schema{type: :string}
      ]
    ],
    responses: [
      ok:
        {"Relatório completo", "application/json", Schemas.ReportExport,
         headers: %{
           "Content-Disposition" => %Header{
             required: true,
             description:
               "Sempre `attachment; filename=\"rampa-auditoria-<uuid>.json\"`, com o id " <>
                 "canônico da auditoria.",
             schema: %Schema{
               type: :string,
               pattern:
                 ~S(^attachment; filename="rampa-auditoria-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json"$)
             }
           },
           "Cache-Control" => %Header{
             required: true,
             description:
               "Sempre `no-store, no-transform`: nada em cache, e nenhum proxy comprime ou " <>
                 "altera o corpo (o cliente confere o tamanho recebido com o `Content-Length`). " <>
                 "Sem `Content-Encoding`.",
             schema: %Schema{type: :string, enum: ["no-store, no-transform"]}
           },
           "Content-Length" => %Header{
             required: true,
             description: "Tamanho do documento completo, em bytes.",
             schema: %Schema{type: :integer, minimum: 1}
           }
         }},
      not_found: {"Auditoria não encontrada", "application/json", Schemas.AuditNotFound},
      conflict: {"Auditoria não concluída", "application/json", Schemas.ExportNotReady},
      internal_server_error: {"Erro inesperado", "application/json", Schemas.InternalError},
      service_unavailable:
        {"Exportação indisponível agora", "application/json", Schemas.ExportUnavailable}
    ]
  )

  @doc "O relatório completo como anexo. 404, 409, 503 e 500 conforme o contrato."
  def show(conn, %{"id" => id}) do
    deliver = fn %{audit_id: audit_id, path: path, size: size} ->
      conn
      |> put_resp_content_type("application/json")
      |> put_resp_header(
        "content-disposition",
        ~s(attachment; filename="rampa-auditoria-#{audit_id}.json")
      )
      |> put_resp_header("cache-control", "no-store, no-transform")
      |> send_file(200, path, 0, size)
    end

    with {:ok, conn} <- Audits.export_report(id, RampaWeb.ExportJSON, deliver) do
      conn
    end
  end

  operation(:schema,
    operation_id: "getReportExportSchema",
    summary: "JSON Schema do relatório exportado",
    description:
      "JSON Schema draft-07, autocontido, da versão 1 do relatório exportado " <>
        "(`schema_version` \"1\"). Conteúdo fixo, igual para todas as auditorias.",
    responses: [
      ok:
        {"JSON Schema draft-07", "application/schema+json",
         %Schema{
           type: :object,
           additionalProperties: true,
           description: "Documento JSON Schema (draft-07)."
         }}
    ]
  )

  @doc "O JSON Schema canônico, byte a byte, como `application/schema+json`."
  def schema(conn, _params) do
    conn
    |> put_resp_content_type(ExportSchema.content_type())
    |> send_resp(200, ExportSchema.body())
  end
end
