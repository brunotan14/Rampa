defmodule Rampa.CompiledCatalogTest do
  @moduledoc """
  Carregamento comum dos catálogos compilados (`Rampa.CompiledCatalog`), usado por
  `Rampa.Wcag` e `Rampa.AxeMessages` (`specs/003-mensagens-axe-ptbr`, T004). Os erros daqui
  quebram a compilação: as mensagens precisam explicar o que fazer.
  """

  use ExUnit.Case, async: true

  alias Rampa.CompiledCatalog

  describe "read!/2 e schema!/2" do
    @describetag :tmp_dir

    test "decodifica o JSON", %{tmp_dir: dir} do
      path = Path.join(dir, "ok.json")
      File.write!(path, ~s({"a": [1, "dois"]}))

      assert CompiledCatalog.read!(path, "conteúdo de teste") == %{"a" => [1, "dois"]}
      assert CompiledCatalog.schema!(path, "de teste") == %{"a" => [1, "dois"]}
    end

    test "arquivo ausente é CompileError que pede shared/ ao lado de backend/", %{tmp_dir: dir} do
      path = Path.join(dir, "ausente.json")

      error =
        assert_raise CompileError, fn -> CompiledCatalog.read!(path, "conteúdo de teste") end

      assert Exception.message(error) =~ "conteúdo de teste não encontrado em #{path}"

      assert Exception.message(error) =~
               "o build do backend precisa de shared/ ao lado de backend/"

      error = assert_raise CompileError, fn -> CompiledCatalog.schema!(path, "de teste") end
      assert Exception.message(error) =~ "schema de teste não encontrado em #{path}"
    end

    test "JSON inválido é CompileError com o caminho", %{tmp_dir: dir} do
      path = Path.join(dir, "ruim.json")
      File.write!(path, "{ não é json")

      error =
        assert_raise CompileError, fn -> CompiledCatalog.read!(path, "conteúdo de teste") end

      assert Exception.message(error) =~ "#{path} não é um JSON válido"
    end
  end

  test "dir/1 aponta para shared/ do repositório" do
    assert File.dir?(CompiledCatalog.dir("wcag"))
    assert File.dir?(CompiledCatalog.dir("axe"))
    assert Path.basename(Path.dirname(CompiledCatalog.dir("axe"))) == "shared"
  end

  test "schema_errors/4 valida na raiz ou num fragmento, com arquivo e caminho" do
    root =
      ExJsonSchema.Schema.resolve(%{
        "type" => "object",
        "required" => ["a"],
        "properties" => %{"a" => %{"type" => "string"}},
        "definitions" => %{"N" => %{"type" => "integer"}}
      })

    assert CompiledCatalog.schema_errors(root, nil, "x.json", %{"a" => "ok"}) == []
    assert [error] = CompiledCatalog.schema_errors(root, nil, "x.json", %{"a" => 1})
    assert error =~ "x.json #/a: "

    fragment = ExJsonSchema.Schema.get_fragment!(root, "#/definitions/N")
    assert CompiledCatalog.schema_errors(root, fragment, "x.json", 1) == []
    assert [_] = CompiledCatalog.schema_errors(root, fragment, "x.json", "1")
  end

  test "text_errors/3 e duplicates/2" do
    item = %{"a" => "ok", "b" => " pontas ", "c" => "nul\u0000", "d" => "quebra\n"}

    assert CompiledCatalog.text_errors("onde", item, ~w(a b c d)) == [
             "onde: b tem espaço no começo ou no fim",
             "onde: c tem caractere de controle",
             "onde: d tem caractere de controle"
           ]

    assert CompiledCatalog.duplicates(~w(a b a c b a), &"#{&1} repetido") |> Enum.sort() ==
             ["a repetido", "b repetido"]
  end

  test "content_version/1: 12 hex, estável e sensível ao conteúdo" do
    version = CompiledCatalog.content_version(~s({"a":1}))

    assert version =~ ~r/^[0-9a-f]{12}$/
    assert CompiledCatalog.content_version(~s({"a":1})) == version
    assert CompiledCatalog.content_version([~s({"a"), ~s(:1})]) == version
    refute CompiledCatalog.content_version(~s({"a":2})) == version
  end

  test "unwrap!/2 devolve o valor ou levanta CompileError com todos os problemas" do
    assert CompiledCatalog.unwrap!({:ok, :valor}, "x") == :valor

    error =
      assert_raise CompileError, fn ->
        CompiledCatalog.unwrap!({:error, ["um", "dois"]}, "conteúdo inválido em shared/x")
      end

    assert Exception.message(error) =~ "conteúdo inválido em shared/x:\n  * um\n  * dois"
  end
end
