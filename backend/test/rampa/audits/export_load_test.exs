defmodule Rampa.Audits.ExportLoadTest do
  @moduledoc """
  RF-RA016 (`specs/005-exportar-json`, T013): exportação de uma auditoria com 100 mil achados
  (25 páginas × 4.000), com campos grandes (HTML de 2 KB, diagnóstico longo, seletor longo) e
  caracteres que pedem escape no JSON. Mede tempo, disco e memória (pico do processo gerador e
  da VM, amostrados a cada 10 ms) e prova que a geração é limitada por lote: o gerador nunca
  segura mais que uma fração pequena do arquivo. Depois, a mesma exportação por HTTP, num
  Bandit de verdade: o corpo inteiro chega com o `Content-Length` do arquivo e a memória da VM
  não cresce com ele durante a transferência (`send_file`).

  Fora da execução padrão (`@moduletag :load`): `mix test --only load` (ou `make test-load`).
  Com `EXPORT_EVIDENCE_DIR`, grava as medidas em `<dir>/t013-carga.json`.
  """

  use Rampa.ExportCase, async: false

  alias Rampa.Audits.{Export, Finding}

  @moduletag :load
  @moduletag :capture_log
  @moduletag timeout: :timer.minutes(20)

  @pages 25
  @per_page 4_000
  @total @pages * @per_page
  @rules ~w(image-alt color-contrast regra-sem-traducao link-name label)
  @sources [:axe, :axe, :axe, :ai, :heuristic]
  @severities [:critical, :serious, :moderate, :minor]

  # Teto do pico do gerador (heap + binários que ele referencia): independe do tamanho da
  # auditoria; um lote de 250 achados codificado tem poucos MB.
  @generator_budget 64 * 1024 * 1024

  @snippet ~s(<p title="çã\\"\\n\\t\\u2028">é</p><img alt="\\\\x">)
           |> String.duplicate(60)
           |> Rampa.Audits.PageData.truncate_bytes(2048)

  @message String.duplicate(~s(Fix any of the following:\n  Element "x" has <b>no</b> alt\t), 30)
  @selector String.duplicate(~s(div[data-x="a\\"b"] > ), 10)

  test "100 mil achados com campos grandes: memória limitada por lote, arquivo completo" do
    audit = audit_fixture(%{start_url: export_url("carga"), status: :completed, score: 40})

    pages =
      for i <- 1..@pages do
        page_fixture(%{
          audit: audit,
          url: export_url("carga/#{i}"),
          status: :done,
          title: ~s(Página "#{i}" — çã),
          passed_rules: []
        })
      end

    {load_us, _} = :timer.tc(fn -> insert_findings(audit, pages) end)
    Repo.query!("ANALYZE findings")

    explain = explain_cursor(audit.id)

    test = self()

    put_export_config(
      probe: fn
        {:snapshot, _} -> send(test, {:generator, self()})
        {:batch, n} -> send(test, {:batch, n})
        _ -> :ok
      end
    )

    :erlang.garbage_collect()
    vm_before = :erlang.memory(:total)

    owner =
      Task.async(fn ->
        :timer.tc(fn ->
          Export.run(audit.id, RampaWeb.ExportJSON, fn %{path: path, size: size} ->
            %File.Stat{size: file_size} = File.stat!(path)
            {size, file_size, measure_file(path)}
          end)
        end)
      end)

    assert_receive {:generator, generator}, 60_000
    sampler = start_sampler(generator)

    {elapsed_us, result} = Task.await(owner, :timer.minutes(15))
    samples = stop_sampler(sampler)

    assert {:ok, {size, file_size, file_check}} = result
    assert size == file_size

    batches = drain_batches(0)

    evidence = %{
      findings: @total,
      pages: @pages,
      insert_ms: div(load_us, 1000),
      export_ms: div(elapsed_us, 1000),
      file_bytes: size,
      file_mib: Float.round(size / 1_048_576, 1),
      batches: batches,
      batch_size: Export.config(:batch_size),
      generator_peak_bytes: samples.generator_peak,
      generator_peak_mib: Float.round(samples.generator_peak / 1_048_576, 1),
      vm_before_mib: Float.round(vm_before / 1_048_576, 1),
      vm_peak_mib: Float.round(samples.vm_peak / 1_048_576, 1),
      vm_growth_mib: Float.round((samples.vm_peak - vm_before) / 1_048_576, 1),
      samples: samples.count,
      file_check: file_check,
      explain_cursor: explain
    }

    IO.puts(
      "\nexportação de #{@total} achados: " <>
        Jason.encode!(Map.delete(evidence, :explain_cursor), pretty: true)
    )

    IO.puts("EXPLAIN do cursor:\n" <> explain)
    write_evidence(evidence)

    # Arquivo completo: todos os achados, JSON fechado.
    assert file_check.findings == @total
    assert file_check.starts_with_schema_version
    assert file_check.ends_with_catalogs

    # Um lote de cada vez: 400 lotes de 250.
    assert batches == div(@total, 250)

    # Memória limitada pelo lote, não pela auditoria.
    assert samples.count > 10
    assert samples.generator_peak < @generator_budget
    assert samples.generator_peak < div(size, 4)
    assert samples.vm_peak - vm_before < size

    # O cursor usa o índice `(audit_id, inserted_at, id)`, sem ordenar a tabela.
    assert explain =~ "findings_audit_id_inserted_at_id_index"
    refute explain =~ "Sort"

    assert_released()

    # A mesma exportação por HTTP: preparação e transferência, com a memória da VM amostrada.
    put_export_config(probe: nil)
    http = http_transfer(audit.id)
    IO.puts("exportação por HTTP: " <> Jason.encode!(http, pretty: true))
    write_evidence(Map.put(evidence, :http, http))

    assert http.status == 200
    assert http.body_bytes == http.content_length
    assert http.content_length == size
    assert http.content_encoding == nil
    assert http.vm_growth_bytes < div(size, 4)

    assert_released()
  end

  defp http_transfer(audit_id) do
    server =
      start_supervised!(
        {Bandit,
         plug: RampaWeb.Endpoint, scheme: :http, ip: :loopback, port: 0, startup_log: false}
      )

    {:ok, {_ip, port}} = ThousandIsland.listener_info(server)

    {:ok, socket} =
      :gen_tcp.connect({127, 0, 0, 1}, port, [:binary, active: false, packet: :raw])

    :erlang.garbage_collect()
    vm_before = :erlang.memory(:total)
    sampler = spawn_link(fn -> sample_vm(0, 0) end)

    :ok =
      :gen_tcp.send(
        socket,
        "GET /api/audits/#{audit_id}/export.json HTTP/1.1\r\nhost: localhost\r\n" <>
          "accept-encoding: gzip, br\r\nconnection: close\r\n\r\n"
      )

    {elapsed_us, {head, body_bytes}} = :timer.tc(fn -> read_response(socket, "", nil) end)
    {vm_peak, count} = stop_vm_sampler(sampler)
    {status, headers} = parse_head(head)

    %{
      status: status,
      content_length: String.to_integer(headers["content-length"] || "-1"),
      content_encoding: headers["content-encoding"],
      cache_control: headers["cache-control"],
      body_bytes: body_bytes,
      total_ms: div(elapsed_us, 1000),
      vm_before_mib: Float.round(vm_before / 1_048_576, 1),
      vm_peak_mib: Float.round(vm_peak / 1_048_576, 1),
      vm_growth_bytes: max(vm_peak - vm_before, 0),
      vm_growth_mib: Float.round(max(vm_peak - vm_before, 0) / 1_048_576, 1),
      samples: count
    }
  end

  # Lê a resposta sem guardar o corpo: só o cabeçalho e a contagem de bytes.
  defp read_response(socket, head, nil) do
    case :gen_tcp.recv(socket, 0, 60_000) do
      {:ok, data} ->
        acc = head <> data

        case String.split(acc, "\r\n\r\n", parts: 2) do
          [head, body] -> read_response(socket, head, byte_size(body))
          [_incomplete] -> read_response(socket, acc, nil)
        end

      {:error, :closed} ->
        {head, 0}
    end
  end

  defp read_response(socket, head, count) do
    case :gen_tcp.recv(socket, 0, 60_000) do
      {:ok, data} -> read_response(socket, head, count + byte_size(data))
      {:error, :closed} -> {head, count}
    end
  end

  defp parse_head(head) do
    [status_line | lines] = String.split(head, "\r\n")
    [_http, status | _] = String.split(status_line, " ")

    headers =
      for line <- lines, into: %{} do
        [name, value] = String.split(line, ":", parts: 2)
        {String.downcase(name), String.trim(value)}
      end

    {String.to_integer(status), headers}
  end

  defp sample_vm(peak, count) do
    receive do
      {:stop, from} -> send(from, {:vm_samples, peak, count})
    after
      10 -> sample_vm(max(peak, :erlang.memory(:total)), count + 1)
    end
  end

  defp stop_vm_sampler(pid) do
    send(pid, {:stop, self()})

    receive do
      {:vm_samples, peak, count} -> {peak, count}
    end
  end

  defp insert_findings(audit, pages) do
    now = DateTime.utc_now()

    for {page, p} <- Enum.with_index(pages), chunk <- Enum.chunk_every(1..@per_page, 2_000) do
      rows =
        for i <- chunk do
          n = p * @per_page + i
          source = Enum.at(@sources, rem(n, length(@sources)))

          %{
            id: Ecto.UUID.generate(),
            page_id: page.id,
            audit_id: audit.id,
            source: source,
            rule_id: Enum.at(@rules, rem(n, length(@rules))),
            wcag_criteria: ["1.1.1", "1.4.3", "4.1.1"],
            severity: Enum.at(@severities, rem(n, 4)),
            needs_review: source != :axe or rem(n, 7) == 0,
            confidence: if(source == :axe, do: nil, else: 0.5),
            selector: @selector <> "#n#{n}",
            html_snippet: @snippet,
            message: @message,
            who_is_affected: if(source == :ai, do: ~s(Quem usa "leitor"\nde tela)),
            raw: %{"help" => "Images must have alternative text", "nodes_total" => 25},
            inserted_at: DateTime.add(now, n, :microsecond),
            updated_at: now
          }
        end

      Repo.insert_all(Finding, rows)
    end
  end

  defp explain_cursor(audit_id) do
    {:ok, uuid} = Ecto.UUID.dump(audit_id)

    %{rows: rows} =
      Repo.query!(
        "EXPLAIN SELECT * FROM findings WHERE audit_id = $1 ORDER BY inserted_at, id",
        [uuid]
      )

    Enum.map_join(rows, "\n", &hd/1)
  end

  @display ~s("display":)

  # Confere o arquivo sem carregá-lo: lê em blocos de 1 MiB e conta os achados pelo `display`
  # (só os achados têm `display` nesta massa: as páginas não têm regras aprovadas). Os últimos
  # bytes de cada bloco (menos que o padrão) passam para o seguinte: nada é contado duas vezes
  # nem perdido na emenda.
  defp measure_file(path) do
    carry_size = byte_size(@display) - 1

    {count, head, tail} =
      path
      |> File.stream!(1_048_576)
      |> Enum.reduce({0, nil, ""}, fn chunk, {count, head, carry} ->
        window = carry <> chunk
        count = count + length(:binary.matches(window, @display))
        keep = min(carry_size, byte_size(window))
        {count, head || chunk, binary_part(window, byte_size(window) - keep, keep)}
      end)

    last = path |> File.stream!(4_096) |> Enum.take(-2) |> IO.iodata_to_binary()

    %{
      findings: count,
      starts_with_schema_version: String.starts_with?(head, ~s({"schema_version":"1")),
      ends_with_catalogs:
        String.ends_with?(last, "}}}") and String.contains?(last, ~s("catalogs")),
      carry_bytes: byte_size(tail)
    }
  end

  defp start_sampler(generator) do
    test = self()

    spawn_link(fn -> sample(generator, test, %{generator_peak: 0, vm_peak: 0, count: 0}) end)
  end

  defp sample(generator, test, acc) do
    receive do
      :stop -> send(test, {:samples, acc})
    after
      10 ->
        acc =
          case generator_memory(generator) do
            nil ->
              acc

            bytes ->
              %{
                acc
                | generator_peak: max(acc.generator_peak, bytes),
                  vm_peak: max(acc.vm_peak, :erlang.memory(:total)),
                  count: acc.count + 1
              }
          end

        sample(generator, test, acc)
    end
  end

  # Heap e pilha do gerador mais os binários grandes (fora do heap) que ele referencia.
  defp generator_memory(pid) do
    case Process.info(pid, [:memory, :binary]) do
      [memory: memory, binary: binaries] ->
        memory + Enum.reduce(binaries, 0, fn {_id, size, _refs}, sum -> sum + size end)

      nil ->
        nil
    end
  end

  defp stop_sampler(pid) do
    send(pid, :stop)

    receive do
      {:samples, samples} -> samples
    end
  end

  defp drain_batches(last) do
    receive do
      {:batch, n} -> drain_batches(max(n, last))
    after
      0 -> last
    end
  end

  defp write_evidence(evidence) do
    case System.get_env("EXPORT_EVIDENCE_DIR") do
      nil ->
        :ok

      dir ->
        File.mkdir_p!(dir)
        File.write!(Path.join(dir, "t013-carga.json"), Jason.encode!(evidence, pretty: true))
    end
  end
end
