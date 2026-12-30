// O spy de `window.localStorage` de um teste não pode vazar para o seguinte (nem deixar o
// `window` sem `location`). Os testes abaixo dependem da ordem em que o Vitest os roda no arquivo.
import { blockLocalStorage } from "./storage";

describe("isolamento dos spies de window", () => {
  it("com o armazenamento bloqueado, o acesso lança", () => {
    blockLocalStorage();
    expect(() => window.localStorage).toThrow("bloqueado");
  });

  it("no teste seguinte o localStorage é o Storage de verdade e o location continua acessível", () => {
    expect(window.localStorage).toBeInstanceOf(Storage);
    window.localStorage.setItem("k", "v");
    expect(window.localStorage.getItem("k")).toBe("v");
    expect(window.location.href).toMatch(/^http/);
    expect(typeof location.pathname).toBe("string");
  });

  it("e o setup limpou o que o teste anterior gravou", () => {
    expect(window.localStorage.getItem("k")).toBeNull();
  });
});
