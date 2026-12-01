// Modelo canônico que cada adapter deve devolver — independente do ERP origem.

export interface ErpCustomer {
  externalId: string;
  cpfCnpj: string;
  name: string;
  email?: string | null;
  phone?: string | null;
  whatsapp?: string | null;
  address?: {
    street?: string;
    number?: string;
    complement?: string;
    district?: string;
    city?: string;
    state?: string;
    zip?: string;
  };
}

export interface ErpPlan {
  externalId: string;
  name: string;
  description?: string;
  downMbps?: number;
  upMbps?: number;
  priceCents: number;
  fidelityMonths?: number;
}

export interface ErpContract {
  externalId: string;
  customerExternalId: string;
  planExternalId?: string;
  /** Nome do plano como está no contrato — nem todo ERP tem catálogo à parte. */
  planName?: string;
  planDownMbps?: number;
  planUpMbps?: number;
  status: 'active' | 'suspended' | 'cancelled' | 'pending';
  pppoeUser?: string;
  dueDay?: number;
  monthlyPriceCents?: number;
  installationAddress?: string;
  activatedAt?: string;
}

/** Estado da conexão do assinante, como o ERP enxerga agora. */
export interface ErpConnection {
  online: boolean;
  login?: string;
  ip?: string;
  mac?: string;
  /** Tipo de autenticação/conexão, ex.: PPPoEoVLAN. */
  kind?: string;
  concentrator?: string;
  /** Início da conexão atual (ISO). */
  since?: string;
  /** Segundos conectado na sessão atual. */
  uptimeSeconds?: number;
  /** Consumo acumulado da sessão atual, em bytes. */
  downloadBytes?: number;
  uploadBytes?: number;
  /** Franquia contratada em bytes; 0 ou ausente = ilimitado. */
  quotaBytes?: number;
  onu?: string;
  disconnectReason?: string;
}

/** Períodos do gráfico de consumo, como no seletor da central. */
export type ErpUsageRange = 'today' | '7d' | '30d';

/** Um intervalo de consumo (uma hora ou um dia), para o gráfico da central. */
export interface ErpUsagePoint {
  /** YYYY-MM-DD nos períodos por dia, YYYY-MM-DDTHH no período de hoje. */
  date: string;
  /** Rótulo pronto para o eixo: "26/07" ou "14h". */
  label?: string;
  downloadBytes: number;
  uploadBytes: number;
}

export interface ErpInvoice {
  externalId: string;
  contractExternalId: string;
  referenceMonth?: string;       // YYYY-MM-01
  dueDate: string;               // YYYY-MM-DD
  amountCents: number;
  status: 'open' | 'paid' | 'overdue' | 'cancelled' | 'partial';
  pixCopyPaste?: string;
  pixQrCode?: string;
  boletoLine?: string;
  boletoPdfUrl?: string;
  nfeUrl?: string;
  paidAt?: string;
  paidAmountCents?: number;
  paidMethod?: string;
}

/**
 * Resultado da consulta a um recurso do ERP, um por linha do diagnóstico.
 *
 * `testConnection` responde sim/não para a integração inteira a partir de uma
 * única consulta de cadastro. Isso basta para "o token está certo?" e não serve
 * para nada além disso: nos ERPs que liberam permissão por tabela — o IXC é um
 * — cadastro, financeiro e RADIUS são grupos separados, e a central some com o
 * gráfico e com as faturas enquanto o painel exibe "Conexão OK". Cada recurso
 * precisa responder por si.
 */
export interface ErpCheck {
  /** Recurso consultado, com o nome que o ERP usa — é o que o suporte libera. */
  resource: string;
  /** O que para de funcionar na central quando este recurso não responde. */
  feature: string;
  /**
   * `ok`: respondeu e trouxe registro. `vazio`: aceitou a consulta e não achou
   * nada — legítimo para quem não tem fatura, suspeito para quem tem.
   * `recusado`: não deixou consultar.
   */
  status: 'ok' | 'vazio' | 'recusado';
  /** Quantos registros vieram, quando a consulta foi aceita. */
  records?: number;
  /** Por que foi recusado, ou o que o "vazio" significa aqui. */
  detail?: string;
}

export interface ErpAdapter {
  name: string;

  /** Testa credenciais. Útil pro admin antes de salvar. */
  testConnection(): Promise<{ ok: boolean; message?: string }>;

  /**
   * Consulta recurso por recurso e conta o que cada um respondeu. Com o CPF de
   * um assinante, repete as consultas exatamente como a central faz para ele —
   * é o que separa "o ERP não deixa consultar" de "não há o que mostrar".
   */
  diagnose?(cpf?: string): Promise<ErpCheck[]>;

  listPlans(): Promise<ErpPlan[]>;
  findCustomerByCpf(cpf: string): Promise<ErpCustomer | null>;
  listContractsByCustomer(customerExternalId: string): Promise<ErpContract[]>;
  listInvoicesByContract(contractExternalId: string, opts?: { onlyOpen?: boolean }): Promise<ErpInvoice[]>;
  getInvoice(invoiceExternalId: string): Promise<ErpInvoice | null>;

  /**
   * Confere a senha que o assinante usa na central do próprio ERP.
   * true/false = o ERP tem senha cadastrada e ela confere ou não;
   * null = o ERP não guarda senha para esse cliente (o login cai na senha local).
   */
  verifyCustomerPassword?(cpf: string, password: string): Promise<boolean | null>;

  /**
   * Grava uma senha nova na central do próprio ERP, para o assinante trocar
   * pelo app a mesma senha que usa lá. Lança erro quando o ERP recusa.
   */
  updateCustomerPassword?(cpf: string, newPassword: string): Promise<void>;

  /** Opcionais: nem todo ERP expõe. A central esconde o bloco quando faltam. */
  getConnection?(contractExternalId: string): Promise<ErpConnection | null>;
  getUsage?(contractExternalId: string, range?: ErpUsageRange, login?: string): Promise<ErpUsagePoint[]>;
  /** Pix é gerado na hora pelo ERP — não faz sentido guardar cópia velha. */
  getInvoicePix?(invoiceExternalId: string): Promise<ErpPix | null>;
  /** PDF do boleto em base64, quando o ERP sabe emitir. */
  getInvoiceBoletoPdf?(invoiceExternalId: string): Promise<string | null>;
}

export interface ErpPix {
  /** Código copia e cola (EMV). */
  copyPaste: string;
  /** PNG do QR em base64, sem o prefixo data:. */
  qrImageBase64?: string;
  expiresAt?: string;
  status?: string;
}

export type ErpConfig = {
  ixc?: {
    baseUrl: string;        // ex: https://central.netvale.com.br
    token: string;          // Base64(user:apiKey) — gerado pelo IXC
  };
  sgp?: {
    baseUrl: string;        // ex: https://demo.sgp.net.br
    app: string;            // appName configurado no SGP
    token: string;          // token da integração
  };
  ispfy?: {
    /** Endereço com a porta do webservice, ex: https://central.provedor.com.br:8043 */
    baseUrl: string;
    /** Token API do usuário do sistema — herda as permissões dele. */
    token: string;
  };
  hubsoft?: {
    baseUrl: string;        // ex: https://api.hubsoft.com.br
    clientId: string;
    clientSecret: string;
    username: string;
    password: string;
  };
  mk_solutions?: {
    baseUrl: string;
    user: string;
    password: string;
    wsLogin?: string;
    wsPass?: string;
  };
};
