import { X509Certificate } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { requireTenantApi } from '@/lib/auth/api-guard';
import { rateLimitResponse } from '@/lib/rate-limit-shared';
import { auditApp } from '@/lib/tenant/app-audit';
import { open } from '@/lib/tenant/secret-box';
import { inspectKeystore } from '../../../../../../../scripts/keystore-crypto.mjs';

// Certificado público da chave de upload, em PEM. É o equivalente a
// `keytool -export -rfc -alias upload`: o que o provedor manda ao Google ao
// pedir a redefinição da chave de upload.
//
// Só o certificado. A keystore (.jks) nunca sai por rota nenhuma.
// Dono do provedor ou super administrador (que entra como dono).

export const runtime = 'nodejs';

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const auth = await requireTenantApi(id, 'owner');
  if (auth.error) return auth.error;

  const limited = await rateLimitResponse(
    `upload-cert:${id}:${auth.userId}`,
    10,
    10 * 60_000,
    () => 'Muitos downloads seguidos. Tente de novo em alguns minutos.',
  );
  if (limited) return limited;

  const { data } = await auth.admin
    .from('tenant_apps')
    .select(
      'package_id, keystore_sha256, upload_cert_pem, migration_enabled, migration_pem_downloaded_at, keystore_data, keystore_password, keystore_alias',
    )
    .eq('tenant_id', id)
    .maybeSingle();
  const app = data as {
    package_id: string;
    keystore_sha256: string | null;
    upload_cert_pem: string | null;
    migration_enabled: boolean;
    migration_pem_downloaded_at: string | null;
    keystore_data: string | null;
    keystore_password: string | null;
    keystore_alias: string | null;
  } | null;

  if (!app?.keystore_sha256) {
    return NextResponse.json(
      { error: 'Este provedor ainda não tem chave de upload. Gere o primeiro build para criá-la.' },
      { status: 404 },
    );
  }

  // Keystores criadas antes de o runner devolver o certificado não têm o PEM
  // guardado. O servidor tem as chaves de cifra, então extrai daqui mesmo,
  // confere com o SHA-256 e grava — só o certificado público.
  if (!app.upload_cert_pem) {
    const keystore = open(app.keystore_data);
    const password = open(app.keystore_password);
    let certPem: string | null = null;
    if (keystore && password) {
      try {
        const info = inspectKeystore(keystore, password, app.keystore_alias ?? 'linkhub');
        if (info.sha256 === app.keystore_sha256.toUpperCase()) certPem = info.certPem;
      } catch {
        certPem = null;
      }
    }
    if (!certPem) {
      return NextResponse.json(
        { error: 'Não foi possível extrair o certificado desta chave. Rode scripts/recifrar-keystores.mjs.' },
        { status: 409 },
      );
    }
    await auth.admin
      .from('tenant_apps')
      .update({ upload_cert_pem: certPem } as never)
      .eq('tenant_id', id)
      .is('upload_cert_pem', null);
    app.upload_cert_pem = certPem;
  }

  // Confere antes de entregar: o arquivo tem que bater com o SHA-256 da tela.
  let fingerprint: string;
  try {
    fingerprint = new X509Certificate(app.upload_cert_pem).fingerprint256.toUpperCase();
  } catch {
    return NextResponse.json({ error: 'O certificado guardado está corrompido.' }, { status: 500 });
  }
  if (fingerprint !== app.keystore_sha256.toUpperCase()) {
    return NextResponse.json(
      { error: 'O certificado guardado não confere com a chave de upload. Nada foi baixado.' },
      { status: 500 },
    );
  }

  await auditApp({
    tenantId: id,
    actorUserId: auth.userId,
    action: 'app.upload_cert_downloaded',
    metadata: { sha256: fingerprint, via_platform: auth.viaPlatform },
  });
  if (app.migration_enabled && !app.migration_pem_downloaded_at) {
    await auth.admin
      .from('tenant_apps')
      .update({ migration_pem_downloaded_at: new Date().toISOString() } as never)
      .eq('tenant_id', id);
  }

  return new NextResponse(`${app.upload_cert_pem.trim()}\n`, {
    headers: {
      'Content-Type': 'application/x-pem-file',
      'Content-Disposition': `attachment; filename="upload_certificate-${app.package_id}.pem"`,
      'Cache-Control': 'no-store',
      'X-Upload-Cert-SHA256': fingerprint,
    },
  });
}
