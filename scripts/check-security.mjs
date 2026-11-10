import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function assertClientSafe(source, secrets = []) {
  assert.ok(
    !secrets.some((secret) => secret && source.includes(secret)),
    'Segredo encontrado no bundle cliente.',
  );
  if (
    /sb_secret_[A-Za-z0-9_-]{10,}|NEXT_PUBLIC_[A-Z_]*(?:SECRET|TOKEN|PASSWORD|PRIVATE_KEY)/.test(
      source,
    )
  ) {
    throw new Error('Credencial privada encontrada no bundle cliente.');
  }
}

function scan(directory, secrets) {
  let count = 0;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) count += scan(path, secrets);
    else {
      assertClientSafe(readFileSync(path, 'utf8'), secrets);
      count++;
    }
  }
  return count;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    assert.ok(existsSync('.next/static'), 'Execute pnpm build antes da inspeção dos bundles.');
    const secrets = [
      'sprint00-synthetic-server-secret',
      process.env.SUPABASE_SECRET_KEY,
      process.env.PLUGGY_A_CLIENT_SECRET,
      process.env.PLUGGY_B_CLIENT_SECRET,
      process.env.PLUGGY_A_WEBHOOK_SECRET,
      process.env.PLUGGY_B_WEBHOOK_SECRET,
      process.env.CRON_SECRET,
    ];
    const count = scan('.next/static', secrets);
    assert.ok(count > 0, 'Nenhum bundle inspecionado.');
    console.log(`Segurança: ${count} arquivos cliente inspecionados; nenhum segredo detectado.`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Falha na inspeção de segurança.');
    process.exitCode = 1;
  }
}
