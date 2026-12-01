import { notFound, redirect } from 'next/navigation';
import { getPortalSession } from '@/lib/auth/session';
import { createAdminClient } from '@/lib/supabase/admin';
import { getAdapterForTenant } from '@/lib/erp';
import { PortalShell } from '@/components/portal/shell';
import { InvoiceScreen } from '@/components/portal/invoice-screen';
import { pixQrDataUrl } from '@/lib/portal/pix-qr';
import { PaymentWatcher } from '@/components/portal/payment-watcher';
import { InvoiceHeader } from './invoice-header';
import type { Invoice, Plan } from '@/lib/supabase/types';

export const dynamic = 'force-dynamic';

export default async function InvoiceDetail({ params }: { params: Promise<{ id: string }> }) {
  const { tenant, customer } = await getPortalSession();
  if (!customer) redirect('/login');

  const { id } = await params;
  const supabase = createAdminClient();
  const { data: invoice } = await supabase.from('invoices').select('*').eq('id', id).single();
  if (!invoice) notFound();

  const { data: contract } = await supabase
    .from('contracts').select('*').eq('id', invoice.contract_id).single();
  if (!contract || contract.customer_id !== customer.id) notFound();

  const { data: plan } = contract.plan_id
    ? await supabase.from('plans').select('*').eq('id', contract.plan_id).single()
    : { data: null as Plan | null };

  // O Pix é gerado pelo ERP na hora — o campo da fatura vem vazio em quem usa
  // gateway. Busca aqui, na abertura da tela, e guarda para a próxima visita.
  let record = invoice as Invoice;
  if (record.status !== 'paid' && record.status !== 'cancelled' && !record.pix_copy_paste && record.external_id) {
    try {
      const adapter = getAdapterForTenant(tenant);
      const pix = await adapter.getInvoicePix?.(record.external_id);
      if (pix?.copyPaste) {
        const qr = pix.qrImageBase64 ? `data:image/png;base64,${pix.qrImageBase64}` : null;
        record = { ...record, pix_copy_paste: pix.copyPaste, pix_qr_code: qr };
        await supabase
          .from('invoices')
          .update({ pix_copy_paste: pix.copyPaste, pix_qr_code: qr } as never)
          .eq('id', record.id);
      }
    } catch (e) {
      console.error('[portal] pix lookup failed', e);
    }
  }

  // Sem imagem vinda do ERP, o QR sai daqui mesmo — o copia-e-cola é o próprio
  // conteúdo dele. Não vai para o banco: é desenho, refaz em milissegundos, e
  // guardar um data: URI de 8KB por fatura só engorda a tabela.
  if (!record.pix_qr_code && record.pix_copy_paste) {
    record = { ...record, pix_qr_code: pixQrDataUrl(record.pix_copy_paste) };
  }

  return (
    <PortalShell tenant={tenant} customer={customer}>
      <InvoiceHeader tenant={tenant} />
      {record.status !== 'paid' && record.status !== 'cancelled' && <PaymentWatcher invoiceId={record.id} />}
      <InvoiceScreen tenant={tenant} invoice={record} plan={plan as Plan | null} />
    </PortalShell>
  );
}
