// Rotas de uma auditoria (`/auditorias/:id/**`): só passa adiante, buscando antes o catálogo dos
// critérios WCAG e as mensagens do axe em português. Assim o detalhe de um problema aberto por
// link direto já os encontra no cache (FR-017) e as listas mostram os títulos desde o começo. Endereço com id inválido vira
// "Página não encontrada" na própria tela, sem buscar nada.
import { Outlet, useParams } from "react-router";
import { usePrefetchAxeMessages, usePrefetchWcagCriteria } from "../api/hooks";
import { isAuditId } from "../report";

export function ReportLayout() {
  const { id } = useParams();
  usePrefetchWcagCriteria(isAuditId(id));
  usePrefetchAxeMessages(isAuditId(id));
  return <Outlet />;
}
