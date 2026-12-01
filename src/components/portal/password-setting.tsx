'use client';

// "Senha de acesso", na tela Conta. Só aparece para provedor que exige senha
// no login — no modo só-CPF não há senha para trocar. A senha é a mesma da
// central do ERP (no IXC, a do Hotsite): trocar aqui troca lá.

import { useState } from 'react';
import type { PortalTokens } from './tokens';
import { Icon } from './icons';
import { usePortalRuntime } from './runtime';

type Estado = { tipo: 'erro' | 'ok'; texto: string } | null;

export function PasswordSetting({ t, tenantId }: { t: PortalTokens; tenantId: string }) {
  const { demo } = usePortalRuntime();
  const [aberto, setAberto] = useState(false);
  const [atual, setAtual] = useState('');
  const [nova, setNova] = useState('');
  const [confirma, setConfirma] = useState('');
  const [mostrar, setMostrar] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [estado, setEstado] = useState<Estado>(null);

  function fechar() {
    setAberto(false);
    setAtual('');
    setNova('');
    setConfirma('');
    setMostrar(false);
  }

  async function enviar(e: React.FormEvent) {
    e.preventDefault();
    setEstado(null);

    // Conferências que não precisam do servidor, com o texto que ele daria.
    if (nova.length < 6) return setEstado({ tipo: 'erro', texto: 'A senha nova precisa de pelo menos 6 caracteres.' });
    if (nova !== confirma) return setEstado({ tipo: 'erro', texto: 'A confirmação não bate com a senha nova.' });
    if (nova === atual) return setEstado({ tipo: 'erro', texto: 'A senha nova precisa ser diferente da atual.' });

    setOcupado(true);
    try {
      if (!demo) {
        const r = await fetch('/api/portal/auth/password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tenant_id: tenantId, current_password: atual, new_password: nova }),
        });
        if (!r.ok) {
          const body = (await r.json().catch(() => null)) as { error?: string } | null;
          setEstado({ tipo: 'erro', texto: body?.error ?? 'Não foi possível alterar a senha agora.' });
          return;
        }
      }
      fechar();
      setEstado({ tipo: 'ok', texto: 'Senha alterada. Use a nova no próximo acesso.' });
    } catch {
      setEstado({ tipo: 'erro', texto: 'Sem conexão. Confira a internet e tente de novo.' });
    } finally {
      setOcupado(false);
    }
  }

  const campo: React.CSSProperties = {
    width: '100%',
    height: 46,
    borderRadius: t.radiusSm,
    border: `1px solid ${t.border}`,
    background: t.surfaceSolid,
    color: t.text,
    padding: '0 14px',
    fontSize: 15,
    fontFamily: 'inherit',
    outline: 'none',
    boxSizing: 'border-box',
  };

  const rotulo: React.CSSProperties = { fontSize: 12.5, fontWeight: 600, color: t.text2, marginBottom: 6, display: 'block' };

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
        <span style={{ color: t.accent, display: 'flex', flexShrink: 0 }}>
          <Icon name="lock" size={18} />
        </span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 14, fontWeight: 600 }}>Senha de acesso</div>
          <div style={{ fontSize: 12.5, color: t.text2, lineHeight: 1.45, marginTop: 2 }}>
            A mesma senha da central do assinante.
          </div>
        </div>
        {!aberto && (
          <button
            type="button"
            onClick={() => {
              setAberto(true);
              setEstado(null);
            }}
            style={{
              flexShrink: 0,
              height: 34,
              padding: '0 14px',
              borderRadius: 999,
              border: `1px solid ${t.border}`,
              background: t.accentSoft,
              color: t.accent,
              fontSize: 13,
              fontWeight: 600,
              fontFamily: 'inherit',
              cursor: 'pointer',
            }}
          >
            Alterar
          </button>
        )}
      </div>

      {aberto && (
        <form onSubmit={enviar} style={{ marginTop: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <label>
            <span style={rotulo}>Senha atual</span>
            <input
              style={campo}
              type={mostrar ? 'text' : 'password'}
              autoComplete="current-password"
              required
              autoFocus
              value={atual}
              onChange={(e) => setAtual(e.target.value)}
            />
          </label>
          <label>
            <span style={rotulo}>Senha nova</span>
            <input
              style={campo}
              type={mostrar ? 'text' : 'password'}
              autoComplete="new-password"
              required
              minLength={6}
              maxLength={32}
              value={nova}
              onChange={(e) => setNova(e.target.value)}
            />
          </label>
          <label>
            <span style={rotulo}>Confirme a senha nova</span>
            <input
              style={campo}
              type={mostrar ? 'text' : 'password'}
              autoComplete="new-password"
              required
              maxLength={32}
              value={confirma}
              onChange={(e) => setConfirma(e.target.value)}
            />
          </label>

          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: t.text2, cursor: 'pointer' }}>
            <input type="checkbox" checked={mostrar} onChange={(e) => setMostrar(e.target.checked)} />
            Mostrar senhas
          </label>

          {estado?.tipo === 'erro' && (
            <div role="alert" style={{ fontSize: 13, color: t.danger, lineHeight: 1.45 }}>
              {estado.texto}
            </div>
          )}

          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              onClick={() => {
                fechar();
                setEstado(null);
              }}
              disabled={ocupado}
              style={{
                flex: 1,
                height: 44,
                borderRadius: 12,
                border: `1px solid ${t.border}`,
                background: 'transparent',
                color: t.text,
                fontSize: 14,
                fontWeight: 600,
                fontFamily: 'inherit',
                cursor: 'pointer',
              }}
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={ocupado}
              style={{
                flex: 1,
                height: 44,
                borderRadius: 12,
                border: 'none',
                background: t.accentGrad,
                color: t.accentFg,
                fontSize: 14,
                fontWeight: 600,
                fontFamily: 'inherit',
                cursor: ocupado ? 'default' : 'pointer',
                opacity: ocupado ? 0.6 : 1,
              }}
            >
              {ocupado ? 'Salvando…' : 'Salvar senha'}
            </button>
          </div>
        </form>
      )}

      {!aberto && estado && (
        <div
          role="status"
          style={{
            marginTop: 12,
            fontSize: 13,
            lineHeight: 1.45,
            color: estado.tipo === 'ok' ? t.success : t.danger,
          }}
        >
          {estado.texto}
        </div>
      )}
    </div>
  );
}
