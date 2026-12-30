// Texto original do axe-core, em inglês (o diagnóstico `message` de uma ocorrência). O
// `lang="en"` faz o leitor de tela trocar a pronúncia. Títulos e orientações em português, e o
// `help` original quando falta a tradução, saem de `src/axeMessages.ts` (RF-RA007).
export function AxeText({ children, className }: { children: string; className?: string }) {
  return (
    <span lang="en" className={className}>
      {children}
    </span>
  );
}
