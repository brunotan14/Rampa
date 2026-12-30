defmodule Rampa.AxeMessages.Catalog do
  @moduledoc """
  Validação e montagem do catálogo de mensagens do axe em português (RF-RA007,
  `specs/003-mensagens-axe-ptbr`) a partir de `shared/axe/messages.pt-BR.json`. Funções puras:
  `Rampa.AxeMessages` chama `build/1` **na compilação** e transforma os erros num
  `CompileError`; os testes chamam `build/1` com dados inválidos.

  O schema `shared/axe/content.schema.json` (JSON Schema draft-07) é lido e resolvido na
  compilação deste módulo. Leitura, validação pelo schema, regras de texto e `content_version`
  são as comuns aos catálogos compilados (`Rampa.CompiledCatalog`). Depois do schema, `build/1`
  confere o que um JSON Schema não expressa:

    * nenhum `rule_id` repetido;
    * as mensagens em ordem crescente de `rule_id` (ordem de bytes, a mesma da resposta):
      o diff de uma revisão fica previsível e a resposta sai na ordem do arquivo;
    * `title` e `how_to_fix` sem espaço nas pontas e sem caractere de controle (vazio e só
      espaço também são recusados: o schema exige ao menos um caractere e as pontas não podem
      ter espaço).

  A cobertura (toda regra que o scanner roda tem entrada) é conferida no scanner, contra o
  axe-core resolvido de verdade (`scanner/test/axe-messages-coverage.test.ts`).

  Só `rule_id`, `title` e `how_to_fix` são servidos. `source` e `editorial_version` registram
  a base e a revisão editorial (`shared/axe/NOTICE.md`) e não entram no `content_version`.
  """

  alias Rampa.CompiledCatalog

  @dir CompiledCatalog.dir("axe")
  @schema_path Path.join(@dir, "content.schema.json")
  @messages_path Path.join(@dir, "messages.pt-BR.json")
  @external_resource @schema_path

  @file_name "messages.pt-BR.json"

  @schema CompiledCatalog.schema!(@schema_path, "das mensagens do axe")
  @root ExJsonSchema.Schema.resolve(@schema)

  @rule_id_pattern get_in(@schema, ["definitions", "RuleId", "pattern"])
  @rule_id_max_length get_in(@schema, ["definitions", "RuleId", "maxLength"])
  @title_max_length get_in(@schema, [
                      "definitions",
                      "AxeMessage",
                      "properties",
                      "title",
                      "maxLength"
                    ])
  @how_to_fix_max_length get_in(@schema, [
                           "definitions",
                           "AxeMessage",
                           "properties",
                           "how_to_fix",
                           "maxLength"
                         ])

  @type message :: %{rule_id: String.t(), title: String.t(), how_to_fix: String.t()}

  @type source :: %{
          package: String.t(),
          version: String.t(),
          locale: String.t(),
          license: String.t()
        }

  @type t :: %{
          messages: [message()],
          source: source(),
          editorial_version: String.t(),
          content_version: String.t(),
          body: String.t()
        }

  @doc "Diretório do conteúdo (`shared/axe/`)."
  @spec dir() :: Path.t()
  def dir, do: @dir

  @doc "Caminho do JSON Schema usado na compilação."
  @spec schema_path() :: Path.t()
  def schema_path, do: @schema_path

  @doc "Caminho de `messages.pt-BR.json`."
  @spec messages_path() :: Path.t()
  def messages_path, do: @messages_path

  @doc "Padrão do `rule_id` (`RuleId` do schema)."
  @spec rule_id_pattern() :: String.t()
  def rule_id_pattern, do: @rule_id_pattern

  @doc "Tamanho máximo do `rule_id` (`RuleId` do schema)."
  @spec rule_id_max_length() :: pos_integer()
  def rule_id_max_length, do: @rule_id_max_length

  @doc "Tamanho máximo do título (`AxeMessage.title` do schema)."
  @spec title_max_length() :: pos_integer()
  def title_max_length, do: @title_max_length

  @doc "Tamanho máximo da orientação (`AxeMessage.how_to_fix` do schema)."
  @spec how_to_fix_max_length() :: pos_integer()
  def how_to_fix_max_length, do: @how_to_fix_max_length

  @doc "Lê e decodifica um JSON de `shared/axe/`; ausente ou inválido é `CompileError`."
  @spec read!(Path.t()) :: term()
  def read!(path), do: CompiledCatalog.read!(path, "conteúdo das mensagens do axe")

  @doc """
  Valida o arquivo decodificado e monta o catálogo, ou devolve **todos** os problemas
  encontrados, em português.
  """
  @spec build(term()) :: {:ok, t()} | {:error, [String.t()]}
  def build(doc) do
    with [] <- CompiledCatalog.schema_errors(@root, nil, @file_name, doc),
         [] <- messages_errors(doc["messages"]) do
      {:ok, derive(doc)}
    else
      errors -> {:error, errors}
    end
  end

  @doc """
  Versão do conteúdo servido: muda quando um `rule_id`, título ou orientação muda, e só nesse
  caso (`Rampa.CompiledCatalog.content_version/1` sobre `encode/1`).
  """
  @spec content_version([message()]) :: String.t()
  def content_version(messages), do: CompiledCatalog.content_version(encode(messages))

  @doc """
  JSON do catálogo com a ordem das chaves do contrato (`contracts/axe-messages.md`). Sem
  `content_version` (para calcular a versão); com ela, é o corpo de `GET /api/axe/messages`.
  """
  @spec encode([message()], String.t() | nil) :: String.t()
  def encode(messages, content_version \\ nil) do
    data = [messages: Enum.map(messages, &ordered_message/1)]

    fields =
      if content_version, do: [{:content_version, content_version} | data], else: data

    fields |> ordered() |> Jason.encode!()
  end

  defp ordered_message(message),
    do: ordered(rule_id: message.rule_id, title: message.title, how_to_fix: message.how_to_fix)

  defp ordered(fields), do: Jason.OrderedObject.new(fields)

  # Regras de domínio

  defp messages_errors(messages) do
    ids = Enum.map(messages, & &1["rule_id"])

    CompiledCatalog.duplicates(ids, &"#{@file_name}: regra #{&1} repetida") ++
      order_errors(ids) ++
      Enum.flat_map(messages, fn message ->
        CompiledCatalog.text_errors(
          "#{@file_name}: regra #{message["rule_id"]}",
          message,
          ~w(title how_to_fix)
        )
      end)
  end

  # Cada `rule_id` maior que o anterior (o repetido já tem a própria mensagem).
  defp order_errors(ids) do
    for [previous, current] <- Enum.chunk_every(ids, 2, 1, :discard), current < previous do
      "#{@file_name}: regra #{current} fora de ordem (depois de #{previous}); " <>
        "as mensagens ficam em ordem crescente de rule_id"
    end
  end

  # Catálogo derivado

  defp derive(doc) do
    messages =
      Enum.map(doc["messages"], fn message ->
        %{
          rule_id: message["rule_id"],
          title: message["title"],
          how_to_fix: message["how_to_fix"]
        }
      end)

    source = doc["source"]
    version = content_version(messages)

    %{
      messages: messages,
      source: %{
        package: source["package"],
        version: source["version"],
        locale: source["locale"],
        license: source["license"]
      },
      editorial_version: doc["editorial_version"],
      content_version: version,
      body: encode(messages, version)
    }
  end
end
