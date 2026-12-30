defmodule Rampa.Audits.Export.Disk do
  @moduledoc """
  Espaço livre do filesystem onde a exportação grava o arquivo efêmero (RF-RA016). Atrás de
  behaviour para os testes simularem falta de espaço e falha da consulta; a implementação real
  é `Rampa.Audits.Export.Df` (`config :rampa, :export, disk: ...`).
  """

  @doc "Bytes livres para o usuário do app no filesystem efetivo de `dir`."
  @callback free_bytes(dir :: Path.t()) :: {:ok, non_neg_integer()} | {:error, term()}
end

defmodule Rampa.Audits.Export.Df do
  @moduledoc """
  Espaço livre pelo `df -Pk` (POSIX: uma linha por filesystem, colunas fixas, blocos de 1 KiB),
  do filesystem que contém o diretório, o volume montado em produção. A coluna "Available" é o
  que o usuário sem privilégio pode gravar (sem a reserva do root). Saída fora do formato ou
  `df` com erro é `{:error, _}`: quem chama trata como indisponível, nunca como espaço livre.
  """

  @behaviour Rampa.Audits.Export.Disk

  @impl true
  def free_bytes(dir) do
    case System.cmd("df", ["-Pk", dir], stderr_to_stdout: true) do
      {output, 0} -> parse(output)
      {_output, status} -> {:error, {:df_exit, status}}
    end
  rescue
    error in [ErlangError, ArgumentError] -> {:error, {:df_unavailable, Exception.message(error)}}
  end

  @doc false
  @spec parse(String.t()) :: {:ok, non_neg_integer()} | {:error, :df_output}
  def parse(output) do
    with [_header, line | _] <- String.split(output, "\n", trim: true),
         [_fs, _blocks, _used, available | _] <- String.split(line),
         {kib, ""} when kib >= 0 <- Integer.parse(available) do
      {:ok, kib * 1024}
    else
      _other -> {:error, :df_output}
    end
  end
end
