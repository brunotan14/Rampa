defmodule Rampa.ExportCase do
  @moduledoc """
  Testes da exportação em JSON (RF-RA016) com conexões reais, fora do sandbox.

  A geração abre uma transação `REPEATABLE READ READ ONLY` com o isolamento definido antes da
  primeira leitura, o que não é possível dentro da transação do sandbox; o gerador, o processo
  HTTP e os testes de concorrência também precisam de conexões próprias. Por isso estes módulos
  são `async: false` (o ExUnit roda os síncronos depois dos assíncronos, um de cada vez), põem o
  sandbox em modo `:auto` e, no fim, apagam o que criaram (auditorias com `start_url` em
  `#{"https://exportacao.test/"}`, com páginas e achados pelo cascade), voltam o modo `:manual` e
  restauram `config :rampa, :export`.
  """

  use ExUnit.CaseTemplate

  import Ecto.Query

  alias Ecto.Adapters.SQL.Sandbox
  alias Rampa.Audits.{Audit, Export}
  alias Rampa.Audits.Export.{Coordinator, Spool}
  alias Rampa.Repo

  @host "https://exportacao.test/"

  using do
    quote do
      import Rampa.AuditsFixtures
      import Rampa.ExportCase
      alias Rampa.Repo
    end
  end

  setup do
    Sandbox.mode(Repo, :auto)
    original = Application.get_env(:rampa, :export)
    cleanup()

    on_exit(fn ->
      Application.put_env(:rampa, :export, original)
      Sandbox.mode(Repo, :auto)
      cleanup()
      Sandbox.mode(Repo, :manual)
    end)

    :ok
  end

  @doc "URL inicial das auditorias destes testes (apagadas no fim)."
  def export_url(path \\ ""), do: @host <> path

  @doc "Troca valores de `config :rampa, :export` só neste teste."
  def put_export_config(values) do
    current = Application.get_env(:rampa, :export, [])
    Application.put_env(:rampa, :export, Keyword.merge(current, values))
  end

  @doc "Diretório dos arquivos efêmeros."
  def export_dir, do: Export.config(:dir)

  @doc """
  Arquivos de exportação no diretório dedicado.

  Diretório vazio é `[]`. Uma falha ao listar (permissão, EIO, diretório removido) **levanta**:
  as asserções de limpeza (`assert export_files() == []`) não podem passar por engano quando o
  diretório não pôde ser lido (RF-RA016).
  """
  def export_files do
    case list_export_files(export_dir()) do
      {:ok, names} ->
        names

      {:error, reason} ->
        raise "não foi possível listar #{export_dir()}: #{inspect(reason)}"
    end
  end

  @doc "Arquivos de exportação de `dir`, ou o erro da listagem (nunca `[]` no lugar do erro)."
  def list_export_files(dir) do
    with {:ok, names} <- File.ls(dir), do: {:ok, Enum.filter(names, &Spool.export_file?/1)}
  end

  @doc "Espera a condição ficar verdadeira (até `timeout` ms)."
  def eventually(fun, timeout \\ 5_000) do
    deadline = System.monotonic_time(:millisecond) + timeout
    do_eventually(fun, deadline)
  end

  defp do_eventually(fun, deadline) do
    cond do
      fun.() ->
        true

      System.monotonic_time(:millisecond) > deadline ->
        flunk("a condição não ficou verdadeira a tempo")

      true ->
        Process.sleep(20)
        do_eventually(fun, deadline)
    end
  end

  @doc "A vaga ficou livre e nenhum arquivo sobrou."
  def assert_released do
    eventually(fn -> Coordinator.status() == :free and export_files() == [] end)
  end

  defp cleanup do
    pattern = @host <> "%"
    Repo.delete_all(from a in Audit, where: like(a.start_url, ^pattern))
  end
end
