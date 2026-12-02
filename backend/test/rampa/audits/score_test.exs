defmodule Rampa.Audits.ScoreTest do
  @moduledoc """
  RF-RA005, PRD §10.6: a pontuação da auditoria (`Rampa.Audits.Score`), calculada no banco.

  Por página `done`: 100 menos 10, 5, 2 e 1 por regra distinta crítica, séria, moderada e
  menor, só com os achados do axe confirmados (`source = axe`, `needs_review = false`), com
  mínimo 0. Da auditoria: média das páginas `done`, arredondada uma vez, com meio ponto para
  cima. Sem página `done`: `nil`.
  """

  use Rampa.DataCase, async: true

  import Rampa.AuditsFixtures

  alias Rampa.Audits.Score

  # Uma página `done` da auditoria, com os achados dados por `{rule_id, severity, attrs}`.
  defp done_page(audit, findings) do
    page = page_fixture(%{audit: audit, status: :done, url: unique_url(audit)})

    for {rule_id, severity, attrs} <- findings,
        do: finding_fixture(page, Map.merge(%{rule_id: rule_id, severity: severity}, attrs))

    page
  end

  defp unique_url(audit), do: "#{audit.start_url}#{System.unique_integer([:positive])}"

  # Achados do axe confirmados, um por regra.
  defp axe(rules), do: Enum.map(rules, fn {rule_id, severity} -> {rule_id, severity, %{}} end)

  # Página com a penalidade `n` só em regras menores distintas (peso 1).
  defp page_with_penalty(audit, n),
    do: done_page(audit, axe(for i <- 1..n//1, do: {"regra-menor-#{i}", :minor}))

  defp score(audit), do: Score.compute(audit.id)

  describe "pesos (FR-001)" do
    for {severity, expected} <- [critical: 90, serious: 95, moderate: 98, minor: 99] do
      test "uma regra #{severity} vale #{100 - expected}" do
        audit = audit_fixture()
        done_page(audit, axe([{"regra", unquote(severity)}]))

        assert score(audit) == unquote(expected)
      end
    end

    test "CA1.1 crítica com várias ocorrências, séria, moderada e menor, mais aprovadas e " <>
           "pendentes de revisão: 82" do
      audit = audit_fixture()

      page =
        done_page(
          audit,
          [
            {"image-alt", :critical, %{selector: "img.a"}},
            {"image-alt", :critical, %{selector: "img.b"}},
            {"image-alt", :critical, %{selector: "img.c"}},
            {"color-contrast", :serious, %{}},
            {"region", :moderate, %{}},
            {"empty-heading", :minor, %{}},
            # Pendentes de revisão: o `incomplete` do axe e a IA, de qualquer severidade.
            {"link-name", :critical, %{needs_review: true}},
            {"rampa-alt-quality", :critical, %{source: :ai, needs_review: true}}
          ]
        )

      Repo.update!(
        Ecto.Changeset.change(page,
          passed_rules: [
            %{"rule_id" => "document-title", "wcag_criteria" => ["2.4.2"], "nodes_total" => 1}
          ]
        )
      )

      assert score(audit) == 82
    end
  end

  describe "regras distintas e elegibilidade (FR-002)" do
    test "CA1.5 a mesma regra crítica e moderada na página conta uma vez, pela maior: 90" do
      audit = audit_fixture()
      done_page(audit, axe([{"image-alt", :moderate}, {"image-alt", :critical}]))

      assert score(audit) == 90
    end

    test "a deduplicação vem depois do filtro: a ocorrência crítica inelegível não governa a " <>
           "regra" do
      audit = audit_fixture()

      done_page(audit, [
        {"region", :moderate, %{}},
        {"region", :critical, %{needs_review: true}},
        {"region", :critical, %{source: :ai, needs_review: false, confidence: 0.9}},
        {"region", :critical, %{source: :heuristic, needs_review: false}}
      ])

      assert score(audit) == 98
    end

    test "CA1.4 regra séria do axe e achado crítico de IA confirmado manualmente: 95" do
      audit = audit_fixture()

      done_page(audit, [
        {"color-contrast", :serious, %{}},
        {"rampa-alt-quality", :critical, %{source: :ai, needs_review: false, confidence: 0.8}}
      ])

      assert score(audit) == 95
    end

    test "achados só de IA, heurística ou pendentes de revisão: 100" do
      audit = audit_fixture()

      done_page(audit, [
        {"rampa-alt-quality", :critical, %{source: :ai, needs_review: true}},
        {"rampa-focus-trap", :critical, %{source: :heuristic, needs_review: true}},
        {"color-contrast", :serious, %{needs_review: true}}
      ])

      assert score(audit) == 100
    end

    test "a mesma regra em duas páginas conta uma vez em cada página" do
      audit = audit_fixture()
      done_page(audit, axe([{"image-alt", :critical}]))
      done_page(audit, axe([{"image-alt", :critical}]))

      assert score(audit) == 90
    end

    test "achados de outra auditoria não entram" do
      audit = audit_fixture()
      done_page(audit, [])

      other = audit_fixture(%{start_url: "https://outro.exemplo/"})
      done_page(other, axe([{"image-alt", :critical}, {"region", :moderate}]))

      assert score(audit) == 100
      assert score(other) == 88
    end
  end

  describe "limites (CA1.3, CA2.4)" do
    test "página done sem achado confirmado vale 100" do
      audit = audit_fixture()
      done_page(audit, [])

      assert score(audit) == 100
    end

    test "penalidade de 100 ou mais vale 0" do
      for rules <- [10, 11] do
        audit = audit_fixture()
        done_page(audit, axe(for i <- 1..rules, do: {"regra-critica-#{i}", :critical}))

        assert score(audit) == 0
      end
    end

    test "CA2.4 o mínimo 0 vale por página, antes da média: 45" do
      audit = audit_fixture()
      done_page(audit, axe(for i <- 1..11, do: {"regra-critica-#{i}", :critical}))
      done_page(audit, axe([{"regra-critica-1", :critical}]))

      assert score(audit) == 45
    end
  end

  describe "média das páginas analisadas (FR-003)" do
    test "CA2.1 páginas de 100 e 95 e uma página falha: 98" do
      audit = audit_fixture()
      done_page(audit, [])
      done_page(audit, axe([{"color-contrast", :serious}]))

      failed = page_fixture(%{audit: audit, status: :failed, url: unique_url(audit)})
      finding_fixture(failed, %{severity: :critical})

      assert score(audit) == 98
    end

    test "páginas que não estão done ficam fora da média, mesmo com achados" do
      audit = audit_fixture()
      done_page(audit, [])

      for status <- [:queued, :scanning, :analyzing, :failed] do
        page = page_fixture(%{audit: audit, status: status, url: unique_url(audit)})
        finding_fixture(page, %{severity: :critical})
      end

      assert score(audit) == 100
    end

    # 98,5 separa o meio ponto para cima do arredondamento para o par (que daria 98).
    for {penalties, expected} <- [
          {[1, 2], 99},
          {[0, 5], 98},
          {[0, 1, 1, 4], 99},
          {[0, 0, 1, 1], 100},
          {[0, 1, 1, 1], 99},
          {[0, 0, 0, 7], 98},
          {[0, 0, 0, 1], 100}
        ] do
      test "páginas de #{Enum.map_join(penalties, ", ", &(100 - &1))}: #{expected}" do
        audit = audit_fixture()
        for penalty <- unquote(penalties), do: page_with_penalty(audit, penalty)

        assert score(audit) == unquote(expected)
      end
    end

    test "sem página done: nil" do
      assert score(audit_fixture()) == nil

      audit = audit_fixture()
      failed = page_fixture(%{audit: audit, status: :failed})
      finding_fixture(failed)
      page_fixture(%{audit: audit, status: :scanning, url: unique_url(audit)})

      assert score(audit) == nil
    end
  end
end
