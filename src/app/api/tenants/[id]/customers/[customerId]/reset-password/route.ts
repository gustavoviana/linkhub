import { NextResponse, type NextRequest } from 'next/server';
import crypto from 'node:crypto';
import { requireTenantApi } from '@/lib/auth/api-guard';
import { asTenantOrNull } from '@/lib/supabase/helpers';
import { getAdapterForTenant } from '@/lib/erp';
import { onlyDigits } from '@/lib/documento';

// Redefinição de senha do cliente final, feita pelo provedor.
//
// O cliente entra por CPF e o e-mail no Auth é sintético, então não existe
// "recuperar por e-mail" do lado dele. Quem redefine é o provedor — igual ao
// que acontece hoje no balcão e no telefone. A senha nova aparece uma única
// vez para ser passada ao cliente, e nunca é guardada em lugar nenhum.
//
// Quando o provedor exige senha e o ERP sabe gravá-la (IXC), a senha vale é
// a da central do ERP — é ela que o login confere. Trocar só a cópia local,
// como era antes, não tinha efeito nenhum para esse cliente: o painel exibia
// uma senha nova que o login recusava. Agora a senha vai para o ERP primeiro,
// e a cópia local acompanha.

function generatePassword() {
  // Sem caracteres ambíguos (0/O, 1/l): a senha vai ser ditada por telefone.
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(10);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}

export async function POST(
  _req: NextRequest,
  ctx: { params: Promise<{ id: string; customerId: string }> },
) {
  const { id, customerId } = await ctx.params;

  const auth = await requireTenantApi(id, 'support');
  if (auth.error) return auth.error;
  const { admin } = auth;

  const { data: customer } = await admin
    .from('customers')
    .select('id, tenant_id, user_id, name, cpf_cnpj')
    .eq('id', customerId)
    .single();

  const row = customer as {
    tenant_id?: string;
    user_id?: string | null;
    name?: string;
    cpf_cnpj?: string | null;
  } | null;
  if (!row || row.tenant_id !== id) return new NextResponse('Cliente não encontrado', { status: 404 });

  const { data: tenantData } = await admin.from('tenants').select('*').eq('id', id).single();
  const tenant = asTenantOrNull(tenantData);
  if (!tenant) return new NextResponse('Provedor não encontrado', { status: 404 });

  const adapter = getAdapterForTenant(tenant);
  const erpGuardaSenha = tenant.portal_require_password === true && !!adapter.updateCustomerPassword;
  const cpf = onlyDigits(row.cpf_cnpj ?? '');

  if (!row.user_id && !erpGuardaSenha) {
    return new NextResponse(
      'Este cliente ainda não acessou o portal. A senha é definida por ele no primeiro acesso.',
      { status: 409 },
    );
  }
  if (erpGuardaSenha && !cpf) {
    return new NextResponse('O cadastro deste cliente está sem CPF/CNPJ.', { status: 409 });
  }

  const password = generatePassword();

  // 1. ERP. Se ele recusar, nada muda em lugar nenhum: o cliente continua
  //    entrando com a senha de antes, em vez de ficar com duas desencontradas.
  if (erpGuardaSenha) {
    try {
      await adapter.updateCustomerPassword!(cpf, password);
    } catch (e) {
      console.error('[reset-password] o ERP recusou a senha nova', e);
      const motivo = e instanceof Error ? e.message : String(e);
      return new NextResponse(
        `O ${adapter.name.toUpperCase()} não aceitou a senha nova. Confira se o usuário do token tem ` +
          `permissão de editar o cadastro de clientes. Detalhe: ${motivo}`,
        { status: 502 },
      );
    }
  }

  // 2. Cópia local — é a que o login usa com o ERP fora do ar. Cliente que
  //    ainda não entrou no app não tem acesso local: o primeiro login cria.
  if (row.user_id) {
    const { error } = await admin.auth.admin.updateUserById(row.user_id, { password });
    if (error && !erpGuardaSenha) return new NextResponse(error.message, { status: 500 });
    if (error) console.error('[reset-password] falha ao gravar a senha local', error);
  }

  await admin.from('audit_log').insert({
    tenant_id: id,
    actor_user_id: auth.userId,
    action: 'customer.password_reset',
    resource_type: 'customer',
    resource_id: customerId,
    metadata: { by: auth.email, erp: erpGuardaSenha ? adapter.name : null },
  } as never);

  return NextResponse.json({ ok: true, password, erp: erpGuardaSenha });
}
