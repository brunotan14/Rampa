defmodule Rampa.Audits.Score do
  @moduledoc false
  # Pontuação da auditoria (RF-RA005, PRD §10.6). Privado ao contexto: só `Rampa.Audits`
  # chama, na transação que conclui a auditoria (`settle`), com ela travada.
  #
  #   * por página `done`: 100 menos o peso de cada **regra distinta** (10 crítica, 5 séria,
  #     2 moderada, 1 menor), com mínimo 0. Só entram os achados do axe confirmados
  #     (`source = axe` e `needs_review = false`): IA, heurística e pendentes de revisão ficam
  #     fora (PRD §10.6 e §15), mesmo que a IA tenha sido confirmada manualmente. O filtro vem
  #     **antes** do agrupamento por `(page_id, rule_id)`: uma ocorrência inelegível nunca
  #     define o peso da regra. A regra vale pela maior severidade elegível (o menor
  #     `severity_rank`, coluna gerada: 0 = critical ... 3 = minor). Regras aprovadas ficam em
  #     `pages.passed_rules` e não entram;
  #   * da auditoria: média das páginas `done` (inclusive as sem achado, que valem 100), em
  #     `numeric` exato, arredondada uma vez no fim, com meio ponto para cima
  #     (`round(numeric)` do PostgreSQL afasta o .5 do zero). Páginas que falharam ou não
  #     terminaram ficam fora;
  #   * sem página `done`: `nil`.
  #
  # Uma instrução SQL só, limitada à auditoria pelos índices `findings (audit_id)` e
  # `pages (audit_id, url)`: o banco devolve um inteiro, sem trazer achados para o Phoenix.

  import Ecto.Query

  alias Rampa.Audits.{Finding, Page}
  alias Rampa.Repo

  @doc false
  @spec compute(Ecto.UUID.t()) :: 0..100 | nil
  def compute(audit_id), do: Repo.one(query(audit_id))

  @doc false
  # Pública só para a medição (`EXPLAIN`) e os testes.
  @spec query(Ecto.UUID.t()) :: Ecto.Query.t()
  def query(audit_id) do
    rules =
      from f in Finding,
        where: f.audit_id == ^audit_id and f.source == :axe and f.needs_review == false,
        group_by: [f.page_id, f.rule_id],
        select: %{
          page_id: f.page_id,
          weight:
            fragment(
              "CASE min(?) WHEN 0 THEN 10 WHEN 1 THEN 5 WHEN 2 THEN 2 WHEN 3 THEN 1 END",
              f.severity_rank
            )
        }

    penalties =
      from r in subquery(rules),
        group_by: r.page_id,
        select: %{page_id: r.page_id, penalty: sum(r.weight)}

    from p in Page,
      left_join: pen in subquery(penalties),
      on: pen.page_id == p.id,
      where: p.audit_id == ^audit_id and p.status == :done,
      select: fragment("round(avg(greatest(0, 100 - coalesce(?, 0))))::integer", pen.penalty)
  end
end
