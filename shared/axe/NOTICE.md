# Atribuição e manutenção do conteúdo de `shared/axe/`

## Fonte

Os títulos e as orientações de `messages.pt-BR.json` partem da localização em português do Brasil
do **axe-core** (`locales/pt_BR.json`, versão 4.14.0, a mesma fixada em `scanner/package-lock.json`):
https://github.com/dequelabs/axe-core/blob/v4.14.0/locales/pt_BR.json

axe-core, Copyright (c) 2015 - 2026 Deque Systems, Inc. Distribuído sob a **Mozilla Public
License, versão 2.0** (MPL-2.0): https://www.mozilla.org/MPL/2.0/. O texto da licença acompanha o
pacote (`scanner/node_modules/axe-core/LICENSE`).

Os textos de `messages.pt-BR.json` são uma obra derivada daquele locale: foram reescritos pelo Rampa
(títulos como nome do que a regra verifica; orientações acionáveis, com o glossário de
`design/04-conteudo.md`), e sete regras sem entrada no locale 4.14.0 foram escritas a partir das
descrições em inglês do próprio axe-core (`aria-braille-equivalent`, `aria-conditional-attr`,
`aria-deprecated-role`, `aria-prohibited-attr`, `aria-tab-name`, `summary-name` e `target-size`).
Como o arquivo de origem é coberto pela MPL-2.0, `messages.pt-BR.json` fica disponível sob a mesma
licença (MPL-2.0), separado do resto do repositório (AGPL-3.0). O código-fonte do axe-core não é
copiado para cá.

Os identificadores das regras (`rule_id`) são os do axe-core. O diagnóstico original de cada
ocorrência (`help`, `message`) e o link da Deque University continuam como o axe os entrega.

## Versões

- `source` registra a versão do axe-core cujo locale serviu de base e a licença dele.
- `editorial_version` registra a data da última revisão editorial do arquivo.
- O `content_version` servido por `GET /api/axe/messages` é calculado pelo backend a partir das
  mensagens servidas (`rule_id`, `title`, `how_to_fix`): muda quando um texto muda, e só então.
  Mudar `source` ou `editorial_version` sem mudar texto não muda o `content_version`.

| `editorial_version` | Base | O que mudou |
|---|---|---|
| 2026-11-29 | axe-core 4.14.0, `pt_BR` | Primeira versão: as 64 regras que o scanner roda com `AXE_TAGS` |
| 2026-11-29.1 | axe-core 4.14.0, `pt_BR` | `aria-conditional-attr`: a orientação segue os ramos que o check verifica. Em linhas, `aria-level`, `aria-posinset`, `aria-setsize` e `aria-expanded` só valem dentro de `treegrid`; em checkbox e radio nativos, `aria-checked` tem que seguir o estado real |

## Regras de cobertura

- **Obrigatórias:** todas as regras que o axe-core resolvido pelo scanner roda com `AXE_TAGS`
  (`scanner/src/axe.ts`). As marcadas `experimental` ou `deprecated` ficam de fora, porque o axe
  não as roda com seleção por tag. O teste `scanner/test/axe-messages-coverage.test.ts` roda o axe
  de verdade no Chromium e falha se alguma regra executada não tiver entrada completa.
- **Extras permitidas:** uma entrada para regra que não está mais na seleção (por exemplo, regra que
  o axe passou a `deprecated` numa atualização) pode ficar, para traduzir relatórios antigos que a
  citam. O teste exige que a regra extra ainda exista no axe-core resolvido; regra removida do
  axe-core entra na lista `RETIRED_RULES` do teste, com o motivo, ou sai do arquivo.

## Atualizar o axe-core

1. Atualize o `@axe-core/playwright` no scanner e rode `cd scanner && npm test`.
2. Se o teste de cobertura falhar, escreva a entrada das regras novas, partindo do locale `pt_BR`
   da versão nova quando houver, e revise-a com o glossário.
3. Compare o `locales/pt_BR.json` e as descrições em inglês das duas versões nas regras que
   mudaram de sentido; revise os textos afetados.
4. Atualize `source.version`, `editorial_version` e a tabela acima.

## Texto

- Títulos curtos, em caixa de frase, que nomeiam o que a regra verifica. O mesmo título aparece
  no problema confirmado, na ocorrência que pede revisão e na aba "Aprovados".
- Orientações que dizem o que fazer, sem afirmar que a ocorrência é certamente um problema: o
  axe também entrega resultados para confirmar manualmente (`needs_review`).
- Nenhum texto diz que o site fica "conforme" ou "acessível".
