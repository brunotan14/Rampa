import Config

# Configure your database
#
# The MIX_TEST_PARTITION environment variable can be used
# to provide built-in test partitioning in CI environment.
# Run `mix help test` for more information.
config :rampa, Rampa.Repo,
  username: "postgres",
  password: "postgres",
  hostname: "localhost",
  database: "rampa_test#{System.get_env("MIX_TEST_PARTITION")}",
  pool: Ecto.Adapters.SQL.Sandbox,
  # Mínimo de 20: o teste de concorrência da criação de auditorias usa conexões reais em paralelo.
  pool_size: max(System.schedulers_online() * 2, 20)

# We don't run a server during test. If one is required,
# you can enable the server option below.
config :rampa, RampaWeb.Endpoint,
  http: [ip: {127, 0, 0, 1}, port: 4002],
  secret_key_base: "0GnKUYT79YTf1mKHSZR/7G5aq9+1CSlDhs3p6zx23rLMX0vRsgk8ARDdtYQc6Hk5",
  server: false

# Jobs não rodam sozinhos nos testes; use Oban.Testing
config :rampa, Oban, testing: :manual

# Segredo do hash do IP (RF-RA002) fixo nos testes.
config :rampa, :ip_hash_secret, "test-ip-hash-secret-nao-usar-em-producao"

config :rampa, :scanner_client, Rampa.Scanner.ClientMock
config :rampa, :dns_resolver, Rampa.Security.ResolverMock

# Print only warnings and errors during test
config :logger, level: :warning

# Initialize plugs at runtime for faster test compilation
config :phoenix, :plug_init_mode, :runtime

# Sort query params output of verified routes for robust url comparisons
config :phoenix,
  sort_verified_routes_query_params: true

# Testes do `Rampa.Scanner.HTTP` respondem por `Req.Test`, sem rede
config :rampa, :scanner_req_options, plug: {Req.Test, Rampa.Scanner.HTTP}

# Build do frontend de mentira para os testes do fallback da SPA (`RampaWeb.Static`): o
# build de verdade só existe na imagem (`backend/Dockerfile`).
config :rampa, :static_from, Path.expand("../test/support/static", __DIR__)

# Exportação em JSON (RF-RA016): diretório próprio por partição, descartável. Os testes que
# precisam de prazos curtos ou de falta de espaço trocam os valores no próprio teste.
config :rampa, :export,
  dir: Path.join(System.tmp_dir!(), "rampa-exports-test#{System.get_env("MIX_TEST_PARTITION")}")
