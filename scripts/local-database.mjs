import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export function assertLocalDatabase(env, args = []) {
  if (
    args.length ||
    env.SUPABASE_PROJECT_REF ||
    !['local', 'test'].includes(env.APP_ENV || 'local')
  ) {
    throw new Error(
      'Operação restrita à stack local smart-finance; referências e argumentos externos são recusados.',
    );
  }
  const database = new URL(
    env.DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:54322/postgres',
  );
  if (
    !['postgresql:', 'postgres:'].includes(database.protocol) ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(database.hostname) ||
    database.port !== '54322' ||
    database.pathname !== '/postgres'
  ) {
    throw new Error('Banco diferente do PostgreSQL local esperado.');
  }
  const api = new URL(env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321');
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(api.hostname) || api.port !== '54321') {
    throw new Error('API Supabase não é a stack local esperada.');
  }
}

function cli(args) {
  const result = spawnSync(process.execPath, ['node_modules/supabase/dist/supabase.js', ...args], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, SUPABASE_TELEMETRY_DISABLED: '1' },
  });
  if (result.error || result.status !== 0) {
    const detail = (result.stderr || '')
      .split('\n')
      .filter((line) => !/key|secret|token|password|jwt|postgresql/i.test(line))
      .slice(-12)
      .join('\n');
    throw new Error(`Supabase ${args[0]} falhou (código ${result.status}). ${detail}`);
  }
  return result.stdout;
}

export function runDatabase(command, env = process.env, extraArgs = []) {
  assertLocalDatabase(env, extraArgs);
  if (
    !/^project_id\s*=\s*"smart-finance"$/m.test(readFileSync('supabase/config.toml', 'utf8')) ||
    existsSync('supabase/.temp/project-ref')
  ) {
    throw new Error('Projeto local inesperado ou vinculado a projeto remoto.');
  }
  switch (command) {
    case 'start':
      console.log('Iniciando a stack local smart-finance; nenhuma credencial será impressa.');
      cli(['start']);
      if (!existsSync('.env.local')) {
        const status = JSON.parse(cli(['status', '-o', 'json']));
        assertLocalDatabase({
          NEXT_PUBLIC_SUPABASE_URL: status.API_URL,
          DATABASE_URL: status.DB_URL,
        });
        if (!status.PUBLISHABLE_KEY || !status.SECRET_KEY)
          throw new Error('Chaves locais não disponíveis.');
        writeFileSync(
          '.env.local',
          [
            'APP_ENV=local',
            'PLUGGY_MODE=mock',
            'APP_BASE_URL=http://127.0.0.1:3000',
            `NEXT_PUBLIC_SUPABASE_URL=${status.API_URL}`,
            `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=${status.PUBLISHABLE_KEY}`,
            `SUPABASE_SECRET_KEY=${status.SECRET_KEY}`,
            '',
          ].join('\n'),
          { flag: 'wx', mode: 0o600 },
        );
        console.log('.env.local criado somente com chaves da stack local.');
      }
      console.log('Stack local iniciada.');
      break;
    case 'reset':
      cli(['db', 'reset']);
      console.log('Banco local reconstruído com fixtures sintéticas.');
      break;
    case 'test':
      console.log(cli(['test', 'db']));
      break;
    case 'types':
      mkdirSync('src/server/db', { recursive: true });
      writeFileSync(
        'src/server/db/database.types.ts',
        cli(['gen', 'types', 'typescript', '--schema', 'public']).replace(/[\t ]+$/gm, ''),
      );
      console.log('Tipos gerados a partir do banco local.');
      break;
    default:
      throw new Error('Comando de banco não permitido.');
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    runDatabase(process.argv[2], process.env, process.argv.slice(3));
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Falha na operação local.');
    process.exitCode = 1;
  }
}
