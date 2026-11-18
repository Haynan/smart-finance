import { spawnSync } from 'node:child_process';

export function checkDevAudit(report, status) {
  const totals = report?.metadata?.vulnerabilities;
  if (
    report?.error ||
    !report?.advisories ||
    !Number.isInteger(totals?.high) ||
    !Number.isInteger(totals?.critical)
  )
    throw new Error('Relatório da auditoria de desenvolvimento indisponível.');
  const blocking = Object.values(report.advisories).filter(
    ({ severity }) => severity === 'high' || severity === 'critical',
  );
  if (status === 0 && totals.high === 0 && totals.critical === 0 && !blocking.length) return;

  // shortcut: exceção para o picomatch do ESLint, remover quando as versões corrigidas estiverem instaladas.
  if (status === 1 && totals.high > 0 && totals.critical === 0 && blocking.length === 1) {
    const advisory = blocking[0];
    if (
      advisory.severity === 'high' &&
      advisory.module_name === 'picomatch' &&
      advisory.cves?.length === 1 &&
      advisory.cves[0] === 'CVE-2026-112366' &&
      advisory.patched_versions === '<0.0.0' &&
      advisory.findings?.length === totals.high &&
      advisory.findings.every(
        ({ version, paths }) =>
          ['2.3.2', '4.0.7'].includes(version) &&
          paths?.length &&
          paths.every(
            (path) => path.startsWith('.>eslint-config-next>') && path.endsWith('>picomatch'),
          ),
      )
    )
      return 'CVE-2026-112366 permanece nas dependências de desenvolvimento do ESLint.';
  }
  throw new Error(
    'Auditoria de desenvolvimento bloqueada. Execute pnpm audit --dev para conferir os avisos.',
  );
}

if (import.meta.main) {
  try {
    const audit = spawnSync(
      process.execPath,
      [process.env.npm_execpath, 'audit', '--dev', '--audit-level=high', '--json'],
      { encoding: 'utf8' },
    );
    if (audit.error) throw audit.error;
    console.log(
      checkDevAudit(JSON.parse(audit.stdout), audit.status) ??
        'Auditoria de desenvolvimento aprovada.',
    );
  } catch {
    console.error(
      'Auditoria de desenvolvimento indisponível ou bloqueada. Execute pnpm audit --dev para conferir.',
    );
    process.exitCode = 1;
  }
}
