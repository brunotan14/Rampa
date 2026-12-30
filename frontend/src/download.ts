// Dispara o download de um arquivo já recebido por inteiro (RF-RA016). O arquivo vira uma URL de
// objeto, um link temporário com `download` é clicado fora da árvore do React e a URL é revogada
// depois do clique, para não prender o Blob na memória da aba. O link não recebe foco: o foco
// continua onde a pessoa estava (no botão que pediu o arquivo).

/**
 * Espera entre o clique e a revogação da URL. Pela especificação a URL já foi resolvida no
 * clique, mas há navegadores que só a leem no começo do download: revogar na mesma tarefa
 * poderia cancelá-lo.
 */
export const REVOKE_DELAY_MS = 1_000;

export function startDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.hidden = true;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), REVOKE_DELAY_MS);
  }
}
