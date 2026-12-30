defmodule Rampa.Application do
  # See https://elixir.hexdocs.pm/Application.html
  # for more information on OTP Applications
  @moduledoc false

  use Application

  require Logger

  alias Rampa.Security.{Allowlist, IPHash, RuntimeEnv, TrustedProxies}

  @impl true
  def start(_type, _args) do
    env = startup_env()

    # RF-RA002: em produção, `SSRF_ALLOWLIST` preenchida impede a subida; sem
    # `IP_HASH_SECRET` ou com `TRUSTED_PROXIES` inválida, o app não sobe em nenhum ambiente.
    # A release `:e2e` sem o marcador `RAMPA_E2E=1` segue as regras de produção. RF-RA014:
    # `:retention_days` inválido também impede a subida.
    with :ok <- Allowlist.check_startup(env, Allowlist.hosts()),
         :ok <- Rampa.Audits.check_retention_startup(),
         :ok <- IPHash.check_startup(env, IPHash.secret()),
         :ok <- TrustedProxies.load(env, Application.get_env(:rampa, :trusted_proxies)) do
      start_children()
    end
  end

  defp startup_env do
    compiled = Application.fetch_env!(:rampa, :env)
    env = RuntimeEnv.effective(compiled, Application.get_env(:rampa, :e2e_marker))

    if compiled != env do
      Logger.warning(
        "release #{compiled} sem #{RuntimeEnv.marker_variable()}=1: valem as regras de produção"
      )
    end

    env
  end

  defp start_children do
    children = [
      RampaWeb.Telemetry,
      Rampa.Repo,
      {DNSCluster, query: Application.get_env(:rampa, :dns_cluster_query) || :ignore},
      {Phoenix.PubSub, name: Rampa.PubSub},
      # Tarefas sem link com quem chamou (ex.: consultas de DNS do `Resolver.Inet`).
      {Task.Supervisor, name: Rampa.TaskSupervisor},
      # Canais `audit:<id>` abertos por conexão (limite em `RampaWeb.AuditChannel`).
      {Registry, keys: :duplicate, name: RampaWeb.AuditChannel.Registry},
      {Oban, Application.fetch_env!(:rampa, Oban)},
      # Exportação em JSON (RF-RA016): vaga única, geradores e arquivos efêmeros.
      Rampa.Audits.Export.Supervisor,
      # Start to serve requests, typically the last entry
      # Origens do websocket (`PHX_ALLOWED_ORIGINS`): validadas antes do endpoint; inválidas
      # impedem a subida. Não fica processo vivo (`:ignore`).
      RampaWeb.Origins,
      RampaWeb.Endpoint
    ]

    # See https://elixir.hexdocs.pm/Supervisor.html
    # for other strategies and supported options
    opts = [strategy: :one_for_one, name: Rampa.Supervisor]
    Supervisor.start_link(children, opts)
  end

  # Tell Phoenix to update the endpoint configuration
  # whenever the application is updated.
  @impl true
  def config_change(changed, _new, removed) do
    RampaWeb.Endpoint.config_change(changed, removed)
    :ok
  end
end
