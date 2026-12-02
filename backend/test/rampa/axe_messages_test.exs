defmodule Rampa.AxeMessagesTest do
  @moduledoc """
  Catálogo das mensagens do axe em português (RF-RA007, `specs/003-mensagens-axe-ptbr`). O
  conteúdo compilado é conferido contra listas escritas aqui, independentes do módulo; a
  validação da compilação é testada chamando `Rampa.AxeMessages.Catalog.build/1` com dados
  inválidos. A cobertura das regras que o axe-core resolvido roda é conferida no scanner
  (`scanner/test/axe-messages-coverage.test.ts`).
  """

  use ExUnit.Case, async: true

  alias Rampa.AxeMessages
  alias Rampa.AxeMessages.Catalog

  # As 64 regras que o axe-core 4.14.0 roda com `AXE_TAGS` (sem as `experimental` e
  # `deprecated`), na ordem do arquivo.
  @rules ~w(area-alt aria-allowed-attr aria-braille-equivalent aria-command-name
            aria-conditional-attr aria-deprecated-role aria-hidden-body aria-hidden-focus
            aria-input-field-name aria-meter-name aria-progressbar-name aria-prohibited-attr
            aria-required-attr aria-required-children aria-required-parent aria-roles
            aria-tab-name aria-toggle-field-name aria-tooltip-name aria-valid-attr
            aria-valid-attr-value autocomplete-valid avoid-inline-spacing blink button-name
            bypass color-contrast definition-list dlitem document-title duplicate-id-aria
            form-field-multiple-labels frame-focusable-content frame-title frame-title-unique
            html-has-lang html-lang-valid html-xml-lang-mismatch image-alt input-button-name
            input-image-alt label label-content-name-mismatch link-in-text-block link-name
            list listitem marquee meta-refresh meta-viewport nested-interactive
            no-autoplay-audio object-alt role-img-alt scrollable-region-focusable select-name
            server-side-image-map summary-name svg-img-alt target-size td-headers-attr
            th-has-data-cells valid-lang video-caption)

  # Sem entrada no locale pt_BR do axe-core 4.14.0: escritas pelo Rampa (NOTICE.md).
  @completed ~w(aria-braille-equivalent aria-conditional-attr aria-deprecated-role
                aria-prohibited-attr aria-tab-name summary-name target-size)

  # SC-005 / constituição II: o Rampa não certifica conformidade. Mesma lista do catálogo
  # WCAG (`test/rampa/wcag_test.exs`).
  @forbidden ~r/\b(conformidade|conformes?|cumprem?|certificad\w*)\b|(está|estão|é|são) acessíve(l|is)|site acessível|página acessível|100% acessível/iu

  # CA1.4: a orientação vale no nível da regra e também para a ocorrência que pede revisão;
  # não fala da ocorrência como problema certo ("Esta imagem não tem...", "o axe encontrou").
  @occurrence_claim ~r/\b(est[ea]s?|ess[ea]s?)\s+(elementos?|imagem|imagens|links?|botões|botão|campos?|páginas?|tabelas?|quadros?)\b|\b(foi|foram)\s+(encontrad|detectad|identificad)|\bo axe (encontrou|detectou)/iu

  # Glossário (`design/04-conteudo.md`): termos a evitar.
  @glossary_avoid ~r/\b(alt text|alt tag|usuári[oa]s?|violaç(ão|ões)|deficientes|portador(es|as)?)\b/iu

  defp doc, do: Catalog.read!(Catalog.messages_path())

  defp update_message(doc, rule_id, fun),
    do: update_in(doc["messages"], &Enum.map(&1, fn m -> update_if(m, rule_id, fun) end))

  defp update_if(%{"rule_id" => rule_id} = message, rule_id, fun), do: fun.(message)
  defp update_if(message, _rule_id, _fun), do: message

  defp build_errors(doc) do
    assert {:error, errors} = Catalog.build(doc)
    Enum.join(errors, "\n")
  end

  describe "conteúdo compilado" do
    test "SC-001 / FR-001: as 64 regras da varredura, cada uma com título e orientação" do
      assert length(@rules) == 64
      assert Enum.map(AxeMessages.all(), & &1.rule_id) == @rules

      for message <- AxeMessages.all(), field <- [:rule_id, :title, :how_to_fix] do
        value = Map.fetch!(message, field)
        assert is_binary(value) and String.trim(value) != "", "#{message.rule_id} sem #{field}"
      end
    end

    test "SC-001: as sete regras sem tradução no locale 4.14.0 foram completadas" do
      for rule_id <- @completed do
        assert {:ok, %{title: title, how_to_fix: how}} = AxeMessages.get(rule_id)
        assert title != "" and how != "", rule_id
      end

      assert {:ok, %{title: "Tamanho da área de toque"}} = AxeMessages.get("target-size")
    end

    test "FR-006: base editorial no locale pt_BR do axe-core 4.14.0, com licença MPL-2.0" do
      assert AxeMessages.source() == %{
               package: "axe-core",
               version: "4.14.0",
               locale: "pt_BR",
               license: "MPL-2.0"
             }

      assert AxeMessages.editorial_version() =~ ~r/^\d{4}-\d{2}-\d{2}(\.[1-9]\d*)?$/
    end

    test "CA1.1: image-alt com título e orientação em português" do
      assert {:ok, message} = AxeMessages.get("image-alt")
      assert message.title == "Texto alternativo das imagens"
      assert message.how_to_fix =~ "alt"
      assert message.how_to_fix =~ "leitor de tela"
    end

    test "CA3.1 / FR-004: regra fora do catálogo é :error, sem quebrar" do
      for rule_id <- ["regra-inexistente", "", "image-alt ", "IMAGE-ALT"] do
        assert AxeMessages.get(rule_id) == :error
      end

      for rule_id <- [nil, 1, :"image-alt", ["image-alt"]] do
        assert AxeMessages.get(rule_id) == :error
      end
    end

    test "FR-001: ordem crescente de rule_id, sem repetição" do
      ids = Enum.map(AxeMessages.all(), & &1.rule_id)
      assert ids == Enum.sort(ids)
      assert ids == Enum.uniq(ids)
    end

    test "CA2.4 / SC-005: título e orientação sem afirmar conformidade" do
      offenders =
        for message <- AxeMessages.all(),
            field <- [:title, :how_to_fix],
            Regex.match?(@forbidden, Map.fetch!(message, field)),
            do: {message.rule_id, field}

      assert offenders == []
    end

    test "CA1.4: a orientação não trata a ocorrência como problema certo" do
      offenders =
        for message <- AxeMessages.all(),
            field <- [:title, :how_to_fix],
            Regex.match?(@occurrence_claim, Map.fetch!(message, field)),
            do: {message.rule_id, field}

      assert offenders == []

      for text <- [
            "Esta imagem não tem texto alternativo.",
            "Este botão está sem nome.",
            "Foram encontrados 3 links.",
            "O axe encontrou um problema."
          ] do
        assert Regex.match?(@occurrence_claim, text), text
      end

      refute Regex.match?(@occurrence_claim, "Dê a cada imagem um texto alternativo.")
    end

    test "FR-006: glossário do Rampa nos textos" do
      offenders =
        for message <- AxeMessages.all(),
            field <- [:title, :how_to_fix],
            Regex.match?(@glossary_avoid, Map.fetch!(message, field)),
            do: {message.rule_id, field}

      assert offenders == []
      assert Regex.match?(@glossary_avoid, "O usuário não vê o alt text.")
    end

    test "FR-001: títulos curtos, sem ponto final; orientações terminam com ponto" do
      for message <- AxeMessages.all() do
        assert String.length(message.title) <= 60, message.rule_id
        refute String.ends_with?(message.title, "."), message.rule_id
        assert String.ends_with?(message.how_to_fix, "."), message.rule_id
      end
    end

    test "content_version tem 12 hex e é derivado das mensagens servidas" do
      assert AxeMessages.content_version() =~ ~r/^[0-9a-f]{12}$/
      assert AxeMessages.content_version() == Catalog.content_version(AxeMessages.all())

      assert {:ok, again} = Catalog.build(doc())
      assert again.content_version == AxeMessages.content_version()
      assert again.body == AxeMessages.body()
    end

    test "content_version muda com rule_id, título ou orientação, e só com eles" do
      doc = doc()

      changed =
        for {field, value} <- [
              {"title", "Outro título"},
              {"how_to_fix", "Outra orientação."},
              {"rule_id", "area-alt-outra"}
            ] do
          assert {:ok, %{content_version: version}} =
                   Catalog.build(update_message(doc, "area-alt", &Map.put(&1, field, value)))

          version
        end

      assert length(Enum.uniq([AxeMessages.content_version() | changed])) == 4

      # A base e a revisão editorial não são servidas: não mudam a versão.
      same =
        doc
        |> put_in(["source", "version"], "4.13.0")
        |> Map.put("editorial_version", "2027-01-01")

      assert {:ok, %{content_version: version, body: body}} = Catalog.build(same)
      assert version == AxeMessages.content_version()
      assert body == AxeMessages.body()
    end

    test "corpo pré-codificado com as chaves na ordem do contrato" do
      ordered = Jason.decode!(AxeMessages.body(), objects: :ordered_objects)
      keys = fn object -> Enum.map(object.values, &elem(&1, 0)) end

      assert keys.(ordered) == ~w(content_version messages)

      for message <- ordered["messages"],
          do: assert(keys.(message) == ~w(rule_id title how_to_fix))

      body = Jason.decode!(AxeMessages.body())
      assert body["content_version"] == AxeMessages.content_version()
      assert body["messages"] == AxeMessages.all() |> Jason.encode!() |> Jason.decode!()
      refute Map.has_key?(body, "source")
      refute Map.has_key?(body, "editorial_version")
    end
  end

  describe "validação da compilação (Catalog.build/1)" do
    test "o arquivo real passa" do
      assert {:ok, %{messages: messages}} = Catalog.build(doc())
      assert length(messages) == 64
    end

    test "FR-001: título de 80 e orientação de 400 grafemas são aceitos" do
      title = String.duplicate("e\u0301", 80)
      how_to_fix = String.duplicate("x", 399) <> "."

      content =
        update_message(
          doc(),
          "image-alt",
          &Map.merge(&1, %{"title" => title, "how_to_fix" => how_to_fix})
        )

      assert {:ok, %{messages: messages}} = Catalog.build(content)

      assert %{title: ^title, how_to_fix: ^how_to_fix} =
               Enum.find(messages, &(&1.rule_id == "image-alt"))
    end

    test "fora do schema: não é objeto, campo faltando ou a mais, lista vazia" do
      doc = doc()

      assert {:error, [_ | _]} = Catalog.build(nil)
      assert {:error, [_ | _]} = Catalog.build([])
      assert build_errors(Map.delete(doc, "source")) =~ "messages.pt-BR.json"
      assert build_errors(Map.delete(doc, "editorial_version")) =~ "messages.pt-BR.json"
      assert build_errors(Map.put(doc, "extra", 1)) =~ "messages.pt-BR.json"
      assert build_errors(Map.put(doc, "messages", [])) =~ "messages.pt-BR.json #/messages"

      no_title = update_message(doc, "image-alt", &Map.delete(&1, "title"))
      assert build_errors(no_title) =~ "messages.pt-BR.json #/messages/"

      extra = update_message(doc, "image-alt", &Map.put(&1, "help", "Images must..."))
      assert build_errors(extra) =~ "messages.pt-BR.json #/messages/"

      not_axe = put_in(doc, ["source", "package"], "outro")
      assert build_errors(not_axe) =~ "#/source/package"

      bad_version = Map.put(doc, "editorial_version", "29/11/2026")
      assert build_errors(bad_version) =~ "#/editorial_version"
    end

    test "FR-001: rule_id vazio ou fora do formato" do
      doc = doc()

      for rule_id <- ["", "Image-Alt", "image_alt", "-image", "image alt", nil, 1] do
        bad = update_message(doc, "area-alt", &Map.put(&1, "rule_id", rule_id))
        assert build_errors(bad) =~ "#/messages/0/rule_id", inspect(rule_id)
      end

      long = update_message(doc, "area-alt", &Map.put(&1, "rule_id", String.duplicate("a", 129)))
      assert build_errors(long) =~ "#/messages/0/rule_id"
    end

    test "FR-001: rule_id repetido" do
      doc = doc()
      [first | _] = doc["messages"]
      dup = update_in(doc["messages"], &[first | &1])

      assert build_errors(dup) =~ "messages.pt-BR.json: regra area-alt repetida"
    end

    test "FR-001: mensagens fora da ordem de rule_id" do
      doc = doc()
      reversed = update_in(doc["messages"], &Enum.reverse/1)
      assert build_errors(reversed) =~ "fora de ordem"

      [a, b | rest] = doc["messages"]
      swapped = Map.put(doc, "messages", [b, a | rest])

      assert build_errors(swapped) ==
               "messages.pt-BR.json: regra area-alt fora de ordem (depois de " <>
                 "aria-allowed-attr); as mensagens ficam em ordem crescente de rule_id"
    end

    test "FR-001: título ou orientação vazios, só com espaço ou longos demais" do
      doc = doc()

      for field <- ~w(title how_to_fix) do
        empty = update_message(doc, "image-alt", &Map.put(&1, field, ""))
        assert build_errors(empty) =~ "/#{field}"

        blank = update_message(doc, "image-alt", &Map.put(&1, field, "   "))
        assert build_errors(blank) =~ "regra image-alt: #{field} tem espaço no começo ou no fim"

        padded = update_message(doc, "image-alt", &Map.put(&1, field, " Texto."))
        assert build_errors(padded) =~ "regra image-alt: #{field} tem espaço no começo ou no fim"

        nul = update_message(doc, "image-alt", &Map.put(&1, field, "Tex\u0000to."))
        assert build_errors(nul) =~ "regra image-alt: #{field} tem caractere de controle"

        null = update_message(doc, "image-alt", &Map.put(&1, field, nil))
        assert build_errors(null) =~ "/#{field}"
      end

      long_title =
        update_message(doc, "image-alt", &Map.put(&1, "title", String.duplicate("a", 81)))

      assert build_errors(long_title) =~ "/title"

      long_how =
        update_message(doc, "image-alt", &Map.put(&1, "how_to_fix", String.duplicate("a", 401)))

      assert build_errors(long_how) =~ "/how_to_fix"
    end

    test "acumula todos os problemas numa só mensagem" do
      doc = doc()
      [first | _] = doc["messages"]

      bad =
        doc
        |> update_message("image-alt", &Map.put(&1, "title", " Título"))
        |> update_message("label", &Map.put(&1, "how_to_fix", "Texto\n"))
        |> update_in(["messages"], &(&1 ++ [first]))

      assert {:error, errors} = Catalog.build(bad)
      # Título, orientação, repetição e a ordem quebrada pelo item repetido no fim.
      assert length(errors) == 4
    end
  end
end
