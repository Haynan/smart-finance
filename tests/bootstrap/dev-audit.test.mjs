import assert from 'node:assert/strict';
import test from 'node:test';
import { checkDevAudit } from '../../scripts/check-dev-audit.mjs';

const picomatch = {
  module_name: 'picomatch',
  cves: ['CVE-2026-112366'],
  severity: 'high',
  patched_versions: '<0.0.0',
  findings: [{ version: '4.0.7', paths: ['.>eslint-config-next>tinyglobby>picomatch'] }],
};
const report = (advisory = picomatch) => ({
  advisories: { 1: advisory },
  metadata: { vulnerabilities: { high: 1, critical: 0 } },
});

test('US-06-01: a auditoria permite somente o aviso sem correção na cadeia conhecida do ESLint', () => {
  assert.doesNotThrow(() => checkDevAudit(report(), 1));
  assert.throws(() =>
    checkDevAudit({ ...report(), metadata: { vulnerabilities: { high: 2, critical: 0 } } }, 1),
  );
  assert.throws(() => checkDevAudit(report({ ...picomatch, patched_versions: '>=4.0.8' }), 1));
  assert.throws(() => checkDevAudit(report({ ...picomatch, cves: ['CVE-2026-99999'] }), 1));
  assert.throws(() => checkDevAudit(report({ ...picomatch, severity: 'critical' }), 1));
  assert.throws(() =>
    checkDevAudit(
      report({ ...picomatch, findings: [{ version: '4.0.7', paths: ['.>vite>picomatch'] }] }),
      1,
    ),
  );
  assert.throws(() => checkDevAudit({ error: { code: 'REGISTRY_UNAVAILABLE' } }, 1));
  assert.throws(() =>
    checkDevAudit({ advisories: {}, metadata: { vulnerabilities: { high: 1, critical: 0 } } }, 1),
  );
});
