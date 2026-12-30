defmodule Rampa.Audits.Export do
  @moduledoc """
  Exportação do relatório completo em JSON (RF-RA016), no formato de
  `shared/export/report-v1.schema.json` (`Rampa.Audits.ExportSchema`).

  ## Fluxo (`run/4`)

  O processo HTTP que pede a exportação é o dono dela:

    1. confere o UUID e, fora da vaga, se a auditoria existe e está `completed` (404 e 409 sem
       ocupar a exportação da instância);
    2. reserva a vaga única com o caminho de um arquivo novo (`Rampa.Audits.Export.Coordinator`);
       ocupada: `export_unavailable`;
    3. pede ao coordenador o gerador (`generate/3`, em processo separado e monitorado) e espera o
       resultado até `:prepare_timeout_ms`. Vencido o prazo, o gerador é encerrado e aguardado, o
       arquivo é apagado e a resposta é 503, pela conexão ainda aberta;
    4. com o arquivo completo, fechado e sincronizado, e a transação concluída, faz a passagem
       atômica para o envio (`begin_transfer/1`) e só então chama `deliver` (que define os
       cabeçalhos e envia o arquivo com `Content-Length`). O prazo de envio é do coordenador;
    5. sempre, em sucesso, falha ou exceção, libera a vaga, o que apaga o arquivo.

  ## Leitura consistente (`generate/3`)

  Uma transação `REPEATABLE READ READ ONLY`, com o isolamento definido antes da primeira leitura:
  o resumo, as páginas, as ocorrências, os critérios e o cursor dos achados enxergam o mesmo
  instante. Uma limpeza da retenção que confirme durante a geração não muda o documento: ele sai
  inteiro, do instante da primeira leitura. Antes da primeira leitura, a auditoria apagada é 404.

  Os achados são lidos por cursor (`Repo.stream`, `max_rows` de `:batch_size`, 250), em ordem de
  `inserted_at` e `id`, e cada lote é codificado e escrito no arquivo antes do próximo: a memória
  não cresce com a auditoria. Toda consulta filtra pelo id da auditoria. Totais e ocorrências
  saem das contagens únicas do relatório (`Rampa.Audits.Report`, `Rampa.Audits.FindingCounts`),
  sem detalhe por achado.

  ## Projeção

  Os campos públicos vêm do projetor (`Rampa.Audits.Export.Projector`), o mesmo das respostas da
  API (`RampaWeb.ExportJSON`): o domínio não conhece a camada web, e a lista de campos públicos
  tem uma fonte só. A apresentação localizada (`display`) sai de
  `Rampa.Audits.ReportPresentation`; aviso, rótulo e títulos de reserva, de
  `Rampa.Audits.ReportTexts`. Critérios e catálogos entram uma vez no documento.

  ## Configuração (`config :rampa, :export`)

    * `:dir`: diretório dedicado dos arquivos efêmeros (em produção, o volume `/app/exports`);
    * `:prepare_timeout_ms` (60 s) e `:transfer_timeout_ms` (120 s);
    * `:batch_size` (250) e `:reserve_bytes` (64 MiB);
    * `:disk`: o `Rampa.Audits.Export.Disk` (padrão `Rampa.Audits.Export.Df`);
    * `:probe`: só em teste, função chamada nos marcos da geração (`{:snapshot, id}` e
      `{:batch, n}`), para provar o isolamento e os prazos.
  """

  import Ecto.Query

  require Logger

  alias Rampa.Audits.{Audit, ExportSchema, Finding, Report, ReportPresentation, ReportTexts}
  alias Rampa.Audits.Export.{Coordinator, Spool}
  alias Rampa.{AxeMessages, CanonicalUUID, Repo, Wcag}

  @owners Rampa.Audits.Export.Owners

  @defaults [
    prepare_timeout_ms: 60_000,
    transfer_timeout_ms: 120_000,
    batch_size: 250,
    reserve_bytes: 64 * 1024 * 1024,
    disk: Rampa.Audits.Export.Df,
    probe: nil
  ]

  @severities Finding.severities()

  @type error :: :audit_not_found | :export_not_ready | :export_unavailable | :internal_error
  @type transfer :: %{audit_id: Ecto.UUID.t(), path: Path.t(), size: non_neg_integer()}

  defmodule Projector do
    @moduledoc """
    Campos públicos do documento exportado, os mesmos das respostas da API. Implementado na
    camada web (`RampaWeb.ExportJSON`).
    """

    @doc "Resumo público da auditoria (o de `GET /api/audits/:id`)."
    @callback audit(Rampa.Audits.Report.summary()) :: map()

    @doc "Página com as regras aprovadas (o de `GET /api/audits/:id/pages/:page_id`)."
    @callback page(Rampa.Audits.Report.page_summary()) :: map()

    @doc "Campos públicos do detalhe de um achado, sem página nem ocorrências."
    @callback finding(Rampa.Audits.Finding.t(), axe_version :: String.t() | nil) :: map()
  end

  @doc "Um valor de `config :rampa, :export`, com os padrões."
  @spec config(atom()) :: term()
  def config(key) do
    :rampa
    |> Application.get_env(:export, [])
    |> Keyword.get_lazy(key, fn -> Keyword.fetch!(@defaults, key) end)
  end

  ## Fluxo do dono

  @doc """
  Prepara o relatório da auditoria e, com o arquivo completo, chama `deliver` com o caminho, o
  tamanho e o UUID canônico. Devolve `{:ok, resultado de deliver}` ou o erro do contrato.
  """
  @spec run(String.t(), module(), (transfer() -> result)) :: {:ok, result} | {:error, error()}
        when result: term()
  def run(audit_id, projector, deliver) when is_function(deliver, 1) do
    with {:ok, uuid} <- cast(audit_id),
         :ok <- precheck(uuid) do
      # O probe é lido uma vez, aqui, no processo dono, e viaja com o gerador: o gerador não
      # consulta mais a config global (que outro teste pode restaurar a qualquer momento).
      probe = config(:probe)
      owned(fn -> reserve_and_run(uuid, projector, deliver, probe) end)
    end
  end

  defp cast(audit_id) do
    case CanonicalUUID.cast(audit_id) do
      {:ok, uuid} -> {:ok, uuid}
      :error -> {:error, :audit_not_found}
    end
  end

  # Fora da vaga: 404 e 409 não ocupam a exportação da instância. A decisão que vale é a do
  # snapshot, dentro da geração.
  defp precheck(uuid) do
    case Repo.one(from a in Audit, where: a.id == ^uuid, select: a.status) do
      nil -> {:error, :audit_not_found}
      :completed -> :ok
      _other -> {:error, :export_not_ready}
    end
  end

  # O dono fica registrado durante toda a exportação: um coordenador reiniciado o encontra.
  defp owned(fun) do
    {:ok, _owner} = Registry.register(@owners, :owner, nil)

    try do
      fun.()
    after
      Registry.unregister(@owners, :owner)
    end
  end

  defp reserve_and_run(uuid, projector, deliver, probe) do
    path = Spool.new_path(config(:dir))

    case Coordinator.acquire(path) do
      {:ok, lease} ->
        try do
          prepare_and_send(lease, uuid, path, projector, deliver, probe)
        after
          Coordinator.release(lease)
        end

      {:error, :busy} ->
        {:error, :export_unavailable}
    end
  end

  defp prepare_and_send(lease, uuid, path, projector, deliver, probe) do
    owner = self()

    generator = fn ->
      send(owner, {:export_generated, lease, generate(uuid, path, projector, probe)})
    end

    with {:ok, pid} <- start_generator(lease, generator),
         {:ok, size} <- await_generator(lease, pid),
         :ok <- begin_transfer(lease) do
      {:ok, deliver.(%{audit_id: uuid, path: path, size: size})}
    end
  end

  # Lease que deixou de valer ou gerador que não iniciou: passageiro, dá para tentar de novo.
  defp start_generator(lease, generator) do
    case Coordinator.start_generator(lease, generator) do
      {:ok, pid} -> {:ok, pid}
      {:error, :stale} -> {:error, :export_unavailable}
    end
  end

  defp await_generator(lease, pid) do
    ref = Process.monitor(pid)

    receive do
      {:export_generated, ^lease, result} ->
        Process.demonitor(ref, [:flush])
        result

      {:DOWN, ^ref, :process, ^pid, reason} ->
        Logger.error("exportação: o gerador terminou sem resultado: #{inspect(reason)}")
        {:error, :internal_error}
    after
      config(:prepare_timeout_ms) ->
        Process.demonitor(ref, [:flush])
        Logger.warning("exportação: prazo de preparação vencido")
        # Encerra o gerador e espera o término antes de responder; o `after` do chamador
        # libera de novo, sem efeito.
        Coordinator.release(lease)
        {:error, :export_unavailable}
    end
  end

  defp begin_transfer(lease) do
    case Coordinator.begin_transfer(lease) do
      :ok -> :ok
      {:error, :stale} -> {:error, :export_unavailable}
    end
  end

  ## Geração

  @doc """
  Gera o documento em `path` (arquivo novo) numa leitura consistente da auditoria. Devolve o
  tamanho do arquivo completo, fechado e sincronizado, ou o erro do contrato. Roda no processo
  gerador; os testes de domínio também chamam direto.
  """
  @spec generate(Ecto.UUID.t(), Path.t(), module(), (term() -> term()) | nil) ::
          {:ok, non_neg_integer()} | {:error, error()}
  def generate(uuid, path, projector, probe \\ nil) do
    with {:ok, spool} <-
           Spool.open(path, disk: config(:disk), reserve_bytes: config(:reserve_bytes)) do
      result =
        Repo.transact(fn -> {:ok, snapshot(uuid, spool, projector, probe)} end,
          timeout: :infinity
        )

      case result do
        {:ok, spool} ->
          Spool.finish(spool)

        {:error, reason} ->
          Spool.abort(spool)
          {:error, reason}
      end
    end
  end

  defp snapshot(uuid, spool, projector, probe) do
    # Antes de qualquer leitura: todas as consultas abaixo enxergam o mesmo instante.
    Repo.query!("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")

    summary =
      case Report.summary(uuid) do
        {:ok, %{audit: %Audit{status: :completed}} = summary} -> summary
        {:ok, _not_completed} -> Repo.rollback(:export_not_ready)
        {:error, :audit_not_found} -> Repo.rollback(:audit_not_found)
      end

    pages = Report.export_pages(uuid)
    occurrences = rule_occurrences(uuid)
    criteria_ids = criteria_ids(uuid, pages)
    probe(probe, {:snapshot, uuid})

    spool
    |> write!(header(summary, pages, projector))
    |> write_findings(uuid, axe_versions(pages), projector, probe)
    |> write!(trailer(occurrences, criteria_ids))
  end

  defp header(summary, pages, projector) do
    [
      "{",
      field("schema_version", ExportSchema.version()),
      ",",
      field("exported_at", DateTime.utc_now()),
      ",",
      field("locale", "pt-BR"),
      ",",
      field("disclaimer", ReportTexts.disclaimer()),
      ",",
      field("score_label", ReportTexts.score_label()),
      ",",
      field("audit", projector.audit(summary)),
      ~s(,"pages":[),
      pages |> Enum.map(&encode(page(&1, projector))) |> Enum.intersperse(","),
      ~s(],"findings":[)
    ]
  end

  defp page(page_summary, projector) do
    page = projector.page(page_summary)

    case page.passed_rules do
      nil ->
        page

      rules ->
        %{
          page
          | passed_rules:
              Enum.map(rules, &Map.put(&1, :display, ReportPresentation.passed_rule_display(&1)))
        }
    end
  end

  defp write_findings(spool, uuid, axe_versions, projector, probe) do
    batch_size = config(:batch_size)

    query =
      from f in Finding,
        where: f.audit_id == ^uuid,
        order_by: [asc: f.inserted_at, asc: f.id]

    {spool, _batches} =
      query
      |> Repo.stream(max_rows: batch_size)
      |> Stream.chunk_every(batch_size)
      |> Enum.reduce({spool, 0}, fn batch, {spool, index} ->
        encoded =
          Enum.map(batch, fn finding ->
            projected = projector.finding(finding, Map.get(axe_versions, finding.page_id))
            encode(Map.put(projected, :display, ReportPresentation.finding_display(projected)))
          end)

        separator = if index == 0, do: [], else: ","
        spool = write!(spool, [separator | Enum.intersperse(encoded, ",")])
        probe(probe, {:batch, index + 1})
        {spool, index + 1}
      end)

    spool
  end

  defp trailer(occurrences, criteria_ids) do
    [
      ~s(],),
      field("rule_occurrences", occurrences),
      ",",
      field("criteria", ReportPresentation.known_criteria(criteria_ids)),
      ",",
      field("catalogs", catalogs()),
      "}"
    ]
  end

  defp catalogs do
    %{
      wcag: %{content_version: Wcag.content_version(), sources: Wcag.sources()},
      axe_messages: %{
        content_version: AxeMessages.content_version(),
        editorial_version: AxeMessages.editorial_version(),
        source: AxeMessages.source()
      }
    }
  end

  defp rule_occurrences(uuid) do
    Repo.all(
      from o in subquery(Report.rule_occurrences(uuid)),
        order_by: [asc: o.rule_id, asc: o.source, asc: o.needs_review, asc: o.page_id],
        select: %{
          page_id: o.page_id,
          rule_id: o.rule_id,
          source: o.source,
          needs_review: o.needs_review,
          severity_rank: o.severity_rank,
          findings: o.findings,
          occurrences: o.occurrences
        }
    )
    |> Enum.map(fn row ->
      row
      |> Map.delete(:severity_rank)
      |> Map.put(:severity, Enum.at(@severities, row.severity_rank))
    end)
  end

  # Números de critério citados pelos achados (no banco) e pelas regras aprovadas das páginas.
  defp criteria_ids(uuid, pages) do
    from_findings =
      Repo.all(
        from f in Finding,
          where: f.audit_id == ^uuid,
          distinct: true,
          select: fragment("unnest(?)", f.wcag_criteria)
      )

    from_passed =
      for %{page: %{passed_rules: [_ | _] = rules}} <- pages,
          rule <- rules,
          id <- List.wrap(rule["wcag_criteria"]),
          is_binary(id),
          do: id

    Enum.uniq(from_findings ++ from_passed)
  end

  defp axe_versions(pages), do: Map.new(pages, &{&1.page.id, &1.page.axe_version})

  defp write!(spool, iodata) do
    case Spool.write(spool, iodata) do
      {:ok, spool} -> spool
      {:error, reason} -> Repo.rollback(reason)
    end
  end

  defp field(key, value), do: [Jason.encode_to_iodata!(key), ":", encode(value)]

  defp encode(value), do: Jason.encode_to_iodata!(value)

  defp probe(nil, _event), do: :ok
  defp probe(fun, event) when is_function(fun, 1), do: fun.(event)
end
