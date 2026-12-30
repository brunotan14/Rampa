defmodule Rampa.Audits.ExportSchema do
  @moduledoc """
  Schema do relatório exportado em JSON (RF-RA016), versão 1 do formato.

  A estrutura do documento tem uma fonte só: `shared/export/report-v1.schema.json` (JSON
  Schema draft-07, autocontido, só com `$ref` internos). O arquivo é lido **na compilação**:

    * `body/0` são os bytes do arquivo, sem mudança, servidos em
      `GET /api/exports/schemas/1.json` (`RampaWeb.ExportController`);
    * o schema é resolvido com `ex_json_schema`, que o confere contra o meta-schema do
      draft-07: arquivo ausente, JSON inválido ou schema fora do draft-07 quebra o build;
    * `validate/1` confere um documento decodificado (chaves em texto) contra ele; os testes
      usam para provar que o documento gerado segue o formato publicado.

  A especificação OpenAPI não redefine o documento: a operação de exportação aponta para a
  URL do schema por `externalDocs`.

  Como os outros conteúdos de `shared/` compilados no backend (`Rampa.CompiledCatalog`), o
  build precisa de `shared/` ao lado de `backend/` (no Docker, `shared/export/` copiado antes
  do `mix compile`). Mudou o arquivo, o módulo é recompilado (`@external_resource`).
  """

  alias Rampa.CompiledCatalog

  @version "1"
  @file_name "report-v#{@version}.schema.json"
  @path Path.join(CompiledCatalog.dir("export"), @file_name)
  @external_resource @path

  @schema CompiledCatalog.schema!(@path, "do relatório exportado")
  @body File.read!(@path)

  @root (try do
           ExJsonSchema.Schema.resolve(@schema)
         rescue
           error in [ExJsonSchema.Schema.InvalidSchemaError] ->
             reraise CompileError,
                     [
                       description:
                         "#{@path} não é um JSON Schema draft-07 válido: #{error.message}"
                     ],
                     __STACKTRACE__
         end)

  @doc "Versão do formato (`schema_version` do documento)."
  @spec version() :: String.t()
  def version, do: @version

  @doc "Caminho do arquivo canônico em `shared/export/`."
  @spec path() :: Path.t()
  def path, do: @path

  @doc "Tipo de mídia do schema servido."
  @spec content_type() :: String.t()
  def content_type, do: "application/schema+json"

  @doc "O schema como foi lido do arquivo canônico, byte a byte."
  @spec body() :: String.t()
  def body, do: @body

  @doc "O schema decodificado."
  @spec schema() :: map()
  def schema, do: @schema

  @doc """
  Confere um documento decodificado do JSON (chaves em texto, como sai do `Jason.decode/1`)
  contra o schema. Cada problema vira `"report-v1.schema.json <caminho>: <erro>"`.
  """
  @spec validate(term()) :: :ok | {:error, [String.t()]}
  def validate(document) do
    case CompiledCatalog.schema_errors(@root, nil, @file_name, document) do
      [] -> :ok
      errors -> {:error, errors}
    end
  end
end
