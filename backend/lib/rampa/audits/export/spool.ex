defmodule Rampa.Audits.Export.Spool do
  @moduledoc """
  O arquivo efêmero de uma exportação (RF-RA016): criado no diretório dedicado
  (`config :rampa, :export, dir: ...`), com nome aleatório e permissão 0600, escrito só pelo
  processo gerador (arquivo `:raw`) e conferido antes de cada escrita.

  Espaço: antes de criar o arquivo e antes de cada escrita, o filesystem efetivo do diretório
  precisa ter livre o tamanho do que vai ser escrito mais a reserva operacional
  (`:reserve_bytes`, 64 MiB em produção). Falha da consulta de espaço, espaço insuficiente ou
  erro de escrita (`:enospc`, por exemplo) interrompem a exportação com
  `{:error, :export_unavailable}`: o arquivo nunca é truncado nem entregue pela metade.

  O nome do arquivo é interno: quem baixa recebe `rampa-auditoria-<uuid>.json`. Apagar é com o
  coordenador (`Rampa.Audits.Export.Coordinator`), que acompanha o caminho do começo ao fim.
  """

  require Logger

  @name ~r/\Aexport-[0-9a-f]{32}\.json\z/

  defstruct [:io, :path, :dir, :disk, :reserve, bytes: 0]

  @type t :: %__MODULE__{
          io: :file.io_device(),
          path: Path.t(),
          dir: Path.t(),
          disk: module(),
          reserve: non_neg_integer(),
          bytes: non_neg_integer()
        }

  @doc "Um caminho novo e aleatório no diretório dedicado (o arquivo ainda não existe)."
  @spec new_path(Path.t()) :: Path.t()
  def new_path(dir) do
    Path.join(dir, "export-#{Base.encode16(:crypto.strong_rand_bytes(16), case: :lower)}.json")
  end

  @doc "O nome é de um arquivo de exportação (para a limpeza de órfãos)."
  @spec export_file?(String.t()) :: boolean()
  def export_file?(name), do: Regex.match?(@name, name)

  @doc """
  Cria o arquivo (exclusivo: nunca reaproveita um que já exista) com permissão 0600, depois de
  conferir que há pelo menos a reserva livre.
  """
  @spec open(Path.t(), keyword()) :: {:ok, t()} | {:error, :export_unavailable}
  def open(path, opts) do
    spool = %__MODULE__{
      path: path,
      dir: Path.dirname(path),
      disk: Keyword.fetch!(opts, :disk),
      reserve: Keyword.fetch!(opts, :reserve_bytes)
    }

    with :ok <- ensure_space(spool, 0),
         {:ok, io} <- open_file(path),
         :ok <- chmod(path, io) do
      {:ok, %{spool | io: io}}
    end
  end

  @doc "Escreve `iodata` inteiro, se couber com a reserva; senão, nada."
  @spec write(t(), iodata()) :: {:ok, t()} | {:error, :export_unavailable}
  def write(%__MODULE__{} = spool, iodata) do
    size = IO.iodata_length(iodata)

    with :ok <- ensure_space(spool, size),
         :ok <- write_file(spool.io, iodata) do
      {:ok, %{spool | bytes: spool.bytes + size}}
    end
  end

  @doc "Sincroniza no disco e fecha; devolve o tamanho final."
  @spec finish(t()) :: {:ok, non_neg_integer()} | {:error, :export_unavailable}
  def finish(%__MODULE__{io: io, bytes: bytes}) do
    with :ok <- step(:file.datasync(io), :datasync),
         :ok <- step(:file.close(io), :close) do
      {:ok, bytes}
    end
  end

  @doc "Fecha sem sincronizar (falha no meio). Apagar o arquivo é com o coordenador."
  @spec abort(t() | nil) :: :ok
  def abort(%__MODULE__{io: io}) when io != nil do
    _ = :file.close(io)
    :ok
  end

  def abort(_spool), do: :ok

  defp ensure_space(spool, size) do
    case spool.disk.free_bytes(spool.dir) do
      {:ok, free} when is_integer(free) and free >= size + spool.reserve ->
        :ok

      {:ok, free} ->
        Logger.warning(
          "exportação: espaço insuficiente (#{free} bytes livres; precisa de " <>
            "#{size + spool.reserve})"
        )

        {:error, :export_unavailable}

      {:error, reason} ->
        Logger.warning(
          "exportação: não foi possível consultar o espaço livre: #{inspect(reason)}"
        )

        {:error, :export_unavailable}
    end
  end

  defp open_file(path) do
    case :file.open(path, [:write, :exclusive, :raw, :binary]) do
      {:ok, io} -> {:ok, io}
      {:error, reason} -> step({:error, reason}, :open)
    end
  end

  defp chmod(path, io) do
    case File.chmod(path, 0o600) do
      :ok ->
        :ok

      {:error, reason} ->
        _ = :file.close(io)
        step({:error, reason}, :chmod)
    end
  end

  defp write_file(io, iodata), do: step(:file.write(io, iodata), :write)

  defp step(:ok, _what), do: :ok

  defp step({:error, reason}, what) do
    Logger.warning("exportação: falha no arquivo (#{what}): #{inspect(reason)}")
    {:error, :export_unavailable}
  end
end
