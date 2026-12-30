defmodule Rampa.Audits.ReportTexts do
  @moduledoc """
  Textos do relatório que o backend escreve (RF-RA016: o documento exportado em JSON), num
  lugar só, como os da interface ficam em `frontend/src/i18n/pt-BR.ts`. Os mesmos textos, nas
  mesmas palavras: o arquivo exportado não pode dizer outra coisa que a tela.

    * `disclaimer/0`: o aviso fixo do RF-RA005;
    * `score_label/0`: o rótulo da pontuação (PRD §10.6), nunca "nota de acessibilidade" nem
      "conformidade";
    * `rule_title/1`: o título de reserva de uma regra sem tradução nem `help`;
    * `criterion_label/2`: número e título de um critério WCAG ("1.1.1 Conteúdo Não Textual").
  """

  @disclaimer "A verificação automática não garante conformidade e não substitui a avaliação " <>
                "com pessoas e tecnologias assistivas."

  @score_label "Indicador de problemas encontrados automaticamente"

  @doc "Aviso fixo do RF-RA005 sobre os limites da verificação automática."
  @spec disclaimer() :: String.t()
  def disclaimer, do: @disclaimer

  @doc "Rótulo da pontuação (PRD §10.6)."
  @spec score_label() :: String.t()
  def score_label, do: @score_label

  @doc "Título de reserva de uma regra: \"Regra <id>\"."
  @spec rule_title(String.t()) :: String.t()
  def rule_title(rule_id), do: "Regra #{rule_id}"

  @doc "Rótulo curto de um critério: número e título."
  @spec criterion_label(String.t(), String.t()) :: String.t()
  def criterion_label(id, title), do: "#{id} #{title}"
end
