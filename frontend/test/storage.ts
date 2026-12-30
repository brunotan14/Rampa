import { vi } from "vitest";

/**
 * Faz todo acesso a `window.localStorage` lançar `SecurityError` (armazenamento bloqueado pelo
 * navegador). O spy é restaurado sozinho depois de cada teste (`restoreMocks` no Vitest e
 * `vi.restoreAllMocks()` em `test/setup.ts`): ele nunca vaza para o teste seguinte.
 */
export function blockLocalStorage() {
  return vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
    throw new DOMException("bloqueado", "SecurityError");
  });
}
