import { createAdminClient } from '@/lib/supabase/admin';
import { asCustomers, asTenantOrNull } from '@/lib/supabase/helpers';
import { getAdapterForTenant } from '@/lib/erp';
import { requireTenantAdmin } from '@/lib/auth/tenant-access';
import { Card, CardHeader, CardTitle, CardSubtitle } from '@/components/ui/card';
import { maskCpfCnpj, maskPhone, titleCaseName } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { ResetPasswordButton } from './reset-password-button';
import { AdminScreen } from '@/components/admin/page-header';

export default async function CustomersPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requireTenantAdmin(id);

  const supabase = createAdminClient();
  const { data, count } = await supabase
    .from('customers')
    .select('*', { count: 'exact' })
    .eq('tenant_id', id)
    .order('created_at', { ascending: false })
    .limit(50);
  const customers = asCustomers(data);

  // Com a senha guardada no ERP (IXC), dá para redefinir até de quem nunca
  // entrou no app: a senha vai para a central do ERP, e o primeiro login usa ela.
  const { data: tenantData } = await supabase.from('tenants').select('*').eq('id', id).single();
  const tenant = asTenantOrNull(tenantData);
  const erpGuardaSenha =
    tenant?.portal_require_password === true && !!tenant && !!getAdapterForTenant(tenant).updateCustomerPassword;

  return (
    <AdminScreen
      eyebrow="Operação"
      title="Clientes"
      description={`${count ?? 0} assinantes sincronizados do seu ERP. A lista mostra os 50 mais recentes.`}
      largura="space-y-4 max-w-7xl"
    >
      <Card>
        {!customers.length ? (
          <div className="p-10 text-center text-fg-2">
            <p className="mb-2">Ainda não há clientes sincronizados.</p>
            <p className="text-xs">
              Configure a integração com seu ERP em <strong>Integração ERP</strong> e rode uma sincronização.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-xs font-medium text-fg-2 bg-bg-3 border-b border-border">
                <tr>
                  <th className="text-left px-4 py-2.5">Nome</th>
                  <th className="text-left px-4 py-2.5">CPF/CNPJ</th>
                  <th className="text-left px-4 py-2.5">Contato</th>
                  <th className="text-left px-4 py-2.5">Cidade</th>
                  <th className="text-left px-4 py-2.5">Acesso</th>
                  <th className="text-left px-4 py-2.5">Senha</th>
                </tr>
              </thead>
              <tbody>
                {customers.map((c) => (
                  <tr key={c.id} className="border-b border-border last:border-0">
                    <td className="px-4 py-3 font-medium">{titleCaseName(c.name)}</td>
                    <td className="px-4 py-3 font-mono text-xs">{maskCpfCnpj(c.cpf_cnpj)}</td>
                    <td className="px-4 py-3 text-xs">
                      {c.email && <div>{c.email}</div>}
                      {c.phone && <div className="text-fg-2 font-mono">{maskPhone(c.phone)}</div>}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      {c.address_city ? `${c.address_city}/${c.address_state}` : '—'}
                    </td>
                    <td className="px-4 py-3">
                      {c.user_id ? (
                        <Badge tone="success">vinculado</Badge>
                      ) : (
                        <Badge tone="neutral">sem login</Badge>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <ResetPasswordButton
                        tenantId={id}
                        customerId={c.id}
                        customerName={titleCaseName(c.name)}
                        linked={!!c.user_id || erpGuardaSenha}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </AdminScreen>
  );
}
