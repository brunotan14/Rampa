defmodule RampaWeb.ExportControllerTest do
  @moduledoc """
  Rotas da exportação em JSON (RF-RA016, `specs/005-exportar-json`, T006): o anexo com nome,
  cabeçalhos e tamanho, os erros do contrato no envelope da API e o schema publicado. A
  exportação roda com conexões reais (`Rampa.ExportCase`): a transação `REPEATABLE READ` não
  cabe no sandbox.
  """

  use Rampa.ExportCase, async: false
  use RampaWeb, :verified_routes

  import OpenApiSpex.TestAssertions
  import Phoenix.ConnTest
  import Plug.Conn

  alias Rampa.Audits.Export.{Coordinator, Spool}
  alias Rampa.Audits.ExportSchema
  alias RampaWeb.Plugs.ApiHeaders

  @endpoint RampaWeb.Endpoint
  @moduletag :capture_log

  defp seed do
    audit =
      audit_fixture(%{
        start_url: export_url(),
        status: :completed,
        score: 80,
        requester_ip_hash: "hash-privado",
        idempotency_key: "chave-privada"
      })

    page =
      page_fixture(%{
        audit: audit,
        url: export_url(),
        status: :done,
        passed_rules: [
          %{
            "rule_id" => "html-has-lang",
            "wcag_criteria" => ["3.1.1"],
            "help" => "Lang",
            "nodes_total" => 1
          }
        ]
      })

    failed =
      page_fixture(%{
        audit: audit,
        url: export_url("falha"),
        status: :failed,
        error: "timeout",
        inserted_at: DateTime.add(DateTime.utc_now(:second), 1)
      })

    axe =
      finding_fixture(page, %{
        raw: %{
          "help" => "Images",
          "helpUrl" => "https://dequeuniversity.com/x",
          "nodes_total" => 4
        }
      })

    ai =
      finding_fixture(page, %{
        source: :ai,
        needs_review: true,
        confidence: 0.4,
        rule_id: "rampa-alt",
        ai_model: "m"
      })

    %{audit: audit, pages: [page, failed], findings: [axe, ai]}
  end

  describe "GET /api/audits/:id/export.json" do
    test "CA1.1, CA2.1: 200 com o anexo completo, nome canônico e cabeçalhos do contrato" do
      %{audit: audit} = seed()

      conn =
        build_conn()
        |> put_req_header("accept-encoding", "gzip, br")
        |> get(~p"/api/audits/#{audit.id}/export.json")

      assert conn.status == 200
      assert [content_type] = get_resp_header(conn, "content-type")
      assert content_type =~ ~r{^application/json}

      assert get_resp_header(conn, "content-disposition") == [
               ~s(attachment; filename="rampa-auditoria-#{audit.id}.json")
             ]

      assert get_resp_header(conn, "cache-control") == ["no-store, no-transform"]
      assert get_resp_header(conn, "content-encoding") == []

      for {name, value} <- ApiHeaders.headers(), name != "cache-control" do
        assert get_resp_header(conn, name) == [value], name
      end

      doc = Jason.decode!(conn.resp_body)
      assert ExportSchema.validate(doc) == :ok
      assert doc["audit"]["id"] == audit.id
      assert_operation_response(conn, "exportAudit")

      assert Coordinator.status() == :free
      assert export_files() == []
    end

    test "CA2.5 e paridade: os campos são os mesmos das respostas da API, mais a apresentação" do
      %{audit: audit, pages: pages, findings: findings} = seed()

      doc = build_conn() |> get(~p"/api/audits/#{audit.id}/export.json") |> json_response(200)

      assert doc["audit"] ==
               build_conn() |> get(~p"/api/audits/#{audit.id}") |> json_response(200)

      for {exported, page} <- Enum.zip(doc["pages"], pages) do
        api =
          build_conn() |> get(~p"/api/audits/#{audit.id}/pages/#{page.id}") |> json_response(200)

        without_display =
          Map.update!(exported, "passed_rules", fn
            nil -> nil
            rules -> Enum.map(rules, &Map.delete(&1, "display"))
          end)

        assert without_display == api
      end

      for {exported, finding} <- Enum.zip(doc["findings"], findings) do
        api =
          build_conn()
          |> get(~p"/api/audits/#{audit.id}/findings/#{finding.id}")
          |> json_response(200)
          |> Map.drop(~w(audit_id page occurrences other_pages))

        assert Map.delete(exported, "display") == api
      end

      body = Jason.encode!(doc)

      for private <- ["hash-privado", "chave-privada", "não sai na API", "recortes/a.png"] do
        refute body =~ private
      end
    end

    test "CA2.3: 404 para id inválido, fora da forma canônica ou inexistente, sem anexo" do
      for id <- ["x", String.upcase(Ecto.UUID.generate()), Ecto.UUID.generate()] do
        conn = get(build_conn(), "/api/audits/#{id}/export.json")

        assert %{
                 "error" => %{
                   "code" => "audit_not_found",
                   "message" => "Auditoria não encontrada." <> _
                 }
               } =
                 json_response(conn, 404)

        assert get_resp_header(conn, "content-disposition") == []
        assert_operation_response(conn, "exportAudit")
      end
    end

    test "CA2.2: 409 para auditoria em andamento ou encerrada sem resultado" do
      for status <- [:queued, :running, :failed, :cancelled] do
        audit =
          audit_fixture(%{
            start_url: export_url("#{status}"),
            status: status,
            finished_at: if(status in [:failed, :cancelled], do: DateTime.utc_now(:second))
          })

        conn = get(build_conn(), ~p"/api/audits/#{audit.id}/export.json")

        assert %{"error" => %{"code" => "export_not_ready", "message" => message}} =
                 json_response(conn, 409)

        assert message =~ "auditoria termina com resultado"
        assert get_resp_header(conn, "content-disposition") == []
        assert_operation_response(conn, "exportAudit")
      end
    end

    test "CA2.3: 503 com outra exportação em andamento, e depois dá para tentar de novo" do
      %{audit: audit} = seed()
      test = self()

      holder =
        spawn(fn ->
          {:ok, _} = Registry.register(Rampa.Audits.Export.Owners, :owner, nil)
          {:ok, lease} = Coordinator.acquire(Spool.new_path(export_dir()))
          send(test, :holding)

          receive do
            :release -> Coordinator.release(lease)
          end

          send(test, :released)
        end)

      assert_receive :holding
      conn = get(build_conn(), ~p"/api/audits/#{audit.id}/export.json")

      assert %{"error" => %{"code" => "export_unavailable", "message" => message}} =
               json_response(conn, 503)

      assert message =~ "Tente de novo"
      assert get_resp_header(conn, "content-disposition") == []
      assert_operation_response(conn, "exportAudit")

      send(holder, :release)
      assert_receive :released
      assert build_conn() |> get(~p"/api/audits/#{audit.id}/export.json") |> response(200)
    end

    test "500 internal_error quando a geração cai, sem anexo e sem arquivo" do
      %{audit: audit} = seed()

      put_export_config(
        probe: fn
          {:snapshot, _} -> raise "falha simulada"
          _ -> :ok
        end
      )

      conn = get(build_conn(), ~p"/api/audits/#{audit.id}/export.json")

      assert %{"error" => %{"code" => "internal_error"}} = json_response(conn, 500)
      assert get_resp_header(conn, "content-disposition") == []
      assert_operation_response(conn, "exportAudit")
      assert_released()
    end
  end

  describe "GET /api/exports/schemas/1.json" do
    test "CA2.1: serve o schema canônico como application/schema+json" do
      conn = get(build_conn(), ~p"/api/exports/schemas/1.json")

      assert conn.status == 200
      assert [content_type] = get_resp_header(conn, "content-type")
      assert content_type =~ ~r{^application/schema\+json}
      assert conn.resp_body == ExportSchema.body()
      assert conn.resp_body == File.read!(ExportSchema.path())
      assert get_resp_header(conn, "content-disposition") == []

      for {name, value} <- ApiHeaders.headers() do
        assert get_resp_header(conn, name) == [value], name
      end
    end

    test "aceita quem pede application/schema+json, JSON ou qualquer tipo" do
      for accept <- [
            "application/schema+json",
            "application/json",
            "*/*",
            "application/schema+json, */*;q=0.1"
          ] do
        conn =
          build_conn() |> put_req_header("accept", accept) |> get(~p"/api/exports/schemas/1.json")

        assert conn.status == 200, "Accept: #{accept} deu #{conn.status}"
      end
    end

    test "outra versão não existe" do
      conn = get(build_conn(), "/api/exports/schemas/2.json")

      assert %{"error" => %{"code" => "not_found"}} = json_response(conn, 404)
    end
  end
end
