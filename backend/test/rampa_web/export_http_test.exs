defmodule RampaWeb.ExportHTTPTest do
  @moduledoc """
  RF-RA016 (`specs/005-exportar-json`, T010) com um servidor Bandit de verdade e um cliente TCP
  cru: o que o navegador vê nos prazos, nas falhas e no reinício. O `Content-Length` e o envio
  do arquivo são do Bandit; o corpo incompleto (transferência interrompida) só aparece assim.
  """

  use Rampa.ExportCase, async: false

  alias Rampa.Audits.Export.Coordinator
  alias Rampa.Audits.ExportSchema

  @moduletag :capture_log

  setup do
    server =
      start_supervised!(
        {Bandit,
         plug: RampaWeb.Endpoint, scheme: :http, ip: :loopback, port: 0, startup_log: false}
      )

    {:ok, {_ip, port}} = ThousandIsland.listener_info(server)
    %{port: port}
  end

  defp seed(name, findings, snippet \\ "<img>") do
    audit = audit_fixture(%{start_url: export_url(name), status: :completed, score: 50})
    page = page_fixture(%{audit: audit, url: export_url(name), status: :done, passed_rules: []})
    now = DateTime.utc_now()

    rows =
      for i <- 1..findings//1 do
        %{
          id: Ecto.UUID.generate(),
          page_id: page.id,
          audit_id: audit.id,
          source: :axe,
          rule_id: "image-alt",
          wcag_criteria: ["1.1.1"],
          severity: :critical,
          needs_review: false,
          selector: "#n#{i}",
          html_snippet: snippet,
          message: "Mensagem",
          raw: %{"help" => "Images"},
          inserted_at: DateTime.add(now, i, :microsecond),
          updated_at: now
        }
      end

    rows |> Enum.chunk_every(1_000) |> Enum.each(&Repo.insert_all(Rampa.Audits.Finding, &1))
    audit
  end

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

  defp connect(port, path, opts \\ []) do
    {:ok, socket} =
      :gen_tcp.connect({127, 0, 0, 1}, port, [:binary, active: false, packet: :raw] ++ opts)

    :ok =
      :gen_tcp.send(
        socket,
        "GET #{path} HTTP/1.1\r\nhost: localhost\r\naccept-encoding: gzip, br\r\n" <>
          "connection: close\r\n\r\n"
      )

    socket
  end

  # Lê até o servidor fechar a conexão (ou `timeout` sem dados).
  defp read_all(socket, acc \\ "", timeout \\ 15_000) do
    case :gen_tcp.recv(socket, 0, timeout) do
      {:ok, data} -> read_all(socket, acc <> data, timeout)
      {:error, :closed} -> acc
      {:error, reason} -> flunk("leitura parou: #{inspect(reason)}, #{byte_size(acc)} bytes")
    end
  end

  # Lê só o cabeçalho (e o que vier junto).
  defp read_head(socket, acc \\ "") do
    if String.contains?(acc, "\r\n\r\n") do
      acc
    else
      {:ok, data} = :gen_tcp.recv(socket, 0, 15_000)
      read_head(socket, acc <> data)
    end
  end

  defp parse(raw) do
    [head, body] = String.split(raw, "\r\n\r\n", parts: 2)
    [status_line | lines] = String.split(head, "\r\n")
    [_http, status | _] = String.split(status_line, " ")

    headers =
      for line <- lines, into: %{} do
        [name, value] = String.split(line, ":", parts: 2)
        {String.downcase(name), String.trim(value)}
      end

    {String.to_integer(status), headers, body}
  end

  test "CA1.1, CA2.1: 200 com Content-Length do arquivo inteiro, sem compressão nem transformação",
       %{port: port} do
    audit = seed("http-ok", 300)

    raw = port |> connect("/api/audits/#{audit.id}/export.json") |> read_all()
    {200, headers, body} = parse(raw)

    assert headers["content-type"] =~ ~r{^application/json}
    assert String.to_integer(headers["content-length"]) == byte_size(body)

    assert headers["content-disposition"] ==
             ~s(attachment; filename="rampa-auditoria-#{audit.id}.json")

    assert headers["cache-control"] == "no-store, no-transform"
    refute Map.has_key?(headers, "content-encoding")

    doc = Jason.decode!(body)
    assert ExportSchema.validate(doc) == :ok
    assert length(doc["findings"]) == 300
    assert_released()
  end

  test "preparação acima do prazo: 503 pela conexão ainda aberta, sem anexo", %{port: port} do
    audit = seed("http-prazo", 3)
    put_export_config(prepare_timeout_ms: 300)
    block_at({:snapshot, audit.id})

    socket = connect(port, "/api/audits/#{audit.id}/export.json")
    assert_receive {:probe, _, generator}, 5_000
    ref = Process.monitor(generator)

    {503, headers, body} = socket |> read_all() |> parse()

    # O erro pode sair comprimido (o Bandit comprime respostas comuns); o 200 nunca sai.
    body = if headers["content-encoding"] == "gzip", do: :zlib.gunzip(body), else: body
    assert %{"error" => %{"code" => "export_unavailable"}} = Jason.decode!(body)
    refute Map.has_key?(headers, "content-disposition")
    assert_received {:DOWN, ^ref, :process, ^generator, :killed}
    assert_released()
  end

  test "transferência acima do prazo: o transporte é interrompido e o corpo fica menor que o Content-Length",
       %{port: port} do
    # ~10 MB: maior que os buffers do socket nas duas pontas.
    audit = seed("http-lento", 5_000, String.duplicate("<i>", 682))
    put_export_config(transfer_timeout_ms: 500)

    socket = connect(port, "/api/audits/#{audit.id}/export.json", recbuf: 4_096)
    head = read_head(socket)
    {200, headers, _partial} = parse(head)
    length = String.to_integer(headers["content-length"])
    assert length > 5_000_000

    # O cliente para de ler; o coordenador interrompe o envio no prazo.
    eventually(fn -> Coordinator.status() == :free end, 10_000)

    {_status, _headers, body} = parse(head <> read_all(socket, "", 5_000))
    assert byte_size(body) < length
    assert_released()
  end

  test "cliente que desconecta durante a preparação: vaga e arquivo liberados", %{port: port} do
    audit = seed("http-desconecta", 3)
    block_at({:snapshot, audit.id})

    socket = connect(port, "/api/audits/#{audit.id}/export.json")
    assert_receive {:probe, _, generator}, 5_000
    :ok = :gen_tcp.close(socket)

    send(generator, :continue)
    assert_released()
  end

  test "processo HTTP morto no meio da preparação: gerador encerrado, conexão fechada, nada sobra",
       %{port: port} do
    audit = seed("http-morto", 3)
    block_at({:snapshot, audit.id})

    socket = connect(port, "/api/audits/#{audit.id}/export.json")
    assert_receive {:probe, _, generator}, 5_000
    ref = Process.monitor(generator)

    assert [{owner, _}] = Registry.lookup(Rampa.Audits.Export.Owners, :owner)
    Process.exit(owner, :kill)

    assert_receive {:DOWN, ^ref, :process, ^generator, :killed}, 5_000
    assert read_all(socket) == ""
    assert_released()
  end

  test "reinício do coordenador no meio: conexão antiga encerrada, a seguinte funciona", %{
    port: port
  } do
    audit = seed("http-reinicio", 3)
    block_at({:snapshot, audit.id})

    socket = connect(port, "/api/audits/#{audit.id}/export.json")
    assert_receive {:probe, _, _generator}, 5_000

    old = Process.whereis(Coordinator)
    Process.exit(old, :kill)

    # O dono antigo nunca envia 200: a conexão fecha sem resposta.
    assert read_all(socket) == ""
    eventually(fn -> Process.whereis(Coordinator) not in [nil, old] end)
    assert_released()

    put_export_config(probe: nil)

    {200, _headers, body} =
      port |> connect("/api/audits/#{audit.id}/export.json") |> read_all() |> parse()

    assert ExportSchema.validate(Jason.decode!(body)) == :ok
  end
end
