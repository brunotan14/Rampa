defmodule Rampa.Audits.ReportPresentation do
  @moduledoc """
  Apresentação localizada do relatório no backend (RF-RA007, RF-RA016): título, "Como
  corrigir", "Quem é afetado" e os critérios conhecidos, a partir dos catálogos compilados
  (`Rampa.AxeMessages`, `Rampa.Wcag`). Funções puras, sem banco.

  Seguem as mesmas precedências do relatório na interface (`frontend/src/axeMessages.ts` e
  `frontend/src/criteria.ts`, PRD §15), conferidas por testes de paridade:

    * **título**: a tradução só vale para o que vem do axe (achado de origem `axe` e regra
      aprovada); senão o `help` original (marcado como inglês quando é do axe); sem `help`, ou só
      com espaços, "Regra <id>" (`Rampa.Audits.ReportTexts`);
    * **como corrigir**: a orientação do próprio achado; senão a do catálogo, só para o axe;
      senão nenhuma. `review` é verdadeiro só para a ocorrência do axe que pede revisão;
    * **quem é afetado**: o texto do próprio achado; senão o de cada critério conhecido, sem
      repetição e em ordem numérica; senão `nil` (a seção não aparece);
    * **critérios**: só os do catálogo; número fora dele (4.1.1) fica só como número no achado.
  """

  alias Rampa.Audits.ReportTexts
  alias Rampa.AxeMessages
  alias Rampa.Wcag
  alias Rampa.Wcag.Catalog

  @type origin :: :axe | :ai | :heuristic | :passed
  @type title :: %{text: String.t(), lang: String.t() | nil}
  @type fix :: %{text: String.t(), review: boolean()}
  @type who ::
          %{kind: String.t(), text: String.t()}
          | %{kind: String.t(), items: [%{id: String.t(), label: String.t(), text: String.t()}]}

  @doc "Título de um achado ou de uma regra aprovada."
  @spec rule_title(String.t(), String.t() | nil, origin()) :: title()
  def rule_title(rule_id, help, origin) do
    case axe_message(rule_id, origin) do
      {:ok, message} ->
        %{text: message.title, lang: nil}

      :error ->
        if present?(help),
          do: %{text: help, lang: if(origin in [:ai, :heuristic], do: nil, else: "en")},
          else: %{text: ReportTexts.rule_title(rule_id), lang: nil}
    end
  end

  @doc "Orientação de \"Como corrigir\", ou `nil`."
  @spec fix_guidance(%{
          rule_id: String.t(),
          source: atom(),
          how_to_fix: String.t() | nil,
          needs_review: boolean()
        }) :: fix() | nil
  def fix_guidance(%{rule_id: rule_id, source: source, how_to_fix: own, needs_review: review}) do
    review = source == :axe and review

    cond do
      present?(own) ->
        %{text: own, review: review}

      match?({:ok, _}, axe_message(rule_id, source)) ->
        {:ok, message} = axe_message(rule_id, source)
        %{text: message.how_to_fix, review: review}

      true ->
        nil
    end
  end

  @doc "\"Quem é afetado\": do achado, dos critérios conhecidos ou `nil`."
  @spec who_is_affected(String.t() | nil, [String.t()]) :: who() | nil
  def who_is_affected(own, wcag_criteria) do
    if present?(own) do
      %{kind: "finding", text: String.trim(own)}
    else
      items =
        for criterion <- known_criteria(wcag_criteria),
            present?(criterion.who_is_affected),
            do: %{
              id: criterion.id,
              label: ReportTexts.criterion_label(criterion.id, criterion.title),
              text: criterion.who_is_affected
            }

      if items == [], do: nil, else: %{kind: "criteria", items: items}
    end
  end

  @doc """
  Apresentação de um achado já projetado com os campos públicos (`rule_id`, `source`, `help`,
  `how_to_fix`, `needs_review`, `who_is_affected`, `wcag_criteria`).
  """
  @spec finding_display(map()) :: %{
          title: title(),
          how_to_fix: fix() | nil,
          who_is_affected: who() | nil
        }
  def finding_display(finding) do
    %{
      title: rule_title(finding.rule_id, finding.help, finding.source),
      how_to_fix: fix_guidance(finding),
      who_is_affected: who_is_affected(finding.who_is_affected, finding.wcag_criteria)
    }
  end

  @doc "Apresentação de uma regra aprovada (sempre do axe)."
  @spec passed_rule_display(map()) :: %{title: title()}
  def passed_rule_display(rule), do: %{title: rule_title(rule.rule_id, rule.help, :passed)}

  @doc """
  Os critérios do catálogo entre os números informados, sem repetição e em ordem numérica por
  componente (1.4.5 antes de 1.4.10). Números fora do catálogo ficam de fora.
  """
  @spec known_criteria([String.t()]) :: [Catalog.criterion()]
  def known_criteria(ids) do
    ids
    |> Enum.uniq()
    |> Enum.flat_map(fn id ->
      case Wcag.get(id) do
        {:ok, criterion} -> [criterion]
        :error -> []
      end
    end)
    |> Enum.sort_by(&Catalog.sort_key(&1.id))
  end

  defp axe_message(rule_id, origin) when origin in [:axe, :passed], do: AxeMessages.get(rule_id)
  defp axe_message(_rule_id, _origin), do: :error

  defp present?(text) when is_binary(text), do: String.trim(text) != ""
  defp present?(_text), do: false
end
