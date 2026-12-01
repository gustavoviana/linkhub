import 'server-only';
import type { createAdminClient } from '@/lib/supabase/admin';
import type { ErpAdapter, ErpInvoice } from '@/lib/erp';
import type { Contract } from '@/lib/supabase/types';
import { mensalidadeDeFaturas } from './mensalidade';

// Atualização das faturas de um contrato a partir do ERP.
//
// Isto costumava rodar no meio do render da central: a cada 5 minutos o
// assinante azarado pagava a conta — a ida até o ERP mais a gravação de dezenas
// de faturas — antes de ver qualquer pixel. Agora mora aqui, para ser chamado
// de onde não trava a tela: a rota /api/portal/sync, depois que a página já
// pintou, e o cron.

export const SYNC_TTL_MS = 5 * 60_000;

/**
 * Quem tem conta em aberto acabou de pagar ou está para pagar: é quem volta do
 * app do banco esperando ver "paga". Cinco minutos de intervalo era o que
 * deixava a fatura quitada como pendente na cara do assinante.
 */
export const SYNC_TTL_EM_ABERTO_MS = 45_000;

type Admin = ReturnType<typeof createAdminClient>;

export function precisaAtualizar(lastSyncedAt: string | null | undefined, temEmAberto = false): boolean {
  const t = lastSyncedAt ? new Date(lastSyncedAt).getTime() : 0;
  return Date.now() - t > (temEmAberto ? SYNC_TTL_EM_ABERTO_MS : SYNC_TTL_MS);
}

/** Linha do banco pronta a partir da fatura do ERP. */
function linhaDaFatura(tenantId: string, contractId: string, inv: ErpInvoice, agora: string) {
  return {
    tenant_id: tenantId,
    contract_id: contractId,
    external_id: inv.externalId,
    reference_month: inv.referenceMonth,
    due_date: inv.dueDate,
    amount_cents: inv.amountCents,
    status: inv.status,
    pix_copy_paste: inv.pixCopyPaste,
    pix_qr_code: inv.pixQrCode,
    boleto_line: inv.boletoLine,
    boleto_pdf_url: inv.boletoPdfUrl,
    nfe_url: inv.nfeUrl,
    paid_at: inv.paidAt,
    paid_amount_cents: inv.paidAmountCents,
    paid_method: inv.paidMethod,
    last_synced_at: agora,
  };
}

/**
 * Pergunta ao ERP, uma por uma, pelas faturas que o banco tem em aberto e que
 * não vieram na lista do contrato. Sem isto, fatura paga fora da janela da
 * lista ficava "pendente" na central para sempre: o upsert só mexe no que vem,
 * e o que deixou de vir não era revisto.
 *
 * `null` do ERP não quer dizer "apagada": SGP e ISPFY não têm consulta avulsa
 * e devolvem null sempre. Nesse caso a fatura fica como está.
 */
async function conferirAusentes(
  admin: Admin,
  tenantId: string,
  contractId: string,
  vieram: Set<string>,
  adapter: ErpAdapter,
  agora: string,
) {
  const { data } = await admin
    .from('invoices')
    .select('id, external_id')
    .eq('contract_id', contractId)
    .in('status', ['open', 'overdue', 'partial'])
    .order('due_date', { ascending: true })
    .limit(24);
  const ausentes = ((data ?? []) as { id: string; external_id: string | null }[])
    .filter((r) => r.external_id && !vieram.has(r.external_id))
    // Teto por passada: cada uma é uma ida ao ERP.
    .slice(0, 6);

  for (const r of ausentes) {
    try {
      const inv = await adapter.getInvoice(r.external_id!);
      if (!inv) continue;
      await admin.from('invoices').update(patchDaFatura(inv, agora) as never).eq('id', r.id);
    } catch (e) {
      console.error('[portal] conferência de fatura ausente falhou', e);
    }
  }
}

