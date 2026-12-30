import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";

afterEach(() => {
  cleanup();
  // Antes de limpar o armazenamento: um spy de `window.localStorage` ainda ativo faria o `clear`
  // lançar (e o `catch` abaixo esconderia) e vazaria para o teste seguinte.
  vi.restoreAllMocks();
  // A lista de auditorias recentes (RF-RA018) fica no localStorage: um teste não vê a do outro.
  try {
    window.localStorage.clear();
  } catch {
    // teste que bloqueou o armazenamento
  }
});
