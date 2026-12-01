'use client';

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';

// Atualiza as faturas depois que a tela apareceu — e de novo quando o
// assinante volta para ela.
//
// A central pinta na hora com o que está no banco; a ida até o ERP acontece
// aqui atrás, e a tela só se refaz se algo mudou de verdade. É o que tirou a
// espera de segundos que existia a cada 5 minutos no meio do carregamento.
//
// Só na montagem não bastava: quem paga copia o Pix, vai para o app do banco
// e volta para a central, que continuava aberta e continuava dizendo
// "pendente". Ao voltar para a tela, pergunta de novo. O servidor decide se
// já é hora (ver precisaAtualizar), então isto não martela o ERP.

export function RefreshOnMount() {
  const router = useRouter();
  // StrictMode monta duas vezes em desenvolvimento; uma sincronização basta.
  const jaRodou = useRef(false);

  useEffect(() => {
    let vivo = true;
    let emCurso = false;

    const sincronizar = () => {
      if (emCurso) return;
      emCurso = true;
      fetch('/api/portal/sync', { method: 'POST' })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (vivo && d?.atualizado) router.refresh();
        })
        .catch(() => {
          /* silêncio de propósito: é atualização de fundo, não pode virar erro
             na cara de quem só queria ver a fatura. */
        })
        .finally(() => {
          emCurso = false;
        });
    };

    if (!jaRodou.current) {
      jaRodou.current = true;
      sincronizar();
    }

    const aoVoltar = () => {
      if (document.visibilityState === 'visible') sincronizar();
    };
    document.addEventListener('visibilitychange', aoVoltar);

    return () => {
      vivo = false;
      document.removeEventListener('visibilitychange', aoVoltar);
    };
  }, [router]);

  return null;
}