/**
 * O que muda numa fatura que já está no banco. Campo que a consulta não trouxe
 * fica como estava: a consulta avulsa nem sempre traz o Pix, e apagar o que a
 * tela mostra não ajuda ninguém.
 */
function patchDaFatura(inv: ErpInvoice, agora: string): Record<string, unknown> {
  const { tenant_id: _t, contract_id: _c, ...linha } = linhaDaFatura('', '', inv, agora);
  return Object.fromEntries(Object.entries(linha).filter(([, v]) => v !== undefined && v !== null && v !== ''));
}

/**
 * Confere uma fatura só, direto no ERP, e grava o que mudou. É o que a tela da
 * fatura chama enquanto o assinante paga o Pix. Quando o ERP não tem consulta
 * avulsa, sincroniza o contrato inteiro. Devolve o status gravado agora, ou
 * null quando o ERP não respondeu.
 */
export async function atualizarFatura(
  admin: Admin,
  tenantId: string,
  invoice: { id: string; external_id: string | null },
  contract: Pick<Contract, 'id' | 'external_id'> & { monthly_price_cents?: number | null },
  adapter: ErpAdapter,
): Promise<ErpInvoice['status'] | null> {
  if (!invoice.external_id) return null;
  try {
    const inv = await adapter.getInvoice(invoice.external_id);
    if (inv) {
      await admin.from('invoices').update(patchDaFatura(inv, new Date().toISOString()) as never).eq('id', invoice.id);
      return inv.status;
    }
  } catch (e) {
    console.error('[portal] consulta de fatura falhou', e);
    return null;
  }

  await sincronizarFaturas(admin, tenantId, contract, adapter);
  const { data } = await admin.from('invoices').select('status').eq('id', invoice.id).maybeSingle();
  return ((data as { status?: ErpInvoice['status'] } | null)?.status) ?? null;
}

/**
 * Traz as faturas do ERP e grava numa tacada só. Devolve quantas vieram.
 *
 * Gravar uma a uma custava ~15s com 60 faturas: cada upsert é uma viagem até o
 * banco. Erro do ERP não propaga — a central continua mostrando o que já tem.
 */
export async function sincronizarFaturas(
  admin: Admin,
  tenantId: string,
  contract: Pick<Contract, 'id' | 'external_id'> & { monthly_price_cents?: number | null },
  adapter: ErpAdapter,
): Promise<number> {
  if (!contract.external_id) return 0;

  try {
    const fresh = await adapter.listInvoicesByContract(contract.external_id);
    const agora = new Date().toISOString();

    if (fresh.length) {
      await admin.from('invoices').upsert(
        fresh.map((inv) => linhaDaFatura(tenantId, contract.id, inv, agora)) as never,
        { onConflict: 'tenant_id,external_id' },
      );
    }

    await conferirAusentes(admin, tenantId, contract.id, new Set(fresh.map((i) => i.externalId)), adapter, agora);

    // Marca a passagem mesmo sem faturas: senão um contrato novo bate no ERP
    // a cada carregamento de tela, para sempre.
    const patch: Record<string, unknown> = { last_synced_at: agora };

    // ERP que não informa o valor do plano (o SGP é um) deixava a mensalidade
    // em R$ 0,00 na central. O histórico responde: é o valor que se repete.
    if (!contract.monthly_price_cents) {
      const mensalidade = mensalidadeDeFaturas(
        fresh
          .filter((i) => i.status !== 'cancelled')
          .sort((a, b) => (b.dueDate ?? '').localeCompare(a.dueDate ?? ''))
          .slice(0, 6)
          .map((i) => i.amountCents),
      );
      if (mensalidade) patch.monthly_price_cents = mensalidade;
    }

    await admin.from('contracts').update(patch as never).eq('id', contract.id);
    return fresh.length;
  } catch (e) {
    console.error('[portal] invoice sync failed', e);
    return 0;
  }
}
