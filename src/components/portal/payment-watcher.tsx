'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

// Fica de olho na baixa enquanto a tela da fatura está aberta.
//
// O assinante copia o Pix, paga no app do banco e volta para cá. Sem isto a
// tela continuava "pendente" até ele sair e entrar de novo — e às vezes nem
// assim. Pergunta ao servidor em intervalos curtos logo depois de abrir (é
// quando o Pix cai), espaça com o tempo, para depois de um teto, e pergunta
// na hora quando o assinante volta para a tela.

const PASSOS_MS = [8_000, 8_000, 12_000, 15_000, 20_000, 30_000];
const TETO_MS = 30 * 60_000;

export function PaymentWatcher({ invoiceId }: { invoiceId: string }) {
  const router = useRouter();

  useEffect(() => {
    let vivo = true;
    let timer: number | undefined;
    let passo = 0;
    let emCurso = false;
    const inicio = Date.now();

    const conferir = async () => {
      if (emCurso || !vivo) return;
      emCurso = true;
      try {
        const r = await fetch(`/api/portal/fatura/${encodeURIComponent(invoiceId)}/status`, {
          method: 'POST',
          cache: 'no-store',
        });
        const d = r.ok ? ((await r.json()) as { status?: string; mudou?: boolean }) : null;
        if (!vivo) return;
        if (d?.mudou) router.refresh();
        if (d?.status === 'paid' || d?.status === 'cancelled') {
          vivo = false;
          return;
        }
      } catch {
        /* sem rede agora: tenta no próximo passo */
      } finally {
        emCurso = false;
      }
      agendar();
    };

    const agendar = () => {
      if (!vivo || Date.now() - inicio > TETO_MS) return;
      window.clearTimeout(timer);
      // Com a tela escondida não há ninguém olhando: espera ela voltar.
      if (document.visibilityState !== 'visible') return;
      const espera = PASSOS_MS[Math.min(passo++, PASSOS_MS.length - 1)];
      timer = window.setTimeout(conferir, espera);
    };

    const aoVoltar = () => {
      if (document.visibilityState !== 'visible' || !vivo) return;
      window.clearTimeout(timer);
      // Voltou do app do banco: é a hora mais provável do pagamento ter caído.
      passo = 0;
      void conferir();
    };

    // A tela pinta com o que está no banco; a primeira conferência sai já.
    void conferir();
    document.addEventListener('visibilitychange', aoVoltar);
    return () => {
      vivo = false;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', aoVoltar);
    };
  }, [invoiceId, router]);

  return null;
}
