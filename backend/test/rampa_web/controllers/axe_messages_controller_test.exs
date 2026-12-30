defmodule RampaWeb.AxeMessagesControllerTest do
  @moduledoc """
  `GET /api/axe/messages` (RF-RA007, `specs/003-mensagens-axe-ptbr`, T004).
  """

  use RampaWeb.ConnCase, async: true

  import OpenApiSpex.TestAssertions

  alias RampaWeb.Plugs.ApiHeaders

  test "FR-001: responde o catálogo, segundo o OpenAPI", %{conn: conn} do
    conn = get(conn, ~p"/api/axe/messages")

    assert conn.status == 200
    assert [content_type] = get_resp_header(conn, "content-type")
    assert content_type =~ ~r{^application/json}
    assert_operation_response(conn, "listAxeMessages")

    body = json_response(conn, 200)
    assert Map.keys(body) |> Enum.sort() == ~w(content_version messages)
    assert body["content_version"] == Rampa.AxeMessages.content_version()
    assert length(body["messages"]) == 64

    ids = Enum.map(body["messages"], & &1["rule_id"])
    assert ids == Enum.sort(ids)
    assert ids == Enum.uniq(ids)

    for message <- body["messages"] do
      assert Map.keys(message) |> Enum.sort() == ~w(how_to_fix rule_id title)
    end

    assert %{"rule_id" => "image-alt", "title" => "Texto alternativo das imagens"} =
             Enum.find(body["messages"], &(&1["rule_id"] == "image-alt"))
  end

  test "FR-004: o corpo é o pré-codificado na compilação, igual a cada requisição", %{conn: conn} do
    first = get(conn, ~p"/api/axe/messages")
    second = get(build_conn(), ~p"/api/axe/messages?audit_id=#{Ecto.UUID.generate()}")

    assert first.resp_body == Rampa.AxeMessages.body()
    assert second.resp_body == first.resp_body
  end

  test "FR-004 (RF-RA014): cabeçalhos da /api, sem sessão", %{conn: conn} do
    conn = get(conn, ~p"/api/axe/messages")

    for {name, value} <- ApiHeaders.headers() do
      assert get_resp_header(conn, name) == [value], name
    end

    assert get_resp_header(conn, "set-cookie") == []
  end

  test "só GET; outro método é a rota inexistente da API", %{conn: conn} do
    conn = post(conn, ~p"/api/axe/messages", %{})
    assert json_response(conn, 404)["error"]["code"] == "not_found"
  end
end

defmodule RampaWeb.AxeMessagesControllerWithoutDatabaseTest do
  @moduledoc """
  FR-004: a rota não depende de auditoria nem do banco. Sem `Ecto.Adapters.SQL.Sandbox`
  liberado para este processo (o sandbox está em `:manual`), qualquer consulta levantaria
  `DBConnection.OwnershipError`.
  """

  use ExUnit.Case, async: true

  import Phoenix.ConnTest

  @endpoint RampaWeb.Endpoint

  test "FR-004: responde sem acessar o banco" do
    conn = get(build_conn(), "/api/axe/messages")

    assert conn.status == 200
    assert conn.resp_body == Rampa.AxeMessages.body()
  end
end
