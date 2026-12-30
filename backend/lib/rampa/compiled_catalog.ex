defmodule Rampa.CompiledCatalog do
  @moduledoc """
  Carregamento comum dos catálogos de conteúdo estático de `shared/` compilados no backend
  (PRD §15: "Catálogo WCAG/eMAG como arquivo", com o carregador extraído quando chegou o
  segundo catálogo): os critérios WCAG (`Rampa.Wcag`) e as mensagens do axe
  (`Rampa.AxeMessages`).

  Cada catálogo continua dono das próprias regras de domínio; aqui fica só o que é igual nos
  dois, tudo usado **na compilação**:

    * `read!/2` e `schema!/2`: leem e decodificam um JSON de `shared/`; arquivo ausente ou
      inválido é `CompileError`, com a explicação de que o build precisa de `shared/` ao lado
      de `backend/`;
    * `schema_errors/4`: valida um documento contra o JSON Schema (draft-07, `ex_json_schema`)
      já resolvido, com as mensagens no formato `"<arquivo> <caminho>: <erro>"`;
    * `text_errors/3` e `duplicates/2`: texto sem espaço nas pontas e sem caractere de
      controle, e identificadores repetidos;
    * `content_version/1`: os 12 primeiros dígitos hexadecimais do SHA-256 do JSON servido;
    * `unwrap!/2`: transforma os erros de validação num `CompileError` que lista todos.

  O módulo do catálogo declara `@external_resource` dos arquivos que lê: mudou um deles, o
  módulo é recompilado.
  """

  @shared Path.expand("../../../shared", __DIR__)

  @control_chars ~r/[\x{0000}-\x{001F}\x{007F}-\x{009F}]/u

  @doc "Diretório de um conteúdo em `shared/` (ex.: `dir(\"wcag\")`)."
  @spec dir(String.t()) :: Path.t()
  def dir(name), do: Path.join(@shared, name)

  @doc """
  Lê e decodifica um JSON de conteúdo; ausente ou inválido é `CompileError`. `what` nomeia o
  conteúdo na mensagem (ex.: "conteúdo dos critérios WCAG").
  """
  @spec read!(Path.t(), String.t()) :: term()
  def read!(path, what) do
    with {:ok, json} <- File.read(path),
         {:ok, decoded} <- Jason.decode(json) do
      decoded
    else
      {:error, %Jason.DecodeError{} = error} ->
        raise CompileError,
          description: "#{path} não é um JSON válido: #{Exception.message(error)}"

      {:error, reason} ->
        raise CompileError,
          description:
            "#{what} não encontrado em #{path} " <>
              "(#{:file.format_error(reason)}): o build do backend precisa de shared/ ao lado " <>
              "de backend/"
    end
  end

  @doc "Lê o JSON Schema de um conteúdo; ausente é `CompileError`."
  @spec schema!(Path.t(), String.t()) :: map()
  def schema!(path, what) do
    case File.read(path) do
      {:ok, json} ->
        Jason.decode!(json)

      {:error, reason} ->
        raise CompileError,
          description:
            "schema #{what} não encontrado em #{path} " <>
              "(#{:file.format_error(reason)}): o build do backend precisa de shared/ " <>
              "ao lado de backend/"
    end
  end

  @doc """
  Valida `doc` contra o schema resolvido (`root`), no fragmento dado ou na raiz (`nil`).
  Cada erro vira `"<file> <caminho>: <mensagem>"`.
  """
  @spec schema_errors(ExJsonSchema.Schema.Root.t(), term(), String.t(), term()) :: [String.t()]
  def schema_errors(root, fragment, file, doc) do
    result =
      if fragment,
        do: ExJsonSchema.Validator.validate_fragment(root, fragment, doc),
        else: ExJsonSchema.Validator.validate(root, doc)

    case result do
      :ok ->
        []

      {:error, errors} ->
        Enum.map(errors, fn {message, path} -> "#{file} #{path}: #{message}" end)
    end
  end

  @doc """
  Problemas de texto dos `fields` de `item`: espaço no começo ou no fim, caractere de
  controle. Cada problema vira `"<where>: <campo> <problema>"`.
  """
  @spec text_errors(String.t(), map(), [String.t()]) :: [String.t()]
  def text_errors(where, item, fields) do
    Enum.flat_map(fields, fn field ->
      case text_problem(item[field]) do
        nil -> []
        problem -> ["#{where}: #{field} #{problem}"]
      end
    end)
  end

  defp text_problem(text) do
    cond do
      Regex.match?(@control_chars, text) -> "tem caractere de controle"
      String.trim(text) != text -> "tem espaço no começo ou no fim"
      true -> nil
    end
  end

  @doc "Uma mensagem (`message.(id)`) por identificador repetido."
  @spec duplicates([term()], (term() -> String.t())) :: [String.t()]
  def duplicates(ids, message) do
    for {id, count} <- Enum.frequencies(ids), count > 1, do: message.(id)
  end

  @doc """
  Versão do conteúdo: os 12 primeiros dígitos hexadecimais do SHA-256 do JSON servido (sem a
  própria versão). O JSON precisa ter a ordem das chaves fixa, sem depender da ordem interna
  dos mapas, que muda entre execuções da VM.
  """
  @spec content_version(iodata()) :: String.t()
  def content_version(json) do
    :sha256
    |> :crypto.hash(json)
    |> Base.encode16(case: :lower)
    |> binary_part(0, 12)
  end

  @doc "O valor de `{:ok, value}`; `{:error, errors}` vira `CompileError` com a lista."
  @spec unwrap!({:ok, value} | {:error, [String.t()]}, String.t()) :: value when value: term()
  def unwrap!({:ok, value}, _what), do: value

  def unwrap!({:error, errors}, what) do
    raise CompileError,
      description: "#{what}:\n" <> Enum.map_join(errors, "\n", &"  * #{&1}")
  end
end
