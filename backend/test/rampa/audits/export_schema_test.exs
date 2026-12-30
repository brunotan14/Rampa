defmodule Rampa.Audits.ExportSchemaTest do
  @moduledoc """
  Contrato do relatório exportado (RF-RA016, `specs/005-exportar-json`, T002): o JSON Schema
  canônico `shared/export/report-v1.schema.json` é draft-07 válido e autocontido, aceita um
  documento montado a partir do contrato e recusa campos privados, campos a mais e valores fora
  dos limites existentes. Os testes do documento gerado de verdade (T003) usam o mesmo
  `Rampa.Audits.ExportSchema.validate/1`.
  """

  use ExUnit.Case, async: true

  alias Rampa.Audits.ExportSchema
  alias Rampa.ErrorCodes

  @audit_id "3f1c2b8e-6a0d-4a7e-9d6e-1b2c3d4e5f60"
  @page_ok "0b5e3c1a-2d4f-4a6b-8c9d-0e1f2a3b4c5d"
  @page_failed "1c6f4d2b-3e5a-4b7c-9d0e-1f2a3b4c5d6e"
  @finding_axe "2d7a5e3c-4f6b-4c8d-8e1f-2a3b4c5d6e7f"
  @finding_ai "3e8b6f4d-5a7c-4d9e-9f2a-3b4c5d6e7f80"

  # Documento mínimo e completo da versão 1: uma página analisada, uma que falhou, um achado do
  # axe e um de IA, com as duas formas de "quem é afetado". Chaves em texto, como sai do
  # `Jason.decode/1`.
  defp document do
    %{
      schema_version: "1",
      exported_at: "2026-12-03T12:00:00.123456Z",
      locale: "pt-BR",
      disclaimer:
        "A verificação automática não garante conformidade e não substitui a avaliação com " <>
          "pessoas e tecnologias assistivas.",
      score_label: "Indicador de problemas encontrados automaticamente",
      audit: %{
        id: @audit_id,
        revision: 7,
        status: "completed",
        start_url: "https://exemplo.com/",
        page_limit: 2,
        pages_found: 2,
        pages_scanned: 1,
        pages_failed: 1,
        score: 0,
        totals_by_severity: %{critical: 1, serious: 0, moderate: 0, minor: 0},
        needs_review_by_severity: %{critical: 0, serious: 0, moderate: 1, minor: 0},
        needs_review_count: 1,
        login_wall_pages: 0,
        top_issues: [
          %{
            rule_id: "image-alt",
            help: "Images must have alternative text",
            wcag_criteria: ["1.1.1"],
            severity: "critical",
            pages_affected: 1,
            occurrences: 3,
            sample_finding_id: @finding_axe,
            source: "axe"
          }
        ],
        error: nil,
        started_at: "2026-12-03T11:59:00Z",
        finished_at: "2026-12-03T11:59:30Z",
        inserted_at: "2026-12-03T11:58:59Z"
      },
      pages: [
        %{
          id: @page_ok,
          url: "https://exemplo.com/",
          final_url: "https://exemplo.com/",
          title: "Início",
          status: "done",
          http_status: 200,
          error: nil,
          login_wall: false,
          scanned_at: "2026-12-03T11:59:20Z",
          axe_version: "4.14.0",
          counts_by_severity: %{critical: 1, serious: 0, moderate: 0, minor: 0},
          needs_review_count: 1,
          passed_count: 1,
          passed_rules: [
            %{
              rule_id: "html-has-lang",
              wcag_criteria: ["3.1.1"],
              help: "<html> element must have a lang attribute",
              nodes_total: 1,
              display: %{title: %{text: "Idioma da página", lang: nil}}
            }
          ]
        },
        %{
          id: @page_failed,
          url: "https://exemplo.com/fora",
          final_url: nil,
          title: nil,
          status: "failed",
          http_status: 404,
          error: %{
            code: "http_error",
            message: "A página não foi encontrada (HTTP 404). Confira o endereço.",
            http_status: 404
          },
          login_wall: nil,
          scanned_at: nil,
          axe_version: nil,
          counts_by_severity: %{critical: 0, serious: 0, moderate: 0, minor: 0},
          needs_review_count: 0,
          passed_count: nil,
          passed_rules: nil
        }
      ],
      findings: [
        %{
          id: @finding_axe,
          page_id: @page_ok,
          source: "axe",
          rule_id: "image-alt",
          help: "Images must have alternative text",
          help_url: "https://dequeuniversity.com/rules/axe/4.14/image-alt?application=axeAPI",
          wcag_criteria: ["1.1.1", "4.1.1"],
          severity: "critical",
          needs_review: false,
          confidence: nil,
          selector: "img.logo",
          html_snippet: ~s(<img class="logo" src="logo.png">),
          message: "Fix any of the following: Element does not have an alt attribute",
          nodes_total: 3,
          who_is_affected: nil,
          how_to_fix: nil,
          ai_reason: nil,
          ai_suggestion: nil,
          ai_model: nil,
          prompt_version: nil,
          axe_version: "4.14.0",
          inserted_at: "2026-12-03T11:59:20.000001Z",
          display: %{
            title: %{text: "Texto alternativo das imagens", lang: nil},
            how_to_fix: %{text: "Dê a cada imagem um texto alternativo.", review: false},
            who_is_affected: %{
              kind: "criteria",
              items: [
                %{
                  id: "1.1.1",
                  label: "1.1.1 Conteúdo Não Textual",
                  text: "Pessoas cegas que usam leitor de tela ouvem o texto alternativo."
                }
              ]
            }
          }
        },
        %{
          id: @finding_ai,
          page_id: @page_ok,
          source: "ai",
          rule_id: "rampa-alt-inadequate",
          help: nil,
          help_url: nil,
          wcag_criteria: ["1.1.1"],
          severity: "moderate",
          needs_review: true,
          confidence: 0.8,
          selector: "img.banner",
          html_snippet: nil,
          message: nil,
          nodes_total: nil,
          who_is_affected: "Quem usa leitor de tela ouve o nome do arquivo.",
          how_to_fix: nil,
          ai_reason: "O texto repete o nome do arquivo.",
          ai_suggestion: "Promoção de verão",
          ai_model: "claude",
          prompt_version: "alt-v1",
          axe_version: nil,
          inserted_at: "2026-12-03T11:59:21Z",
          display: %{
            title: %{text: "Regra rampa-alt-inadequate", lang: nil},
            how_to_fix: nil,
            who_is_affected: %{
              kind: "finding",
              text: "Quem usa leitor de tela ouve o nome do arquivo."
            }
          }
        }
      ],
      rule_occurrences: [
        %{
          page_id: @page_ok,
          rule_id: "image-alt",
          source: "axe",
          needs_review: false,
          severity: "critical",
          findings: 1,
          occurrences: 3
        },
        %{
          page_id: @page_ok,
          rule_id: "rampa-alt-inadequate",
          source: "ai",
          needs_review: true,
          severity: "moderate",
          findings: 1,
          occurrences: 1
        }
      ],
      criteria: Enum.filter(Rampa.Wcag.all(), &(&1.id in ["1.1.1", "3.1.1"])),
      catalogs: %{
        wcag: %{content_version: Rampa.Wcag.content_version(), sources: Rampa.Wcag.sources()},
        axe_messages: %{
          content_version: Rampa.AxeMessages.content_version(),
          editorial_version: Rampa.AxeMessages.editorial_version(),
          source: Rampa.AxeMessages.source()
        }
      }
    }
    |> json()
  end

  defp json(term), do: term |> Jason.encode!() |> Jason.decode!()

  defp valid?(document), do: ExportSchema.validate(document) == :ok

  defp invalid?(document), do: match?({:error, [_ | _]}, ExportSchema.validate(document))

  defp put(document, path, value), do: put_in(document, Enum.map(path, &Access.key!/1), value)

  defp finding(document, index, key, value),
    do: update_in(document, ["findings", Access.at(index), key], fn _old -> value end)

  describe "o schema" do
    test "é draft-07, servido byte a byte do arquivo canônico" do
      assert ExportSchema.schema()["$schema"] == "http://json-schema.org/draft-07/schema#"
      assert ExportSchema.version() == "1"
      assert ExportSchema.body() == File.read!(ExportSchema.path())
      assert Jason.decode!(ExportSchema.body()) == ExportSchema.schema()

      assert ExportSchema.path() |> Path.split() |> Enum.take(-3) ==
               ~w(shared export report-v1.schema.json)

      assert get_in(ExportSchema.schema(), ["properties", "schema_version", "const"]) ==
               ExportSchema.version()
    end

    test "é autocontido: só $ref internos, para definições que existem" do
      schema = ExportSchema.schema()
      refs = collect(schema, "$ref")

      assert refs != []

      for ref <- refs do
        assert "#/definitions/" <> name = ref
        assert Map.has_key?(schema["definitions"], name), "#{ref} sem definição"
      end

      assert collect(schema, "$id") == [], "um $id mudaria a base dos $ref"
    end

    test "todo objeto tem additionalProperties false" do
      for object <- objects(ExportSchema.schema()) do
        assert object["additionalProperties"] == false,
               "objeto sem additionalProperties false: #{inspect(Map.keys(object["properties"] || %{}))}"
      end
    end
  end

  describe "documento de exemplo" do
    test "CA2.1: segue o schema, com página falha, página limpa, IA e axe" do
      assert ExportSchema.validate(document()) == :ok
    end

    test "CA1.5: nulo (não coletado, indisponível) e lista vazia são aceitos e distintos" do
      doc = document()

      assert valid?(put(doc, ["audit", "score"], nil))
      assert valid?(put(doc, ["audit", "score"], 0))
      assert valid?(put(doc, ["audit", "top_issues"], []))
      assert valid?(update_in(doc, ["pages", Access.at(0)], &%{&1 | "passed_rules" => []}))
      assert valid?(update_in(doc, ["pages", Access.at(0)], &%{&1 | "passed_count" => 0}))
      assert valid?(%{doc | "findings" => [], "rule_occurrences" => [], "criteria" => []})
      display = doc["findings"] |> hd() |> Map.fetch!("display")
      no_texts = %{display | "who_is_affected" => nil, "how_to_fix" => nil}
      assert valid?(finding(doc, 0, "display", no_texts))

      # Ausente não é o mesmo que nulo: todo campo é obrigatório.
      assert invalid?(update_in(doc, ["pages", Access.at(1)], &Map.delete(&1, "passed_rules")))

      assert invalid?(update_in(doc, ["audit"], &Map.delete(&1, "score")))
    end

    test "CA2.5: campos privados e campos a mais são recusados em todo nível" do
      doc = document()

      for {path, key} <- [
            {["audit"], "requester_ip_hash"},
            {["audit"], "idempotency_key"},
            {["audit"], "expires_at"},
            {["findings", Access.at(0)], "raw"},
            {["findings", Access.at(0)], "crop_path"},
            {["findings", Access.at(0)], "audit_id"},
            {["findings", Access.at(0), "display"], "extra"},
            {["pages", Access.at(0)], "tasks"},
            {["pages", Access.at(0), "passed_rules", Access.at(0)], "nodes"},
            {["audit", "top_issues", Access.at(0)], "extra"},
            {["catalogs"], "secret"},
            {[], "jobs"}
          ] do
        tampered =
          if path == [],
            do: Map.put(doc, key, "x"),
            else: update_in(doc, path, &Map.put(&1, key, "x"))

        assert invalid?(tampered), "#{inspect(path)} aceitou #{key}"
      end
    end

    test "limites existentes: HTML até 2 KB, pontuação, confiança, versão, estado e UTC" do
      doc = document()

      assert valid?(finding(doc, 0, "html_snippet", String.duplicate("a", 2048)))
      assert invalid?(finding(doc, 0, "html_snippet", String.duplicate("a", 2049)))
      assert invalid?(put(doc, ["audit", "score"], 101))
      assert invalid?(put(doc, ["audit", "score"], -1))
      assert invalid?(finding(doc, 1, "confidence", 1.5))
      assert invalid?(put(doc, ["schema_version"], "2"))
      assert invalid?(put(doc, ["locale"], "en"))
      assert invalid?(put(doc, ["audit", "status"], "running"))
      assert invalid?(put(doc, ["exported_at"], "2026-12-03T09:00:00-03:00"))
      assert invalid?(put(doc, ["audit", "id"], String.upcase(@audit_id)))
      assert invalid?(finding(doc, 0, "help_url", "javascript:alert(1)"))
      assert invalid?(finding(doc, 0, "severity", "critico"))
      assert invalid?(put(doc, ["disclaimer"], ""))
    end

    test "quem é afetado: só as formas do relatório" do
      doc = document()
      display = doc["findings"] |> hd() |> Map.fetch!("display")

      for invalid <- [
            %{"kind" => "criteria", "items" => []},
            %{"kind" => "finding", "text" => ""},
            %{"kind" => "axe", "text" => "x"},
            %{"kind" => "finding", "items" => []},
            "texto solto"
          ] do
        assert invalid?(finding(doc, 0, "display", %{display | "who_is_affected" => invalid})),
               inspect(invalid)
      end

      assert invalid?(
               finding(doc, 0, "display", %{display | "title" => %{"text" => "x", "lang" => "pt"}})
             )
    end

    test "todo critério do catálogo compilado cabe no documento" do
      doc = put(document(), ["criteria"], json(Rampa.Wcag.all()))

      assert ExportSchema.validate(doc) == :ok
    end

    test "todo código de erro de página e de auditoria cabe no documento" do
      doc = document()

      for code <- ErrorCodes.page() do
        error = %{"code" => Atom.to_string(code), "message" => "Mensagem."}
        assert valid?(put(doc, ["audit", "error"], error)), "#{code}"
      end
    end
  end

  defp collect(%{} = map, key) do
    own = if Map.has_key?(map, key), do: [map[key]], else: []
    own ++ Enum.flat_map(Map.values(map), &collect(&1, key))
  end

  defp collect(list, key) when is_list(list), do: Enum.flat_map(list, &collect(&1, key))
  defp collect(_other, _key), do: []

  # Cada nó de schema que descreve um objeto (com `properties` ou `type` que inclui "object").
  defp objects(%{} = map) do
    type = List.wrap(map["type"])
    own = if Map.has_key?(map, "properties") or "object" in type, do: [map], else: []

    nested =
      map
      |> Map.drop(["properties", "definitions"])
      |> Map.values()
      |> Enum.flat_map(&objects/1)

    children =
      for key <- ["properties", "definitions"],
          %{} = group <- [map[key]],
          value <- Map.values(group),
          node <- objects(value),
          do: node

    own ++ nested ++ children
  end

  defp objects(list) when is_list(list), do: Enum.flat_map(list, &objects/1)
  defp objects(_other), do: []
end
