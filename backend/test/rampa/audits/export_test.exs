defmodule Rampa.Audits.ExportTest do
  @moduledoc """
  RF-RA016 (`specs/005-exportar-json`, T003): o documento exportado a partir de massas
  persistidas. Cada documento é validado contra o schema canônico
  (`Rampa.Audits.ExportSchema`) e comparado com as leituras do relatório (resumo, páginas,
  ocorrências), com uma auditoria de controle para provar o isolamento.
  """

  use Rampa.ExportCase, async: false

  @moduletag :capture_log

  alias Rampa.Audits
  import Ecto.Query

  alias Rampa.Audits.{Export, ExportSchema, Report}
  alias Rampa.Audits.Export.Spool
  alias Rampa.AxeMessages
  alias Rampa.Wcag

  @projector RampaWeb.ExportJSON

  @ip_hash "hash-do-ip-que-nao-pode-sair"
  @idempotency "chave-de-idempotencia-que-nao-pode-sair"
  @raw_secret "segredo-do-raw-que-nao-pode-sair"
  @crop "recortes/segredo-do-recorte.png"

  # Trecho de até 2.048 bytes com caracteres de vários bytes e que pedem escape no JSON,
  # cortado como o backend corta (`PageData.truncate_bytes/2`).
  @big_snippet ~s(<p title="çã\\"\n\t\u2028">é</p>)
               |> String.duplicate(80)
               |> Rampa.Audits.PageData.truncate_bytes(2048)

  defp export!(audit_id) do
    assert {:ok, body} =
             Export.run(audit_id, @projector, fn %{path: path} -> File.read!(path) end)

    body
  end

  defp decode!(body) do
    document = Jason.decode!(body)
    assert ExportSchema.validate(document) == :ok
    document
  end

  # Auditoria concluída com três páginas (com achados, limpa, com falha) e 51 achados de origens,
  # severidades e revisão variadas, alguns com campos privados preenchidos.
  defp seed_main do
    audit =
      audit_fixture(%{
        start_url: export_url(),
        status: :completed,
        score: 72,
        page_limit: 3,
        pages_found: 3,
        pages_scanned: 2,
        pages_failed: 1,
        requester_ip_hash: @ip_hash,
        idempotency_key: @idempotency,
        started_at: ~U[2026-12-03 11:00:00Z]
      })

    main =
      page_fixture(%{
        audit: audit,
        url: export_url(),
        status: :done,
        title: "Início",
        inserted_at: ~U[2026-12-03 11:00:00Z],
        passed_rules: [
          %{
            "rule_id" => "html-has-lang",
            "wcag_criteria" => ["3.1.1"],
            "help" => "<html> element must have a lang attribute",
            "nodes_total" => 1
          }
        ]
      })

    clean =
      page_fixture(%{
        audit: audit,
        url: export_url("limpa"),
        status: :done,
        title: "Limpa",
        inserted_at: ~U[2026-12-03 11:00:01Z],
        passed_rules: []
      })

    failed =
      page_fixture(%{
        audit: audit,
        url: export_url("fora"),
        status: :failed,
        inserted_at: ~U[2026-12-03 11:00:02Z],
        error: "http_error",
        http_status: 404
      })

    base = ~U[2026-12-03 12:00:00.000000Z]
    at = fn i -> DateTime.add(base, i, :millisecond) end

    special = [
      # axe confirmado, regra conhecida, critério fora do catálogo (4.1.1) junto
      %{
        rule_id: "image-alt",
        wcag_criteria: ["4.1.1", "1.1.1"],
        severity: :critical,
        html_snippet: @big_snippet,
        raw: %{
          "help" => "Images must have alternative text",
          "helpUrl" => "https://dequeuniversity.com/rules/axe/4.14/image-alt",
          "nodes_total" => 35,
          "segredo" => @raw_secret
        },
        crop_path: @crop
      },
      # axe que pede revisão (incomplete)
      %{
        rule_id: "color-contrast",
        wcag_criteria: ["1.4.3"],
        severity: :serious,
        needs_review: true,
        raw: %{"help" => "Elements must meet minimum color contrast ratio thresholds"}
      },
      # axe sem tradução, com help em inglês
      %{
        rule_id: "regra-sem-traducao",
        wcag_criteria: [],
        severity: :minor,
        raw: %{"help" => "Some untranslated rule"}
      },
      # axe sem tradução e sem help: título de reserva
      %{rule_id: "regra-sem-help", wcag_criteria: [], severity: :moderate, raw: nil},
      # IA, com textos próprios
      %{
        source: :ai,
        rule_id: "image-alt",
        wcag_criteria: ["1.1.1"],
        severity: :moderate,
        needs_review: true,
        confidence: 0.8,
        who_is_affected: "  Quem usa leitor de tela ouve o nome do arquivo.  ",
        how_to_fix: "Descreva a imagem.",
        ai_reason: "O texto repete o nome do arquivo.",
        ai_suggestion: "Promoção de verão",
        ai_model: "modelo-teste",
        prompt_version: "alt-v1",
        raw: %{"help" => "Texto alternativo genérico"}
      },
      # heurística, sem textos próprios
      %{
        source: :heuristic,
        rule_id: "color-contrast",
        wcag_criteria: ["1.4.3"],
        severity: :minor,
        needs_review: true,
        confidence: 0.5,
        raw: nil
      }
    ]

    special =
      special
      |> Enum.with_index()
      |> Enum.map(fn {attrs, i} ->
        finding_fixture(main, Map.put(attrs, :inserted_at, at.(i)))
      end)

    # Mais 45 achados do axe confirmados, para 51 no total.
    bulk =
      for i <- 1..45 do
        finding_fixture(main, %{
          rule_id: "image-alt",
          severity: Enum.at([:critical, :serious, :moderate, :minor], rem(i, 4)),
          selector: "img:nth-of-type(#{i})",
          inserted_at: at.(100 + i),
          raw: %{"help" => "Images must have alternative text", "segredo" => @raw_secret}
        })
      end

    %{audit: audit, main: main, clean: clean, failed: failed, findings: special ++ bulk}
  end

  # Outra auditoria concluída, para provar que nada dela entra.
  defp seed_control do
    audit = audit_fixture(%{start_url: export_url("controle"), status: :completed, score: 10})
    page = page_fixture(%{audit: audit, url: export_url("controle"), status: :done})
    finding = finding_fixture(page, %{rule_id: "regra-do-controle"})
    %{audit: audit, page: page, finding: finding}
  end

  describe "CA1.1 a CA1.4: auditoria concluída com páginas variadas e 51 achados" do
    setup do
      %{data: seed_main(), control: seed_control()}
    end

    test "CA1.1 e CA2.1: documento válido, identificado com a auditoria, com resumo, páginas e achados",
         %{data: data} do
      doc = data.audit.id |> export!() |> decode!()

      assert doc["schema_version"] == "1"
      assert doc["locale"] == "pt-BR"
      assert doc["audit"]["id"] == data.audit.id
      assert doc["audit"]["status"] == "completed"

      assert doc["disclaimer"] ==
               "A verificação automática não garante conformidade e não substitui a " <>
                 "avaliação com pessoas e tecnologias assistivas."

      assert doc["score_label"] == "Indicador de problemas encontrados automaticamente"
      assert {:ok, _at, 0} = DateTime.from_iso8601(doc["exported_at"])

      page_ids = MapSet.new(doc["pages"], & &1["id"])
      assert Enum.all?(doc["findings"], &MapSet.member?(page_ids, &1["page_id"]))
      assert Enum.all?(doc["rule_occurrences"], &MapSet.member?(page_ids, &1["page_id"]))

      finding_ids = MapSet.new(doc["findings"], & &1["id"])

      assert Enum.all?(
               doc["audit"]["top_issues"],
               &MapSet.member?(finding_ids, &1["sample_finding_id"])
             )
    end

    test "CA1.2: os 51 achados exatamente uma vez, na ordem de gravação, mesmo com filtro na lista",
         %{data: data} do
      {:ok, filtered} =
        Audits.list_findings(data.audit.id, %{"severity" => "critical", "limit" => "5"})

      assert length(filtered.data) == 5

      doc = data.audit.id |> export!() |> decode!()
      ids = Enum.map(doc["findings"], & &1["id"])

      assert length(ids) == 51
      assert ids == Enum.uniq(ids)
      assert MapSet.new(ids) == MapSet.new(data.findings, & &1.id)

      expected_order =
        data.findings
        |> Enum.sort_by(&{DateTime.to_unix(&1.inserted_at, :microsecond), &1.id})
        |> Enum.map(& &1.id)

      assert ids == expected_order
      assert Enum.count(doc["findings"], & &1["needs_review"]) == 3

      {:ok, summary} = Audits.get_audit_summary(data.audit.id)
      assert doc["audit"]["needs_review_count"] == summary.needs_review_count
      assert doc["audit"]["totals_by_severity"] == json(summary.totals_by_severity)
      assert doc["audit"]["needs_review_by_severity"] == json(summary.needs_review_by_severity)

      confirmed = doc["audit"]["totals_by_severity"] |> Map.values() |> Enum.sum()
      assert confirmed + doc["audit"]["needs_review_count"] == 51
    end

    test "CA1.3: as três páginas (com achados, limpa e com falha), na ordem de entrada, com a pontuação do resumo",
         %{data: data} do
      doc = data.audit.id |> export!() |> decode!()

      assert Enum.map(doc["pages"], & &1["id"]) == [data.main.id, data.clean.id, data.failed.id]
      [main, clean, failed] = doc["pages"]

      assert doc["audit"]["score"] == 72
      assert %{"pages_found" => 3, "pages_scanned" => 2, "pages_failed" => 1} = doc["audit"]

      assert main["status"] == "done"
      assert main["needs_review_count"] == 3
      assert main["passed_count"] == 1

      assert [
               %{
                 "rule_id" => "html-has-lang",
                 "display" => %{"title" => %{"text" => "Idioma da página", "lang" => nil}}
               }
             ] =
               main["passed_rules"]

      assert clean["status"] == "done"

      assert clean["counts_by_severity"] == %{
               "critical" => 0,
               "serious" => 0,
               "moderate" => 0,
               "minor" => 0
             }

      assert clean["needs_review_count"] == 0
      assert clean["passed_rules"] == []
      assert clean["passed_count"] == 0

      assert failed["status"] == "failed"
      assert failed["passed_rules"] == nil
      assert failed["passed_count"] == nil

      assert failed["error"] == %{
               "code" => "http_error",
               "message" => "A página não foi encontrada (HTTP 404). Confira o endereço.",
               "http_status" => 404
             }

      {:ok, pages} = Audits.list_pages(data.audit.id)

      for {exported, %{counts_by_severity: counts}} <- Enum.zip(doc["pages"], pages) do
        assert exported["counts_by_severity"] == json(counts)
      end
    end

    test "CA1.4: títulos, orientações e quem é afetado em português, com a precedência do relatório",
         %{data: data} do
      doc = data.audit.id |> export!() |> decode!()
      [image_alt, contrast, untranslated, no_help, ai, heuristic | _bulk] = doc["findings"]

      {:ok, alt_message} = AxeMessages.get("image-alt")
      {:ok, contrast_message} = AxeMessages.get("color-contrast")
      {:ok, c111} = Wcag.get("1.1.1")
      {:ok, c143} = Wcag.get("1.4.3")

      # Diagnóstico e dados originais preservados ao lado da apresentação.
      assert image_alt["help"] == "Images must have alternative text"
      assert image_alt["help_url"] == "https://dequeuniversity.com/rules/axe/4.14/image-alt"
      assert image_alt["message"] == "Imagens precisam de texto alternativo"
      assert image_alt["nodes_total"] == 35
      assert image_alt["wcag_criteria"] == ["4.1.1", "1.1.1"]
      assert image_alt["axe_version"] == "4.14.0"
      assert image_alt["html_snippet"] == @big_snippet
      assert byte_size(image_alt["html_snippet"]) <= 2048

      assert image_alt["display"] == %{
               "title" => %{"text" => alt_message.title, "lang" => nil},
               "how_to_fix" => %{"text" => alt_message.how_to_fix, "review" => false},
               "who_is_affected" => %{
                 "kind" => "criteria",
                 "items" => [
                   %{
                     "id" => "1.1.1",
                     "label" => "1.1.1 #{c111.title}",
                     "text" => c111.who_is_affected
                   }
                 ]
               }
             }

      assert contrast["display"]["how_to_fix"] == %{
               "text" => contrast_message.how_to_fix,
               "review" => true
             }

      assert contrast["display"]["title"] == %{"text" => contrast_message.title, "lang" => nil}

      assert untranslated["display"] == %{
               "title" => %{"text" => "Some untranslated rule", "lang" => "en"},
               "how_to_fix" => nil,
               "who_is_affected" => nil
             }

      assert no_help["help"] == nil
      assert no_help["display"]["title"] == %{"text" => "Regra regra-sem-help", "lang" => nil}

      assert ai["display"] == %{
               "title" => %{"text" => "Texto alternativo genérico", "lang" => nil},
               "how_to_fix" => %{"text" => "Descreva a imagem.", "review" => false},
               "who_is_affected" => %{
                 "kind" => "finding",
                 "text" => "Quem usa leitor de tela ouve o nome do arquivo."
               }
             }

      assert ai["who_is_affected"] == "  Quem usa leitor de tela ouve o nome do arquivo.  "

      assert %{"confidence" => 0.8, "ai_model" => "modelo-teste", "prompt_version" => "alt-v1"} =
               ai

      assert ai["axe_version"] == nil

      # Heurística: nunca a tradução do axe, nem como título nem como orientação.
      assert heuristic["display"]["title"] == %{"text" => "Regra color-contrast", "lang" => nil}
      assert heuristic["display"]["how_to_fix"] == nil

      assert heuristic["display"]["who_is_affected"] == %{
               "kind" => "criteria",
               "items" => [
                 %{
                   "id" => "1.4.3",
                   "label" => "1.4.3 #{c143.title}",
                   "text" => c143.who_is_affected
                 }
               ]
             }

      # Critérios conhecidos uma vez, em ordem numérica; o 4.1.1 fica só no achado.
      assert Enum.map(doc["criteria"], & &1["id"]) == ["1.1.1", "1.4.3", "3.1.1"]
      assert hd(doc["criteria"]) == json(c111)

      assert doc["catalogs"] == %{
               "wcag" => %{
                 "content_version" => Wcag.content_version(),
                 "sources" => json(Wcag.sources())
               },
               "axe_messages" => %{
                 "content_version" => AxeMessages.content_version(),
                 "editorial_version" => AxeMessages.editorial_version(),
                 "source" => json(AxeMessages.source())
               }
             }
    end

    test "ocorrências por regra: as mesmas contagens do relatório", %{data: data} do
      doc = data.audit.id |> export!() |> decode!()

      expected =
        Repo.all(
          from o in subquery(Report.rule_occurrences(data.audit.id)),
            select: {o.rule_id, o.source, o.needs_review, o.page_id, o.findings, o.occurrences}
        )
        |> Enum.map(fn {rule, source, review, page, findings, occurrences} ->
          {rule, Atom.to_string(source), review, page, findings, occurrences}
        end)
        |> Enum.sort()

      exported =
        doc["rule_occurrences"]
        |> Enum.map(
          &{&1["rule_id"], &1["source"], &1["needs_review"], &1["page_id"], &1["findings"],
           &1["occurrences"]}
        )

      assert exported == expected

      # image-alt confirmado: 46 achados gravados, mas o axe informou 35 numa ocorrência e
      # ela vale o maior entre os achados e o nodes_total.
      assert {"image-alt", "axe", false, _page, 46, 46} =
               Enum.find(exported, &match?({"image-alt", "axe", false, _, _, _}, &1))
    end

    test "CA2.5: nenhum campo privado, nenhum dado da auditoria de controle", %{
      data: data,
      control: control
    } do
      body = export!(data.audit.id)

      for secret <- [@ip_hash, @idempotency, @raw_secret, @crop, "segredo"] do
        refute body =~ secret, "o arquivo contém #{secret}"
      end

      for key <-
            ~w(requester_ip_hash idempotency_key raw crop_path expires_at page_tasks severity_rank) do
        refute body =~ ~s("#{key}"), "o arquivo contém a chave #{key}"
      end

      refute body =~ control.audit.id
      refute body =~ control.page.id
      refute body =~ control.finding.id
      refute body =~ "regra-do-controle"
    end
  end

  describe "CA1.5: relatório antigo e dados indisponíveis" do
    test "sem pontuação, sem regras coletadas e sem achados: nulo e vazio distintos" do
      audit = audit_fixture(%{start_url: export_url("legado"), status: :completed, score: nil})

      page =
        page_fixture(%{audit: audit, url: export_url("legado"), status: :done, passed_rules: nil})

      doc = audit.id |> export!() |> decode!()

      assert doc["audit"]["score"] == nil
      assert doc["audit"]["top_issues"] == []

      assert doc["audit"]["totals_by_severity"] == %{
               "critical" => 0,
               "serious" => 0,
               "moderate" => 0,
               "minor" => 0
             }

      assert [%{"id" => page_id, "passed_rules" => nil, "passed_count" => nil}] = doc["pages"]
      assert page_id == page.id
      assert doc["findings"] == []
      assert doc["rule_occurrences"] == []
      assert doc["criteria"] == []
    end

    test "pontuação zero continua zero" do
      audit = audit_fixture(%{start_url: export_url("zero"), status: :completed, score: 0})
      page_fixture(%{audit: audit, url: export_url("zero"), status: :done, passed_rules: []})

      doc = audit.id |> export!() |> decode!()
      assert doc["audit"]["score"] == 0
      assert [%{"passed_rules" => [], "passed_count" => 0}] = doc["pages"]
    end
  end

  describe "CA2.2 e CA2.3: indisponível por estado ou inexistente" do
    test "auditoria fora de completed: export_not_ready, sem ocupar a vaga nem criar arquivo" do
      for status <- [:queued, :running, :failed, :cancelled] do
        audit =
          audit_fixture(%{
            start_url: export_url("#{status}"),
            status: status,
            finished_at: if(status in [:failed, :cancelled], do: DateTime.utc_now(:second))
          })

        assert Export.run(audit.id, @projector, fn _ -> flunk("não envia") end) ==
                 {:error, :export_not_ready}
      end

      assert_released()
    end

    test "inexistente, apagada ou id fora da forma canônica: audit_not_found" do
      audit = audit_fixture(%{start_url: export_url("apagada"), status: :completed})
      Repo.delete!(audit)

      for id <- [audit.id, Ecto.UUID.generate(), String.upcase(Ecto.UUID.generate()), "x", ""] do
        assert Export.run(id, @projector, fn _ -> flunk("não envia") end) ==
                 {:error, :audit_not_found}
      end
    end

    test "geração direta confere o estado no snapshot" do
      audit = audit_fixture(%{start_url: export_url("aberta"), status: :running})
      path = Spool.new_path(export_dir())
      File.mkdir_p!(export_dir())

      assert Export.generate(audit.id, path, @projector) == {:error, :export_not_ready}

      assert Export.generate(Ecto.UUID.generate(), path <> ".2", @projector) ==
               {:error, :audit_not_found}

      File.rm(path)
      File.rm(path <> ".2")
    end
  end

  test "o arquivo é privado (0600) enquanto existe e some depois do envio" do
    audit = audit_fixture(%{start_url: export_url("perm"), status: :completed})
    page_fixture(%{audit: audit, url: export_url("perm"), status: :done})

    assert {:ok, {mode, size, path}} =
             Export.run(audit.id, @projector, fn %{path: path, size: size} ->
               %File.Stat{mode: mode, size: file_size} = File.stat!(path)
               {Bitwise.band(mode, 0o777), {size, file_size}, path}
             end)

    assert mode == 0o600
    assert {same, same} = size
    refute File.exists?(path)
    assert_released()
  end

  defp json(term), do: term |> Jason.encode!() |> Jason.decode!()
end
