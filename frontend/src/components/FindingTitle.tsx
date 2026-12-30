// Título de uma regra (achado, top 5, aprovada), já resolvido por `ruleTitle` (src/axeMessages.ts).
// É sempre o mesmo `span`: quando as mensagens em português chegam, só o texto e o `lang` mudam,
// sem desmontar nada (o link ou o título em volta mantém o foco, CA3.1).
import type { RuleTitle } from "../axeMessages";

export function FindingTitle({ title, className }: { title: RuleTitle; className?: string }) {
  return (
    <span lang={title.lang} className={className}>
      {title.text}
    </span>
  );
}
