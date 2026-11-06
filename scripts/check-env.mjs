import { readEnv } from '../src/lib/env/schema.ts';

try {
  const env = readEnv(process.env);
  console.log(
    `Ambiente válido: ${env.APP_ENV}; Pluggy: ${env.PLUGGY_MODE}. Valores de credenciais omitidos.`,
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Ambiente inválido.');
  process.exitCode = 1;
}
