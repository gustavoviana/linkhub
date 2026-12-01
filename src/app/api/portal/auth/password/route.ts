import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { createClient as createPlainClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { asTenantOrNull } from '@/lib/supabase/helpers';
import { getAdapterForTenant } from '@/lib/erp';
import { onlyDigits } from '@/lib/documento';
import { clientIp, rateLimit, rateLimitReset } from '@/lib/rate-limit';
import type { Customer } from '@/lib/supabase/types';

// Troca de senha pelo próprio assinante, na tela "Minha conta".
//
// Só existe para provedor que exige senha no login. A senha que vale é a da
// central do ERP (ver o login): conferimos a atual lá, gravamos a nova lá, e
// copiamos a nova para o Auth do Supabase — é nela que o login se apoia
// quando o ERP está fora do ar ou não guarda senha para o cliente.
//
// O assinante é identificado pela sessão, nunca pelo corpo do pedido.

const BODY = z.object({
  tenant_id: z.string().uuid(),
  current_password: z.string().min(1, 'Informe a senha atual.').max(128),
  new_password: z
    .string()
    .min(6, 'A senha nova precisa de pelo menos 6 caracteres.')
    .max(32, 'A senha nova pode ter no máximo 32 caracteres.'),
});

function erro(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

/** Confere a senha no Auth sem mexer nos cookies da sessão atual. */
async function localPasswordOk(email: string, password: string): Promise<boolean> {
  const sb = createPlainClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
  const { error } = await sb.auth.signInWithPassword({ email, password });
  if (!error) await sb.auth.signOut().catch(() => undefined);
  return !error;
}

export async function POST(req: NextRequest) {
  const parsed = BODY.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return erro(parsed.error.issues[0]?.message ?? 'Dados inválidos', 400);
  const { tenant_id, current_password, new_password } = parsed.data;

  if (new_password === current_password) {
    return erro('A senha nova precisa ser diferente da atual.', 400);
  }

  const sb = await createClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user?.email) return erro('Sessão expirada. Entre novamente.', 401);

  const admin = createAdminClient();
  const { data: customerRow } = await admin
    .from('customers')
    .select('*')
    .eq('tenant_id', tenant_id)
    .eq('user_id', user.id)
    .maybeSingle();
  const customer = (customerRow ?? null) as Customer | null;
  if (!customer) return erro('Sessão expirada. Entre novamente.', 401);

  // Quem já está logado ainda pode tentar adivinhar a senha atual — e é ela
  // que abre a central do ERP. Mesmo freio do login.
  const ip = clientIp(req.headers);
  const limitKey = `portal-password:${tenant_id}:${customer.id}`;
  const limit = rateLimit(limitKey, 5, 15 * 60_000);
  if (!limit.allowed) {
    return erro(
      `Muitas tentativas. Espere ${Math.ceil(limit.retryAfterSeconds / 60)} minuto(s) e tente de novo.`,
      429,
    );
  }

  const { data: tenantData } = await admin.from('tenants').select('*').eq('id', tenant_id).single();
  const tenant = asTenantOrNull(tenantData);
  if (!tenant) return erro('Provedor não encontrado', 404);
  if (tenant.portal_require_password !== true) {
    return erro('Este provedor não usa senha: o acesso é só pelo CPF.', 400);
  }

  const adapter = getAdapterForTenant(tenant);
  const cpf = onlyDigits(customer.cpf_cnpj ?? '');
  if (!cpf) return erro('Seu cadastro está sem CPF. Fale com o provedor.', 409);

  // 1. Senha atual. Com o ERP fora do ar não dá para trocar — a senha nova
  //    não chegaria lá, e o login voltaria a pedir a antiga.
  let erpHolds: boolean | null = null;
  if (adapter.verifyCustomerPassword) {
    try {
      const ok = await adapter.verifyCustomerPassword(cpf, current_password);
      if (ok === false) return erro('Senha atual incorreta.', 401);
      erpHolds = ok;
    } catch (e) {
      console.error('[portal-password] falha ao conferir senha no ERP', e);
      return erro('Não conseguimos falar com o sistema do provedor agora. Tente de novo em alguns minutos.', 503);
    }
  }
  if (erpHolds !== true && !(await localPasswordOk(user.email, current_password))) {
    return erro('Senha atual incorreta.', 401);
  }

  // 2. Senha nova no ERP. Se o ERP guarda a senha e não sabe trocá-la, trocar
  //    só aqui não adianta: o login continua conferindo a de lá.
  if (adapter.updateCustomerPassword) {
    try {
      await adapter.updateCustomerPassword(cpf, new_password);
    } catch (e) {
      console.error('[portal-password] o ERP recusou a senha nova', e);
      return erro(
        `Não foi possível alterar a senha no sistema do provedor. Tente de novo mais tarde ou fale com o ${tenant.name}.`,
        502,
      );
    }
  } else if (erpHolds === true) {
    return erro(`A senha é gerenciada pelo sistema do ${tenant.name}. Fale com o provedor para trocá-la.`, 409);
  }

  // 3. Cópia local, para o login seguir funcionando com o ERP fora do ar.
  const { error: updErr } = await admin.auth.admin.updateUserById(user.id, { password: new_password });
  if (updErr) {
    console.error('[portal-password] falha ao gravar a senha local', updErr);
    // Com o ERP já trocado, o assinante entra com a nova normalmente.
    if (!adapter.updateCustomerPassword) return erro('Não foi possível alterar a senha agora.', 500);
  }

  rateLimitReset(limitKey);

  await admin.from('audit_log').insert({
    tenant_id,
    actor_user_id: user.id,
    action: 'portal.password_changed',
    resource_type: 'customer',
    resource_id: customer.id,
    metadata: { erp: adapter.updateCustomerPassword ? adapter.name : null, ip },
  } as never);

  return NextResponse.json({ ok: true });
}
