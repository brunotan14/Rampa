defmodule Rampa.Audits.ReportPresentationTest do
  @moduledoc """
  Paridade da apresentação do relatório exportado (RF-RA016) com a interface: os mesmos casos de
  `frontend/src/axeMessages.test.ts` (`ruleTitle`, `fixGuidance`) e de
  `frontend/src/criteria.test.ts` (`whoIsAffected`), com o catálogo compilado.
  """

  use ExUnit.Case, async: true

  alias Rampa.Audits.{ReportPresentation, ReportTexts}
  alias Rampa.AxeMessages
  alias Rampa.Wcag

  @help "Images must have alternative text"

  setup_all do
    {:ok, alt} = AxeMessages.get("image-alt")
    {:ok, contrast} = AxeMessages.get("color-contrast")
    {:ok, c111} = Wcag.get("1.1.1")
    {:ok, c143} = Wcag.get("1.4.3")
    %{alt: alt, contrast: contrast, c111: c111, c143: c143}
  end

  describe "rule_title/3 (ruleTitle)" do
    test "CA1.1, CA2.2: regra do axe conhecida, achado ou aprovada: o título em português, sem lang",
         %{alt: alt} do
      for origin <- [:axe, :passed], help <- [@help, nil] do
        assert ReportPresentation.rule_title("image-alt", help, origin) == %{
                 text: alt.title,
                 lang: nil
               }
      end
    end

    test "CA3.1: regra fora do catálogo: help em inglês; sem help ou só espaços, 'Regra <id>'" do
      assert ReportPresentation.rule_title("regra-x", "Some rule", :axe) == %{
               text: "Some rule",
               lang: "en"
             }

      assert ReportPresentation.rule_title("regra-x", "Some rule", :passed) == %{
               text: "Some rule",
               lang: "en"
             }

      assert ReportPresentation.rule_title("regra-x", nil, :axe) == %{
               text: "Regra regra-x",
               lang: nil
             }

      assert ReportPresentation.rule_title("regra-x", "  ", :axe) == %{
               text: "Regra regra-x",
               lang: nil
             }
    end

    test "CA3.2: IA e heurística nunca recebem a tradução do axe nem lang en" do
      for origin <- [:ai, :heuristic] do
        assert ReportPresentation.rule_title("image-alt", "Texto alternativo genérico", origin) ==
                 %{text: "Texto alternativo genérico", lang: nil}

        assert ReportPresentation.rule_title("image-alt", nil, origin) ==
                 %{text: "Regra image-alt", lang: nil}
      end
    end
  end

  describe "fix_guidance/1 (fixGuidance)" do
    @axe %{rule_id: "image-alt", source: :axe, how_to_fix: nil, needs_review: false}

    test "CA1.1: regra do axe conhecida, sem orientação própria: a do catálogo", %{alt: alt} do
      assert ReportPresentation.fix_guidance(@axe) == %{text: alt.how_to_fix, review: false}
    end

    test "CA1.4: needs_review do axe: enquadrada como verificação", %{contrast: contrast} do
      assert ReportPresentation.fix_guidance(%{
               @axe
               | rule_id: "color-contrast",
                 needs_review: true
             }) ==
               %{text: contrast.how_to_fix, review: true}
    end

    test "a orientação própria tem precedência; vazia não conta", %{alt: alt} do
      assert ReportPresentation.fix_guidance(%{@axe | how_to_fix: "Própria."}) ==
               %{text: "Própria.", review: false}

      assert ReportPresentation.fix_guidance(%{@axe | how_to_fix: " "}).text == alt.how_to_fix
    end

    test "CA3.1: regra ausente do catálogo: nenhuma orientação inventada" do
      assert ReportPresentation.fix_guidance(%{@axe | rule_id: "regra-x"}) == nil
    end

    test "CA3.2: outra origem com o mesmo rule_id: só a própria, sem enquadramento de revisão" do
      assert ReportPresentation.fix_guidance(%{@axe | source: :heuristic, needs_review: true}) ==
               nil

      assert ReportPresentation.fix_guidance(%{
               @axe
               | source: :ai,
                 needs_review: true,
                 how_to_fix: "Da IA."
             }) ==
               %{text: "Da IA.", review: false}
    end
  end

  describe "who_is_affected/2 (whoIsAffected)" do
    test "CA2.1/CA2.2: sem texto do achado, o de cada critério conhecido, sem repetição e em ordem",
         %{c111: c111, c143: c143} do
      assert ReportPresentation.who_is_affected(nil, ["1.4.3", "1.1.1", "4.1.1", "1.1.1"]) == %{
               kind: "criteria",
               items: [
                 %{id: "1.1.1", label: "1.1.1 #{c111.title}", text: c111.who_is_affected},
                 %{id: "1.4.3", label: "1.4.3 #{c143.title}", text: c143.who_is_affected}
               ]
             }
    end

    test "CA2.5: o texto do próprio achado vence, sem espaços nas pontas" do
      assert ReportPresentation.who_is_affected(" Pessoas que usam leitor de tela. ", ["1.1.1"]) ==
               %{kind: "finding", text: "Pessoas que usam leitor de tela."}
    end

    test "CA2.3: sem texto do achado e sem critério conhecido, nada" do
      assert ReportPresentation.who_is_affected(nil, ["4.1.1"]) == nil
      assert ReportPresentation.who_is_affected("  ", []) == nil
    end
  end

  test "ordem numérica por componente: 1.4.5 antes de 1.4.10" do
    assert Enum.map(ReportPresentation.known_criteria(["1.4.10", "1.4.5", "4.1.1"]), & &1.id) ==
             ["1.4.5", "1.4.10"]
  end

  test "textos centralizados iguais aos da interface" do
    assert ReportTexts.rule_title("x") == "Regra x"

    assert ReportTexts.criterion_label("1.1.1", "Conteúdo Não Textual") ==
             "1.1.1 Conteúdo Não Textual"

    assert ReportTexts.score_label() == "Indicador de problemas encontrados automaticamente"

    # Os mesmos textos de `frontend/src/i18n/pt-BR.ts`, quando o frontend está ao lado.
    i18n = Path.expand("../../../../frontend/src/i18n/pt-BR.ts", __DIR__)

    if File.exists?(i18n) do
      source = File.read!(i18n)
      assert source =~ ReportTexts.disclaimer()
      assert source =~ ReportTexts.score_label()
      assert source =~ "`Regra ${rule}`"
    end
  end
end
