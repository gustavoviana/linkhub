import crypto from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IxcAdapter } from '@/lib/erp/ixc';

// IXC falso: responde ao fetch do adapter a partir de uma tabela em memória.

const md5 = (s: string) => crypto.createHash('md5').update(s).digest('hex');

function ixc(opts: { fatura?: Record<string, unknown>; cliente?: Record<string, unknown>; hashNoPut?: boolean }) {
  const cliente = opts.cliente ? { ...opts.cliente } : null;
  const puts: Record<string, unknown>[] = [];

  vi.stubGlobal('fetch', async (url: string, init: { method: string; body: string }) => {
    const body = JSON.parse(init.body);
    const json = (d: unknown) => new Response(JSON.stringify(d), { status: 200 });
    if (init.method === 'PUT') {
      puts.push(body);
      // Instalação que aplica o MD5 ao gravar, com a flag ligada.
      cliente!.senha = opts.hashNoPut && cliente!.senha_hotsite_md5 === 'S' ? md5(String(body.senha)) : body.senha;
      return json({ type: 'success', message: 'Registro atualizado com sucesso!' });
    }
    if (url.endsWith('/fn_areceber')) return json({ total: 1, registros: [opts.fatura] });
    if (url.endsWith('/cliente')) return json({ total: 1, registros: cliente ? [cliente] : [] });
    return json({ total: 0, registros: [] });
  });

  return { adapter: new IxcAdapter({ baseUrl: 'https://ixc.teste', token: 'dXNlcjpjaGF2ZQ==' }), puts, cliente };
}

afterEach(() => vi.unstubAllGlobals());

const base = { id: '10', id_contrato: '5', valor: '99.90', data_vencimento: '2026-11-10' };

describe('IXC: identificação do pagamento', () => {
  it('status R é paga', async () => {
    const { adapter } = ixc({ fatura: { ...base, status: 'R', valor_recebido: '99.90', pagamento_data: '2026-11-09' } });
    const f = await adapter.getInvoice('10');
    expect(f?.status).toBe('paid');
    expect(f?.paidAt).toBe('2026-11-09');
    expect(f?.paidAmountCents).toBe(9990);
  });

  it('saldo zerado com recebido é paga mesmo com status ainda A', async () => {
    const { adapter } = ixc({ fatura: { ...base, status: 'A', valor_aberto: '0.00', valor_recebido: '99.90' } });
    expect((await adapter.getInvoice('10'))?.status).toBe('paid');
  });

  it('pago com juros também é paga', async () => {
    const { adapter } = ixc({ fatura: { ...base, status: 'A', valor_recebido: '102.15' } });
    expect((await adapter.getInvoice('10'))?.status).toBe('paid');
  });

  it('recebido em parte é parcial', async () => {
    const { adapter } = ixc({ fatura: { ...base, status: 'P', valor_aberto: '49.90', valor_recebido: '50.00' } });
    expect((await adapter.getInvoice('10'))?.status).toBe('partial');
  });

  it('em aberto e vencida continua vencida', async () => {
    const { adapter } = ixc({ fatura: { ...base, status: 'A', valor_aberto: '99.90', valor_recebido: '0.00' } });
    expect((await adapter.getInvoice('10'))?.status).toBe('overdue');
  });

  it('cancelada é cancelada', async () => {
    const { adapter } = ixc({ fatura: { ...base, status: 'C' } });
    expect((await adapter.getInvoice('10'))?.status).toBe('cancelled');
  });
});

describe('IXC: troca da senha da central', () => {
  const cadastro = { id: '77', cnpj_cpf: '529.982.247-25', razao: 'Fulano', email: 'f@x', endereco: 'Rua A' };

  it('texto puro: grava a senha e devolve o cadastro inteiro', async () => {
    const { adapter, puts } = ixc({ cliente: { ...cadastro, senha: 'antiga' } });
    await adapter.updateCustomerPassword('52998224725', 'nova123');
    expect(puts).toHaveLength(1);
    expect(puts[0]).toMatchObject({ ...cadastro, senha: 'nova123' });
    expect(await adapter.verifyCustomerPassword('52998224725', 'nova123')).toBe(true);
  });

  it('MD5 sem hash no PUT: grava o hash pronto', async () => {
    const { adapter, puts } = ixc({ cliente: { ...cadastro, senha: md5('antiga'), senha_hotsite_md5: 'S' } });
    await adapter.updateCustomerPassword('52998224725', 'nova123');
    expect(puts.map((p) => p.senha)).toEqual([md5('nova123')]);
  });

  it('MD5 com hash no PUT: regrava em texto para o IXC aplicar uma vez', async () => {
    const { adapter, puts, cliente } = ixc({
      cliente: { ...cadastro, senha: md5('antiga'), senha_hotsite_md5: 'S' },
      hashNoPut: true,
    });
    await adapter.updateCustomerPassword('52998224725', 'nova123');
    expect(puts.map((p) => p.senha)).toEqual([md5('nova123'), 'nova123']);
    expect(cliente!.senha).toBe(md5('nova123'));
  });
});
