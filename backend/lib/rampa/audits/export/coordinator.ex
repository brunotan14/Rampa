defmodule Rampa.Audits.Export.Coordinator do
  @moduledoc """
  Coordena as exportações em JSON de uma instância (RF-RA016): **no máximo uma por vez**, da
  preparação ao fim da transferência. Não consulta o banco nem envia o arquivo; só controla a
  vaga, os processos e o arquivo efêmero.

  ## Vaga e lease

  O processo HTTP que pede a exportação (o dono) reserva a vaga com `acquire/1`, informando o
  caminho do arquivo, e recebe uma lease (`reference`). A lease é ligada ao dono por monitor:
  se ele morrer (queda da conexão, `kill`), o coordenador encerra o gerador, **espera** ele
  terminar, apaga o arquivo e só então libera a vaga.

  O gerador roda em processo separado, sob `Rampa.Audits.Export.Tasks`, iniciado aqui
  (`start_generator/2`) e monitorado. O dono espera o resultado com o próprio prazo; vencido o
  prazo, `release/1` encerra o gerador e espera o término antes de responder.

  `begin_transfer/1` é a passagem atômica da geração para o envio: só com a lease atual, ainda
  em preparação, e depois de o gerador terminar normalmente. Uma lease que não é a atual (vaga
  já liberada, coordenador reiniciado) **nunca** autoriza o 200. Começado o envio, o prazo de
  transferência (`:transfer_timeout_ms`) corre aqui: vencido, o coordenador mata o dono, o que
  fecha a conexão no meio do corpo (o navegador recusa o arquivo menor que o `Content-Length`).

  `release/1` vale em sucesso e em falha, é idempotente e só age sobre a lease atual.

  ## Reinício

  O coordenador fica sob `Rampa.Audits.Export.Supervisor` (`rest_for_one`): se ele cair, o
  supervisor de tarefas reinicia junto, o que mata os geradores antigos. Na subida, antes de
  aceitar qualquer pedido, o coordenador mata os donos antigos (registrados em
  `Rampa.Audits.Export.Owners`), espera cada um terminar e apaga os arquivos órfãos do
  diretório dedicado (só os de nome `export-<hex>.json`, nada mais).
  """

  use GenServer

  require Logger

  alias Rampa.Audits.Export
  alias Rampa.Audits.Export.Spool

  @owners Rampa.Audits.Export.Owners
  @tasks Rampa.Audits.Export.Tasks

  @type lease :: reference()

  ## API

  def start_link(opts), do: GenServer.start_link(__MODULE__, opts, name: __MODULE__)

  @doc """
  Reserva a vaga para o processo que chama, que precisa estar registrado em
  `Rampa.Audits.Export.Owners`. `{:error, :busy}` com outra exportação em andamento.
  """
  @spec acquire(Path.t()) :: {:ok, lease()} | {:error, :busy}
  def acquire(path), do: GenServer.call(__MODULE__, {:acquire, path})

  @doc "Inicia o gerador da lease (uma vez), monitorado. Devolve o pid."
  @spec start_generator(lease(), (-> term())) :: {:ok, pid()} | {:error, :stale}
  def start_generator(lease, fun), do: GenServer.call(__MODULE__, {:start_generator, lease, fun})

  @doc """
  Passagem da geração para o envio. Espera o gerador terminar; `:ok` só se ele terminou
  normalmente e a lease ainda é a atual.
  """
  @spec begin_transfer(lease()) :: :ok | {:error, :stale}
  def begin_transfer(lease), do: GenServer.call(__MODULE__, {:begin_transfer, lease}, :infinity)

  @doc """
  Libera a vaga da lease: encerra o gerador, se ainda estiver vivo, espera ele terminar, apaga o
  arquivo. Idempotente; lease que não é a atual não muda nada.
  """
  @spec release(lease()) :: :ok
  def release(lease) do
    GenServer.call(__MODULE__, {:release, lease}, :infinity)
  catch
    # Coordenador fora do ar (reinício do supervisor): não há vaga a liberar. O novo
    # coordenador apaga os órfãos no `init` (`stop_previous_owners`) e nasce com `slot: nil`,
    # então liberar é no-op. Sem isto o dono, ao cair no `after` de `reserve_and_run` com o
    # gerador já encerrado, morria com `{:noproc, ...}` numa corrida com o `:kill` do init.
    :exit, {:noproc, _} -> :ok
    :exit, {:shutdown, _} -> :ok
    :exit, {:killed, _} -> :ok
  end

  @doc "Estado da vaga, para testes e diagnóstico: `:free` ou a fase da exportação."
  @spec status() :: :free | :preparing | :sending | :releasing
  def status, do: GenServer.call(__MODULE__, :status)

  ## GenServer

  @impl true
  def init(_opts) do
    stop_previous_owners()
    dir = Export.config(:dir)
    prepare_dir(dir)
    {:ok, %{slot: nil}}
  end

  @impl true
  def handle_call({:acquire, path}, {owner, _tag}, %{slot: nil} = state) do
    lease = make_ref()

    slot = %{
      lease: lease,
      owner: owner,
      owner_mon: Process.monitor(owner),
      path: path,
      phase: :preparing,
      generator: nil,
      gen_mon: nil,
      started?: false,
      gen_exit: nil,
      transfer_waiter: nil,
      release_waiters: [],
      timer: nil
    }

    {:reply, {:ok, lease}, %{state | slot: slot}}
  end

  def handle_call({:acquire, _path}, _from, state), do: {:reply, {:error, :busy}, state}

  def handle_call({:start_generator, lease, fun}, _from, %{slot: %{lease: lease} = slot} = state)
      when slot.phase == :preparing and not slot.started? do
    case start_task(fun) do
      {:ok, pid} ->
        slot = %{slot | generator: pid, gen_mon: Process.monitor(pid), started?: true}
        {:reply, {:ok, pid}, %{state | slot: slot}}

      :error ->
        {:reply, {:error, :stale}, state}
    end
  end

  def handle_call({:start_generator, _lease, _fun}, _from, state),
    do: {:reply, {:error, :stale}, state}

  def handle_call({:begin_transfer, lease}, from, %{slot: %{lease: lease} = slot} = state)
      when slot.phase == :preparing and slot.started? and slot.transfer_waiter == nil do
    cond do
      slot.generator != nil -> {:noreply, %{state | slot: %{slot | transfer_waiter: from}}}
      slot.gen_exit == :normal -> {:reply, :ok, start_sending(state)}
      true -> {:reply, {:error, :stale}, state}
    end
  end

  def handle_call({:begin_transfer, _lease}, _from, state), do: {:reply, {:error, :stale}, state}

  def handle_call({:release, lease}, from, %{slot: %{lease: lease}} = state) do
    {:noreply, start_release(state, from)}
  end

  def handle_call({:release, _lease}, _from, state), do: {:reply, :ok, state}

  def handle_call(:status, _from, %{slot: nil} = state), do: {:reply, :free, state}
  def handle_call(:status, _from, %{slot: slot} = state), do: {:reply, slot.phase, state}

  @impl true
  # O dono morreu (conexão caída, prazo de transferência, `kill`): libera tudo.
  def handle_info({:DOWN, ref, :process, _pid, _reason}, %{slot: %{owner_mon: ref}} = state) do
    {:noreply, start_release(state, nil)}
  end

  # O gerador terminou.
  def handle_info({:DOWN, ref, :process, _pid, reason}, %{slot: %{gen_mon: ref} = slot} = state) do
    state = %{state | slot: %{slot | generator: nil, gen_mon: nil, gen_exit: reason}}

    cond do
      slot.phase == :releasing ->
        {:noreply, finish_release(state)}

      slot.transfer_waiter != nil and reason == :normal ->
        GenServer.reply(slot.transfer_waiter, :ok)
        {:noreply, start_sending(state)}

      slot.transfer_waiter != nil ->
        GenServer.reply(slot.transfer_waiter, {:error, :stale})
        {:noreply, %{state | slot: %{state.slot | transfer_waiter: nil}}}

      true ->
        {:noreply, state}
    end
  end

  # Prazo de transferência vencido: interrompe o transporte matando o dono (o `DOWN` libera).
  def handle_info(
        {:transfer_deadline, lease},
        %{slot: %{lease: lease, phase: :sending} = slot} = state
      ) do
    Logger.warning("exportação: prazo de transferência vencido; conexão interrompida")
    Process.exit(slot.owner, :kill)
    {:noreply, state}
  end

  def handle_info(_message, state), do: {:noreply, state}

  # Logo depois de um reinício, o supervisor de tarefas sobe depois do coordenador
  # (`rest_for_one`): um pedido que chegue nesse intervalo recebe `:error` (503 para quem pediu),
  # em vez de derrubar o coordenador.
  defp start_task(fun) do
    case Task.Supervisor.start_child(@tasks, fun, restart: :temporary) do
      {:ok, pid} -> {:ok, pid}
      {:error, reason} -> start_failed(reason)
    end
  catch
    :exit, reason -> start_failed(reason)
  end

  defp start_failed(reason) do
    Logger.error("exportação: o gerador não iniciou: #{inspect(reason)}")
    :error
  end

  # Envio autorizado: a fase muda aqui, na mesma mensagem que confere a lease, e o prazo de
  # transferência começa a correr.
  defp start_sending(%{slot: slot} = state) do
    timer = Process.send_after(self(), {:transfer_deadline, slot.lease}, transfer_timeout())
    %{state | slot: %{slot | phase: :sending, transfer_waiter: nil, timer: timer}}
  end

  ## Liberação

  defp start_release(%{slot: slot} = state, from) do
    waiters = if from, do: [from | slot.release_waiters], else: slot.release_waiters

    if slot.transfer_waiter, do: GenServer.reply(slot.transfer_waiter, {:error, :stale})
    if slot.timer, do: Process.cancel_timer(slot.timer)

    slot = %{slot | phase: :releasing, release_waiters: waiters, transfer_waiter: nil, timer: nil}

    if slot.generator do
      Process.exit(slot.generator, :kill)
      %{state | slot: slot}
    else
      finish_release(%{state | slot: slot})
    end
  end

  # O gerador já terminou: apaga o arquivo e libera a vaga.
  defp finish_release(%{slot: slot} = state) do
    Process.demonitor(slot.owner_mon, [:flush])
    remove(slot.path)
    Enum.each(slot.release_waiters, &GenServer.reply(&1, :ok))
    %{state | slot: nil}
  end

  defp remove(path) do
    case File.rm(path) do
      :ok ->
        :ok

      {:error, :enoent} ->
        :ok

      {:error, reason} ->
        Logger.error("exportação: não foi possível apagar o arquivo: #{inspect(reason)}")
    end
  end

  ## Subida

  # Donos de antes de um reinício do coordenador: nenhum pode seguir transferindo fora da vaga.
  defp stop_previous_owners do
    for {pid, _value} <- Registry.lookup(@owners, :owner), pid != self() do
      ref = Process.monitor(pid)
      Process.exit(pid, :kill)

      receive do
        {:DOWN, ^ref, :process, ^pid, _reason} -> :ok
      end
    end

    :ok
  end

  defp prepare_dir(dir) do
    with :ok <- File.mkdir_p(dir),
         :ok <- File.chmod(dir, 0o700),
         {:ok, names} <- File.ls(dir) do
      for name <- names, Spool.export_file?(name), do: remove(Path.join(dir, name))
      :ok
    else
      {:error, reason} ->
        # A exportação responde 503 até o diretório ficar utilizável; o resto do app segue.
        Logger.error("exportação: diretório indisponível: #{inspect(reason)}")
    end
  end

  defp transfer_timeout, do: Export.config(:transfer_timeout_ms)
end
