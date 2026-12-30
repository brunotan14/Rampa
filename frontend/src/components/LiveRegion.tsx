// A região viva de uma tela (`role="status"`, educada, atômica). Montada vazia desde o
// primeiro quadro da tela: região inserida já com o texto não é anunciada por vários leitores
// de tela (design/05-implementacao.md). O texto só muda nos marcos e no fim.
//
// Exceção única: o "Exportar JSON" do relatório (RF-RA016, `ExportJsonButton`) tem a própria
// região de status, ao lado do botão. Motivo: o texto desta região na `AuditPage` dá prioridade
// ao anúncio do canal (a conclusão da auditoria continua nele depois de "Ver relatório"), então
// os avisos da exportação ficariam escondidos ou fariam a conclusão ser repetida. As duas nunca
// falam ao mesmo tempo: esta fala durante a varredura, a da exportação só quando a pessoa aciona
// o botão no relatório pronto, uma vez por transição (início, download iniciado ou erro).
// `AuditPage.test.tsx` confere que exportar não muda esta região.
export function LiveRegion({ text }: { text: string }) {
  return (
    <div className="rp-sr" role="status" aria-live="polite" aria-atomic="true">
      {text}
    </div>
  );
}
