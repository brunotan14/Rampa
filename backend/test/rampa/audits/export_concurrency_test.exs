defmodule Rampa.Audits.ExportConcurrencyTest do
  @moduledoc """
  RF-RA016 (`specs/005-exportar-json`, T010): leitura consistente, vaga única, prazos, falhas e
  limpeza da exportação, com conexões reais (`Rampa.ExportCase`) e processos de verdade.

  Os marcos da geração são observados pelo `:probe` da configuração: o gerador avisa o teste
  (`{:probe, evento, pid}`) e, quando o teste pede, para até receber `:continue`.
  """

  use Rampa.ExportCase, async: false

  @moduletag :capture_log

  import Ecto.Query
  import Mox

  alias Rampa.Audits
  alias Rampa.Audits.{Audit, Export, ExportSchema}
  alias Rampa.Audits.Export.{Coordinator, Df, DiskMock, Spool}

  @projector RampaWeb.ExportJSON
  @expired ~U[2000-01-01 00:00:00Z]
  @purge_now ~U[2000-06-01 12:00:00Z]

  setup :set_mox_global
  setup :verify_on_exit!

  defp seed(name, findings \\ 3, extra \\ %{}) do
    audit =
      audit_fixture(
        Map.merge(
          %{start_url: export_url(name), status: :completed, score: 90},
          extra
        )
      )

    page = page_fixture(%{audit: audit, url: export_url(name), status: :done, passed_rules: []})

    ids =
      for i <- 1..findings//1 do
        finding_fixture(page, %{selector: "#n#{i}"}).id
      end

    %{audit: audit, page: page, finding_ids: ids}
  end

  # O gerador para no evento escolhido e avisa o teste.
  defp block_at(event) do
    test = self()

    put_export_config(
      probe: fn
        ^event = reached ->
          send(test, {:probe, reached, self()})

          receive do
            :continue -> :ok
          end

        _other ->
          :ok
      end
    )
  end

  defp read_body, do: fn %{path: path} -> File.read!(path) end

  defp start_export(audit_id) do
    Task.async(fn -> Export.run(audit_id, @projector, read_body()) end)
  end

  describe "leitura consistente (REPEATABLE READ READ ONLY)" do
    test "retenção que apaga a auditoria durante a geração: o documento sai inteiro, do instante da primeira leitura" do
      data = seed("retencao", 5, %{expires_at: @expired})
      block_at({:snapshot, data.audit.id})

      task = start_export(data.audit.id)
      assert_receive {:probe, {:snapshot, _}, generator}, 5_000

      # Outra conexão apaga a auditoria (com páginas e achados) e confirma.
      assert %{deleted: deleted} = Audits.purge_expired(now: @purge_now)
      assert deleted >= 1
      refute Repo.exists?(from a in Audit, where: a.id == ^data.audit.id)

      send(generator, :continue)
      assert {:ok, body} = Task.await(task, 10_000)

      doc = Jason.decode!(body)
      assert ExportSchema.validate(doc) == :ok
      assert doc["audit"]["id"] == data.audit.id
      assert Enum.map(doc["findings"], & &1["id"]) |> Enum.sort() == Enum.sort(data.finding_ids)
      assert [%{"id" => page_id}] = doc["pages"]
      assert page_id == data.page.id
      assert_released()
    end

    test "achado gravado durante a geração não entra: o documento é de um instante só" do
      data = seed("instante", 2)
      block_at({:snapshot, data.audit.id})

      task = start_export(data.audit.id)
      assert_receive {:probe, {:snapshot, _}, generator}, 5_000

      late = finding_fixture(data.page, %{rule_id: "gravado-depois"})

      send(generator, :continue)
      assert {:ok, body} = Task.await(task, 10_000)

      doc = Jason.decode!(body)
      assert length(doc["findings"]) == 2
      refute body =~ late.id
      refute body =~ "gravado-depois"
      assert doc["audit"]["totals_by_severity"]["critical"] == 2
    end

    test "apagada antes da exportação: 404, sem arquivo" do
      data = seed("antes", 1, %{expires_at: @expired})
      Audits.purge_expired(now: @purge_now)

      assert Export.run(data.audit.id, @projector, read_body()) == {:error, :audit_not_found}
      assert_released()
    end
  end

  describe "vaga única por instância" do
    test "outra exportação durante a preparação: export_unavailable; depois, de novo livre" do
      first = seed("primeira")
      second = seed("segunda")
      block_at({:snapshot, first.audit.id})

      task = start_export(first.audit.id)
      assert_receive {:probe, _, generator}, 5_000
      assert Coordinator.status() == :preparing

      assert Export.run(second.audit.id, @projector, read_body()) == {:error, :export_unavailable}

      send(generator, :continue)
      assert {:ok, _body} = Task.await(task, 10_000)
      assert_released()

      assert {:ok, _body} = Export.run(second.audit.id, @projector, read_body())
    end

    test "outra exportação durante a transferência também espera: a vaga vale até o fim do envio" do
      first = seed("envio")
      second = seed("envio-2")
      test = self()

      task =
        Task.async(fn ->
          Export.run(first.audit.id, @projector, fn %{path: path} ->
            send(test, {:sending, self()})

            receive do
              :continue -> File.read!(path)
            end
          end)
        end)

      assert_receive {:sending, owner}, 5_000
      assert Coordinator.status() == :sending
      assert Export.run(second.audit.id, @projector, read_body()) == {:error, :export_unavailable}

      send(owner, :continue)
      assert {:ok, _} = Task.await(task, 10_000)
      assert_released()
    end

    # RF-RA016, lacuna (a) da auditoria de concorrência de 19/12/2026: duas solicitações
    # realmente simultâneas na vaga livre produzem exatamente uma admissão e exatamente um
    # `export_unavailable` (sem 404 indevido, sem fila escondida), um só arquivo e vaga livre.
    test "duas solicitações simultâneas na vaga livre: exatamente uma admissão e um export_unavailable" do
      data = seed("simultaneas")
      test = self()

      tasks =
        for n <- 1..2 do
          Task.async(fn ->
            # Barreira: as duas só chamam `Export.run/3` depois que o teste libera as duas.
            send(test, {:ready, n, self()})

            receive do
              :go -> :ok
            end

            result =
              Export.run(data.audit.id, @projector, fn %{path: path} ->
                send(test, {:sending, n, self()})

                receive do
                  :continue -> File.read!(path)
                end
              end)

            send(test, {:result, n, result})
            result
          end)
        end

      pids =
        for n <- 1..2 do
          assert_receive {:ready, ^n, pid}, 5_000
          pid
        end

      Enum.each(pids, &send(&1, :go))

      # A admitida entra na transferência e segura a vaga; a outra recebe 503 na hora.
      assert_receive {:sending, winner, owner}, 5_000
      loser = 3 - winner
      assert_receive {:result, ^loser, {:error, :export_unavailable}}, 5_000

      assert Coordinator.status() == :sending
      assert [_one] = export_files()
      refute_receive {:sending, ^loser, _}, 100
      refute_received {:result, ^winner, _}

      send(owner, :continue)
      assert_receive {:result, ^winner, {:ok, body}}, 10_000
      assert ExportSchema.validate(Jason.decode!(body)) == :ok

      Enum.each(tasks, &Task.await(&1, 10_000))
      refute_received {:result, _, _}
      assert_released()
    end
  end

  describe "prazos, falhas e limpeza" do
    test "preparação acima do prazo: o gerador é encerrado e aguardado, o arquivo some e a resposta é 503" do
      data = seed("prazo")
      put_export_config(prepare_timeout_ms: 200)
      block_at({:snapshot, data.audit.id})

      task = start_export(data.audit.id)
      assert_receive {:probe, _, generator}, 5_000
      ref = Process.monitor(generator)
      assert [_file] = export_files()

      assert Task.await(task, 10_000) == {:error, :export_unavailable}
      # Quando a resposta sai, o gerador já terminou e a vaga já está livre.
      assert_received {:DOWN, ^ref, :process, ^generator, :killed}
      assert Coordinator.status() == :free
      assert export_files() == []

      put_export_config(prepare_timeout_ms: 60_000, probe: nil)
      assert {:ok, _} = Export.run(data.audit.id, @projector, read_body())
    end

    test "dono morto no meio da preparação: gerador encerrado, arquivo apagado, vaga livre" do
      data = seed("dono-morto")
      block_at({:snapshot, data.audit.id})

      owner = spawn(fn -> Export.run(data.audit.id, @projector, read_body()) end)
      assert_receive {:probe, _, generator}, 5_000
      ref = Process.monitor(generator)

      Process.exit(owner, :kill)

      assert_receive {:DOWN, ^ref, :process, ^generator, :killed}, 5_000
      assert_released()
    end

    test "dono morto durante o envio: arquivo apagado e vaga livre" do
      data = seed("dono-morto-envio")
      test = self()

      owner =
        spawn(fn ->
          Export.run(data.audit.id, @projector, fn _transfer ->
            send(test, :sending)
            Process.sleep(:infinity)
          end)
        end)

      assert_receive :sending, 5_000
      assert [_file] = export_files()
      Process.exit(owner, :kill)
      assert_released()
    end

    test "prazo de transferência vencido: o coordenador interrompe o dono e libera tudo" do
      data = seed("transferencia")
      put_export_config(transfer_timeout_ms: 200)
      test = self()

      owner =
        spawn(fn ->
          Export.run(data.audit.id, @projector, fn _transfer ->
            send(test, :sending)
            Process.sleep(:infinity)
          end)
        end)

      ref = Process.monitor(owner)
      assert_receive :sending, 5_000
      assert_receive {:DOWN, ^ref, :process, ^owner, :killed}, 5_000
      assert_released()
    end

    test "gerador que cai: internal_error, sem arquivo" do
      data = seed("gerador-cai")

      put_export_config(
        probe: fn
          {:snapshot, _} -> raise "falha simulada"
          _ -> :ok
        end
      )

      ExUnit.CaptureLog.capture_log(fn ->
        assert Export.run(data.audit.id, @projector, read_body()) == {:error, :internal_error}
      end)

      assert_released()
    end

    test "exceção no envio: a vaga e o arquivo são liberados" do
      data = seed("envio-falha")

      assert_raise RuntimeError, fn ->
        Export.run(data.audit.id, @projector, fn _ -> raise "conexão caída" end)
      end

      assert_released()
    end
  end

  describe "espaço em disco" do
    setup do
      put_export_config(disk: DiskMock, reserve_bytes: 1_000, batch_size: 2)
      :ok
    end

    test "sem a reserva livre antes de começar: export_unavailable antes de ler qualquer coisa" do
      data = seed("sem-espaco")
      expect(DiskMock, :free_bytes, fn _dir -> {:ok, 999} end)

      ExUnit.CaptureLog.capture_log(fn ->
        assert Export.run(data.audit.id, @projector, fn _ -> flunk("não envia") end) ==
                 {:error, :export_unavailable}
      end)

      assert_released()
    end

    test "falha ao consultar o espaço: indisponível, nunca espaço livre" do
      data = seed("df-falha")
      expect(DiskMock, :free_bytes, fn _dir -> {:error, :df_output} end)

      ExUnit.CaptureLog.capture_log(fn ->
        assert Export.run(data.audit.id, @projector, fn _ -> flunk("não envia") end) ==
                 {:error, :export_unavailable}
      end)

      assert_released()
    end

    test "o espaço acaba no meio: nada é entregue, nada sobra, e cada escrita foi conferida" do
      data = seed("acaba", 5)
      calls = :counters.new(1, [])

      # Abertura, cabeçalho e o primeiro lote cabem; o segundo lote não.
      stub(DiskMock, :free_bytes, fn _dir ->
        :counters.add(calls, 1, 1)
        if :counters.get(calls, 1) <= 3, do: {:ok, 10_000_000}, else: {:ok, 1_000}
      end)

      ExUnit.CaptureLog.capture_log(fn ->
        assert Export.run(data.audit.id, @projector, fn _ -> flunk("não envia") end) ==
                 {:error, :export_unavailable}
      end)

      assert :counters.get(calls, 1) == 4
      assert_released()
    end

    test "com espaço, uma consulta por escrita: abertura, cabeçalho, cada lote e o fim" do
      data = seed("conta", 5)
      calls = :counters.new(1, [])

      stub(DiskMock, :free_bytes, fn _dir ->
        :counters.add(calls, 1, 1)
        {:ok, 10_000_000}
      end)

      assert {:ok, _} = Export.run(data.audit.id, @projector, read_body())
      # 5 achados em lotes de 2 = 3 lotes; mais abertura, cabeçalho e fim.
      assert :counters.get(calls, 1) == 6
    end
  end

  describe "arquivo" do
    test "erro de escrita (como ENOSPC): export_unavailable" do
      File.mkdir_p!(export_dir())
      path = Spool.new_path(export_dir())
      File.write!(path, "")
      {:ok, io} = :file.open(path, [:read, :raw, :binary])

      spool = %Spool{
        io: io,
        path: path,
        dir: export_dir(),
        disk: Df,
        reserve: 0
      }

      ExUnit.CaptureLog.capture_log(fn ->
        assert Spool.write(spool, "x") == {:error, :export_unavailable}
      end)

      :file.close(io)
      File.rm!(path)
    end

    test "nunca reaproveita um arquivo que já existe" do
      File.mkdir_p!(export_dir())
      path = Spool.new_path(export_dir())
      File.write!(path, "antigo")

      ExUnit.CaptureLog.capture_log(fn ->
        assert Spool.open(path, disk: Df, reserve_bytes: 0) ==
                 {:error, :export_unavailable}
      end)

      assert File.read!(path) == "antigo"
      File.rm!(path)
    end

    test "df: lê a coluna disponível, em KiB" do
      output = """
      Filesystem     1024-blocks      Used Available Capacity Mounted on
      /dev/disk1s1     489620264 400000000  89620264      82% /
      """

      assert Df.parse(output) == {:ok, 89_620_264 * 1024}
      assert Df.parse("lixo") == {:error, :df_output}
      assert {:ok, free} = Df.free_bytes(System.tmp_dir!())
      assert free > 0
    end
  end

  describe "reinício do coordenador" do
    test "geradores e donos antigos encerrados, órfãos apagados, só depois volta a aceitar" do
      data = seed("reinicio")
      block_at({:snapshot, data.audit.id})

      owner = spawn(fn -> Export.run(data.audit.id, @projector, read_body()) end)
      assert_receive {:probe, _, generator}, 5_000
      gen_ref = Process.monitor(generator)
      owner_ref = Process.monitor(owner)

      # Um órfão de uma execução anterior e um arquivo que não é de exportação.
      File.write!(Spool.new_path(export_dir()), "órfão")
      other = Path.join(export_dir(), "nao-e-exportacao.txt")
      File.write!(other, "fica")

      old = Process.whereis(Coordinator)
      Process.exit(old, :kill)

      assert_receive {:DOWN, ^gen_ref, :process, ^generator, _}, 5_000
      # Corrida: o supervisor mata o gerador antes de o novo coordenador registrar o nome. O dono
      # então ou leva `:kill` de `stop_previous_owners`, ou termina sozinho (`:normal`) porque o
      # `release` virou no-op com o coordenador fora do ar. A invariante é "o dono foi encerrado",
      # não o motivo; por isso qualquer motivo do `:DOWN` vale.
      assert_receive {:DOWN, ^owner_ref, :process, ^owner, _reason}, 5_000
      eventually(fn -> Process.whereis(Coordinator) not in [nil, old] end)

      assert Coordinator.status() == :free
      assert export_files() == []
      assert File.read!(other) == "fica"
      File.rm!(other)

      put_export_config(probe: nil)
      assert {:ok, _} = Export.run(data.audit.id, @projector, read_body())
    end

    # RF-RA016, lacuna (b) da auditoria de concorrência de 19/12/2026: a queda do coordenador
    # com a transferência já iniciada (`phase == :sending`), não só na preparação. O dono antigo
    # é encerrado sem entregar corpo, os órfãos somem, a lease antiga é `:stale` e o novo
    # coordenador só volta a aceitar depois da limpeza.
    test "queda do coordenador com a transferência em andamento: dono encerrado, órfãos apagados, lease antiga :stale" do
      data = seed("reinicio-envio")
      test = self()

      owner =
        spawn(fn ->
          result =
            Export.run(data.audit.id, @projector, fn _transfer ->
              send(test, {:sending, self()})
              Process.sleep(:infinity)
              send(test, :delivered)
              :entregue
            end)

          send(test, {:owner_returned, result})
        end)

      assert_receive {:sending, ^owner}, 5_000
      owner_ref = Process.monitor(owner)

      old = Process.whereis(Coordinator)
      assert Coordinator.status() == :sending
      assert %{slot: %{phase: :sending, lease: old_lease}} = :sys.get_state(old)
      assert [_exportacao] = export_files()

      # Um segundo órfão e um arquivo que não é de exportação.
      File.write!(Spool.new_path(export_dir()), "órfão")
      other = Path.join(export_dir(), "nao-e-exportacao.txt")
      File.write!(other, "fica")
      assert length(export_files()) == 2

      Process.exit(old, :kill)

      assert_receive {:DOWN, ^owner_ref, :process, ^owner, :killed}, 5_000
      eventually(fn -> Process.whereis(Coordinator) not in [nil, old] end)

      # O dono antigo morreu no meio da transferência: nada foi entregue.
      refute_received :delivered
      refute_received {:owner_returned, _}

      # O novo coordenador só aceita depois da limpeza.
      assert Coordinator.status() == :free
      assert export_files() == []
      assert File.read!(other) == "fica"
      File.rm!(other)

      # A lease antiga nunca autoriza o envio.
      assert Coordinator.begin_transfer(old_lease) == {:error, :stale}
      assert Coordinator.release(old_lease) == :ok
      assert Coordinator.status() == :free

      assert {:ok, _} = Export.run(data.audit.id, @projector, read_body())
      assert_released()
    end

    test "lease que não é a atual nunca autoriza o envio" do
      assert Coordinator.begin_transfer(make_ref()) == {:error, :stale}
      assert Coordinator.start_generator(make_ref(), fn -> :ok end) == {:error, :stale}

      task =
        Task.async(fn ->
          {:ok, _} = Registry.register(Rampa.Audits.Export.Owners, :owner, nil)
          {:ok, lease} = Coordinator.acquire(Spool.new_path(export_dir()))
          {:ok, _pid} = Coordinator.start_generator(lease, fn -> :ok end)
          :ok = Coordinator.release(lease)
          Coordinator.begin_transfer(lease)
        end)

      assert Task.await(task) == {:error, :stale}
      assert_released()
    end

    test "gerador que não inicia (tarefas ainda subindo): 503, coordenador vivo, vaga livre" do
      data = seed("sem-tarefas")
      coordinator = Process.whereis(Coordinator)
      sup = Rampa.Audits.Export.Supervisor

      :ok = Supervisor.terminate_child(sup, Rampa.Audits.Export.Tasks)

      try do
        assert Export.run(data.audit.id, @projector, read_body()) ==
                 {:error, :export_unavailable}

        assert Process.whereis(Coordinator) == coordinator
        assert_released()
      after
        {:ok, _} = Supervisor.restart_child(sup, Rampa.Audits.Export.Tasks)
      end

      assert {:ok, _} = Export.run(data.audit.id, @projector, read_body())
    end
  end

  describe "export_files/0" do
    # RF-RA016, lacuna (c) da auditoria de concorrência de 19/12/2026: uma falha ao listar o
    # diretório não pode ser lida como "diretório limpo" pelas asserções de limpeza.
    test "falha ao listar o diretório levanta, em vez de devolver [] como se estivesse limpo" do
      assert export_files() == []
      assert list_export_files(export_dir()) == {:ok, []}

      missing =
        Path.join(System.tmp_dir!(), "rampa-sem-diretorio-#{System.unique_integer([:positive])}")

      assert list_export_files(missing) == {:error, :enoent}

      put_export_config(dir: missing)
      assert_raise RuntimeError, ~r/não foi possível listar/, fn -> export_files() end
      assert_raise RuntimeError, fn -> assert_released() end
    end
  end

  describe "isolamento do probe entre testes" do
    # Outro teste (outro arquivo) que termina enquanto este gerador ainda não chegou ao marco
    # restaura `config :rampa, :export` e apaga o probe global. O probe lido pelo dono, no começo
    # da exportação, tem de continuar valendo para o gerador.
    test "o probe chega ao gerador mesmo que a config global seja restaurada antes do marco" do
      data = seed("probe-isolado")
      test = self()

      # Segura o gerador antes do marco, na consulta de espaço.
      put_export_config(disk: DiskMock, reserve_bytes: 0)

      expect(DiskMock, :free_bytes, fn _dir ->
        send(test, {:gerador_parado, self()})

        receive do
          :seguir -> {:ok, 1_000_000_000_000}
        end
      end)

      stub(DiskMock, :free_bytes, fn _dir -> {:ok, 1_000_000_000_000} end)

      block_at({:snapshot, data.audit.id})
      export = start_export(data.audit.id)
      assert_receive {:gerador_parado, generator}, 5_000

      # O `on_exit` de outro teste: restaura a config original e apaga o probe.
      put_export_config(probe: nil)

      send(generator, :seguir)
      assert_receive {:probe, _, ^generator}, 5_000
      send(generator, :continue)
      assert {:ok, _} = Task.await(export, 10_000)
    end
  end
end
