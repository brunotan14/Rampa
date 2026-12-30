defmodule Rampa.Audits.CompletionRollbackTest do
  @moduledoc """
  RF-RA005 e ADR 0001: a pontuação é gravada na mesma transação que conclui a auditoria.
  Uma falha passageira no fechamento desfaz tudo (tarefa, página, achados, auditoria, score,
  `revision`, medição do RF-RA028) e não publica evento; repetir a transição conclui com o
  score.

  A falha é simulada no próprio banco, por DDL dentro da transação do sandbox (sem gancho no
  código de produção): uma coluna renomeada quebra a consulta da pontuação, e um gatilho
  levanta `serialization_failure` (erro passageiro) no `UPDATE` que leva a auditoria a
  `completed` ou na escrita da medição diária, o último passo da transação. A DDL é desfeita
  no meio do teste e, de qualquer forma, pelo rollback do sandbox no fim.

  Síncrono: a DDL trava a tabela até o fim do teste, e os módulos síncronos rodam sozinhos,
  depois dos assíncronos.
  """

  use Rampa.DataCase, async: false
  use Oban.Testing, repo: Rampa.Repo

  import Mox
  import Rampa.AuditsFixtures

  alias Rampa.Audits
  alias Rampa.Audits.{Audit, Events, Finding, LoginWallDaily, Page, PageTask, ScanPageJob}
  alias Rampa.Audits.Events.Event
  alias Rampa.Scanner.ClientMock
  alias Rampa.Security.ResolverMock

  setup :verify_on_exit!

  setup do
    stub(ResolverMock, :resolve, fn _host -> {:ok, [{93, 184, 215, 14}]} end)
    :ok
  end

  @fail_function """
  CREATE FUNCTION rampa_test_fail_completion() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    RAISE EXCEPTION 'falha passageira simulada' USING ERRCODE = 'serialization_failure';
  END
  $$
  """

  # Onde a falha acontece, do primeiro ao último passo da conclusão:
  #
  #   * `score_query`: a própria consulta da pontuação (`Rampa.Audits.Score`), antes do
  #     `UPDATE`, com a coluna `severity_rank` renomeada (só ela usa a coluna na transição);
  #   * `audit_update`: o `UPDATE` que leva a auditoria a `completed` com o score;
  #   * `login_wall_daily`: a medição diária, o último passo, depois de o `UPDATE` com o score
  #     já ter rodado na transação.
  @failure_points %{
    score_query: {
      ["ALTER TABLE findings RENAME COLUMN severity_rank TO severity_rank_fora"],
      ["ALTER TABLE findings RENAME COLUMN severity_rank_fora TO severity_rank"]
    },
    audit_update: {
      [
        @fail_function,
        """
        CREATE TRIGGER rampa_test_fail_completion BEFORE UPDATE ON audits FOR EACH ROW
        WHEN (NEW.status = 'completed' AND OLD.status IS DISTINCT FROM 'completed')
        EXECUTE FUNCTION rampa_test_fail_completion()
        """
      ],
      [
        "DROP TRIGGER rampa_test_fail_completion ON audits",
        "DROP FUNCTION rampa_test_fail_completion()"
      ]
    },
    login_wall_daily: {
      [
        @fail_function,
        """
        CREATE TRIGGER rampa_test_fail_completion BEFORE INSERT OR UPDATE ON login_wall_daily
        FOR EACH ROW EXECUTE FUNCTION rampa_test_fail_completion()
        """
      ],
      [
        "DROP TRIGGER rampa_test_fail_completion ON login_wall_daily",
        "DROP FUNCTION rampa_test_fail_completion()"
      ]
    }
  }

  defp break_completion(point) do
    {break, _repair} = Map.fetch!(@failure_points, point)
    Enum.each(break, &Repo.query!/1)
    point
  end

  defp repair_completion(point) do
    {_break, repair} = Map.fetch!(@failure_points, point)
    Enum.each(repair, &Repo.query!/1)
  end

  defp audit_of(page), do: Repo.get!(Audit, page.audit_id)
  defp reload(%Page{} = page), do: Repo.get!(Page, page.id)
  defp tasks(page), do: Repo.all(from t in PageTask, where: t.page_id == ^page.id, order_by: t.id)
  # Sem `severity_rank`, que fica fora do ar no ponto `score_query`.
  defp findings(page),
    do: Repo.all(from f in Finding, where: f.page_id == ^page.id, select: {f.id, f.rule_id})

  defp daily_total,
    do: Repo.one(from d in LoginWallDaily, select: coalesce(sum(d.audits_total), 0))

  # Estado que a transação desfeita não pode ter mudado.
  defp state(pages) do
    audit = audit_of(hd(pages))
    {audit, Enum.map(pages, &{reload(&1), tasks(&1), findings(&1)}), daily_total()}
  end

  for point <- [:score_query, :audit_update, :login_wall_daily] do
    @tag :capture_log
    test "#{point}: a falha na conclusão desfaz tudo, sem evento; repetir grava o score" do
      page = page_fixture()
      assert {:ok, _task} = Audits.start_task(page.id, :scan, 1)
      :ok = Events.subscribe(page.audit_id)
      before = state([page])
      assert {%Audit{status: :running, score: nil, revision: revision}, _pages, _daily} = before

      point = break_completion(unquote(point))

      assert_raise Postgrex.Error, fn ->
        Audits.record_scan_result(page, scanner_response("img-sem-alt"))
      end

      assert state([page]) == before
      assert %Page{status: :scanning} = reload(page)
      refute_received {:audit_event, _event}

      repair_completion(point)

      assert {:ok, %Page{status: :done}} =
               Audits.record_scan_result(page, scanner_response("img-sem-alt"))

      assert %Audit{status: :completed, score: 90, revision: final} = audit_of(page)
      assert final == revision + 1
      assert daily_total() == elem(before, 2) + 1

      assert_received {:audit_event,
                       %Event{name: :audit_completed, revision: ^final, data: %{score: 90}}}
    end
  end

  @tag :capture_log
  test "a falha da última página com a conclusão quebrada desfaz tudo; repetir conclui com " <>
         "o score parcial" do
    audit = audit_fixture(%{page_limit: 2})
    done = page_fixture(%{audit: audit, url: "https://exemplo.com/a"})
    last = page_fixture(%{audit: audit, url: "https://exemplo.com/b"})

    assert {:ok, _task} = Audits.start_task(done.id, :scan, 1)
    assert {:ok, _page} = Audits.record_scan_result(done, scanner_response("img-sem-alt"))
    assert {:ok, _task} = Audits.start_task(last.id, :scan, 1)
    :ok = Events.subscribe(audit.id)
    before = state([done, last])

    point = break_completion(:audit_update)

    assert_raise Postgrex.Error, fn -> Audits.fail_task(last.id, :scan, :timeout) end

    assert state([done, last]) == before
    refute_received {:audit_event, _event}

    repair_completion(point)

    assert {:ok, %Page{status: :failed}} = Audits.fail_task(last.id, :scan, :timeout)
    assert %Audit{status: :completed, score: 90, pages_failed: 1} = audit_of(last)
    assert_received {:audit_event, %Event{name: :audit_completed, data: %{score: 90}}}
  end

  # O mesmo pelo job: a exceção na primeira tentativa volta ao Oban sem marcar falha, e a
  # segunda tentativa, com o banco de volta, conclui com o score.
  @tag :capture_log
  test "ScanPageJob: falha passageira na conclusão ganha nova tentativa, que grava o score" do
    page = page_fixture(%{url: "https://exemplo.com/img-sem-alt.html"})
    expect(ClientMock, :scan, 2, fn _url -> {:ok, scanner_response("img-sem-alt")} end)

    point = break_completion(:audit_update)

    assert_raise Postgrex.Error, fn ->
      perform_job(ScanPageJob, %{"page_id" => page.id}, attempt: 1)
    end

    assert %Page{status: :scanning} = reload(page)
    assert [%PageTask{status: :running, attempt: 1}] = tasks(page)
    assert findings(page) == []
    assert %Audit{status: :running, score: nil} = audit_of(page)

    repair_completion(point)

    assert :ok = perform_job(ScanPageJob, %{"page_id" => page.id}, attempt: 2)

    assert %Page{status: :done} = reload(page)
    assert %Audit{status: :completed, score: 90} = audit_of(page)
  end
end
