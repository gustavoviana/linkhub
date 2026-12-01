import { NextResponse, type NextRequest } from 'next/server';
import { requireTenant } from '@/lib/tenant/resolve';
import { getCurrentCustomer } from '@/lib/auth/session';
import { createAdminClient } from '@/lib/supabase/admin';
import { getAdapterForTenant } from '@/lib/erp';
import { rateLimit } from '@/lib/rate-limit';
import { atualizarFatura } from '@/lib/portal/sync-invoices';

// Confere no ERP se a fatura já foi paga.
//
// A tela da fatura chama isto em intervalos enquanto está aberta e a conta
// não está paga — é onde o assinante copia o Pix e espera ver a baixa. Antes
// a tela mostrava o que estava no banco e nunca perguntava de novo, e quem
// tinha acabado de pagar continuava vendo "pendente".

export const dynamic = 'force-dynamic';

const FINAIS = new Set(['paid', 'cancelled']);

export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;

  const tenant = await requireTenant();
  const customer = await getCurrentCustomer(tenant.id);
  if (!customer) return NextResponse.json({ error: 'Sessão expirada' }, { status: 401 });

  const admin = createAdminClient();
  const { data: row } = await admin
    .from('invoices')
    .select('id, status, external_id, contract_id')
    .eq('id', id)
    .maybeSingle();
  const invoice = row as { id: string; status: string; external_id: string | null; contract_id: string } | null;
  if (!invoice) return NextResponse.json({ error: 'Fatura não encontrada' }, { status: 404 });

  const { data: contractRow } = await admin
    .from('contracts')
    .select('id, external_id, customer_id, monthly_price_cents')
    .eq('id', invoice.contract_id)
    .single();
  const contract = contractRow as {
    id: string;
    external_id: string | null;
    customer_id: string;
    monthly_price_cents: number | null;
  } | null;
  if (contract?.customer_id !== customer.id) {
    return NextResponse.json({ error: 'Fatura não encontrada' }, { status: 404 });
  }

  if (FINAIS.has(invoice.status)) return NextResponse.json({ status: invoice.status, mudou: false });

  // Uma ida ao ERP a cada ~10 s por fatura no máximo, por mais abas que o
  // assinante abra: o resto responde com o que está no banco.
  const freio = rateLimit(`invoice-status:${invoice.id}`, 1, 10_000);
  if (!freio.allowed) return NextResponse.json({ status: invoice.status, mudou: false });

  const status = await atualizarFatura(admin, tenant.id, invoice, contract, getAdapterForTenant(tenant));
  return NextResponse.json({
    status: status ?? invoice.status,
    mudou: !!status && status !== invoice.status,
  });
}
