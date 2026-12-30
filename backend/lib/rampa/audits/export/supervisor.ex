defmodule Rampa.Audits.Export.Supervisor do
  @moduledoc """
  Supervisão da exportação em JSON (RF-RA016), `rest_for_one`, nesta ordem:

    1. `Rampa.Audits.Export.Owners` (`Registry`): os processos HTTP donos de uma exportação;
       sobrevive ao reinício do coordenador, para ele encontrar e encerrar os donos antigos;
    2. `Rampa.Audits.Export.Coordinator`: a vaga única da instância;
    3. `Rampa.Audits.Export.Tasks` (`Task.Supervisor`): os geradores.

  Se o coordenador cair, o supervisor de tarefas reinicia depois dele: os geradores antigos são
  encerrados antes de o coordenador novo voltar a aceitar pedidos, e ele mesmo encerra os donos
  antigos e limpa os arquivos órfãos na subida. Uma lease antiga nunca autoriza um envio.
  """

  use Supervisor

  def start_link(opts), do: Supervisor.start_link(__MODULE__, opts, name: __MODULE__)

  @impl true
  def init(_opts) do
    children = [
      {Registry, keys: :duplicate, name: Rampa.Audits.Export.Owners},
      Rampa.Audits.Export.Coordinator,
      {Task.Supervisor, name: Rampa.Audits.Export.Tasks}
    ]

    Supervisor.init(children, strategy: :rest_for_one)
  end
end
