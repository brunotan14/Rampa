defmodule Rampa.AxeMessages do
  @moduledoc """
  Catálogo das mensagens do axe em português (RF-RA007, `specs/003-mensagens-axe-ptbr`): para
  cada regra do axe que o scanner roda, um título curto e uma orientação de correção,
  revisados a partir do locale `pt_BR` do axe-core (atribuição em `shared/axe/NOTICE.md`).

  O conteúdo vem de `shared/axe/messages.pt-BR.json` (validado por `content.schema.json`) e é
  lido, validado (`Rampa.AxeMessages.Catalog.build/1`) e montado **na compilação**, com o
  carregamento comum dos catálogos (`Rampa.CompiledCatalog`): conteúdo inválido quebra o build
  com um `CompileError` que lista os problemas, e a release não precisa dos arquivos em tempo
  de execução. No Docker, `COPY shared/axe/ /app/shared/axe/` antes do `mix compile`. Mudou um
  dos dois arquivos, o módulo é recompilado (`@external_resource`).

  A tradução é aplicada na leitura, pelo `rule_id`: relatórios antigos também a recebem, sem
  migration nem nova varredura (FR-004). O diagnóstico original da ocorrência continua no
  achado. O corpo de `GET /api/axe/messages` é codificado na compilação (`body/0`).
  """

  alias Rampa.AxeMessages.Catalog
  alias Rampa.CompiledCatalog

  @messages_path Catalog.messages_path()
  @external_resource @messages_path
  @external_resource Catalog.schema_path()

  @catalog @messages_path
           |> Catalog.read!()
           |> Catalog.build()
           |> CompiledCatalog.unwrap!(
             "conteúdo das mensagens do axe inválido em #{Catalog.dir()}"
           )

  @messages @catalog.messages
  @by_rule_id Map.new(@messages, &{&1.rule_id, &1})
  @source @catalog.source
  @editorial_version @catalog.editorial_version
  @content_version @catalog.content_version
  @body @catalog.body

  @doc "Todas as mensagens, em ordem crescente de `rule_id`."
  @spec all() :: [Catalog.message()]
  def all, do: @messages

  @doc """
  A mensagem de uma regra do axe. Regra fora do catálogo é `:error`: quem mostra usa o texto
  original do axe (FR-004).
  """
  @spec get(term()) :: {:ok, Catalog.message()} | :error
  def get(rule_id) when is_binary(rule_id), do: Map.fetch(@by_rule_id, rule_id)
  def get(_rule_id), do: :error

  @doc "Versão do conteúdo servido: muda quando um `rule_id`, título ou orientação muda."
  @spec content_version() :: String.t()
  def content_version, do: @content_version

  @doc "Base editorial (pacote, versão e locale do axe-core, licença), para a atribuição."
  @spec source() :: Catalog.source()
  def source, do: @source

  @doc "Data da última revisão editorial (`editorial_version` do arquivo)."
  @spec editorial_version() :: String.t()
  def editorial_version, do: @editorial_version

  @doc "Corpo JSON de `GET /api/axe/messages`, codificado na compilação."
  @spec body() :: String.t()
  def body, do: @body
end
