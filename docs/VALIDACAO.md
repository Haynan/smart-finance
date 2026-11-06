# Evidências de validação

## US-00-01 — contrato e retomada

- Base: `bcb4340`; commit da entrega será registrado após aprovação das verificações.
- `pnpm node --version`: **v24.22.2**, sem troca do Node global.
- RED: `pnpm test:bootstrap` — **1 falha**, `Documento obrigatório ausente: AGENTS.md`.
- GREEN: `pnpm test:bootstrap` — **1 aprovado**, após criar a documentação. `git diff --check` aprovado.
- Arquivos: `AGENTS.md`, `README.md`, `docs/{PROGRESSO,DECISOES,OPERACAO,VALIDACAO,SKILLS}.md`, `.npmrc`, `.node-version`, `package.json`, `tests/bootstrap/repository.test.mjs`.
- A primeira tentativa de `pnpm node` sem manifest foi bloqueada por ausência de `package.json`; isso foi configuração do bootstrap e não foi contado como RED funcional.

Nenhuma evidência deste documento comprova integração Pluggy, login pessoal, produção ou funcionalidades financeiras futuras.
