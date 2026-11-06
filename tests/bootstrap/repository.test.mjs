import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

test('US-00-01: instruções e documentação permitem retomar sem a conversa', () => {
  for (const file of [
    'AGENTS.md',
    'README.md',
    'docs/PROGRESSO.md',
    'docs/DECISOES.md',
    'docs/OPERACAO.md',
    'docs/VALIDACAO.md',
    'docs/SKILLS.md',
  ]) {
    assert.ok(existsSync(file), `Documento obrigatório ausente: ${file}`);
  }
  const instructions = readFileSync('AGENTS.md', 'utf8');
  for (const term of ['PRD_FINANCAS_DO_CASAL.md', 'TDD', 'Ponytail', 'sintéticos', 'produção']) {
    assert.ok(instructions.includes(term), `Contrato ausente: ${term}`);
  }
  const progress = readFileSync('docs/PROGRESSO.md', 'utf8');
  for (const story of ['US-00-01', 'US-00-02', 'US-00-03', 'US-00-04']) {
    assert.ok(progress.includes(story), `História sem rastreio: ${story}`);
  }
});
