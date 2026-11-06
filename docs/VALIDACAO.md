# Evidências de validação

## US-00-01 — contrato e retomada

- Base: `bcb4340`; entrega no commit `dbc2644`.
- `pnpm node --version`: **v24.22.2**, sem troca do Node global.
- RED: `pnpm test:bootstrap` — **1 falha**, `Documento obrigatório ausente: AGENTS.md`.
- GREEN: `pnpm test:bootstrap` — **1 aprovado**, após criar a documentação. `git diff --check` aprovado.
- Arquivos: `AGENTS.md`, `README.md`, `docs/{PROGRESSO,DECISOES,OPERACAO,VALIDACAO,SKILLS}.md`, `.npmrc`, `.node-version`, `package.json`, `tests/bootstrap/repository.test.mjs`.
- A primeira tentativa de `pnpm node` sem manifest foi bloqueada por ausência de `package.json`; isso foi configuração do bootstrap e não foi contado como RED funcional.

Nenhuma evidência deste documento comprova integração Pluggy, login pessoal, produção ou funcionalidades financeiras futuras.

## US-00-02 — scaffold e ambiente

- RED: `pnpm test:bootstrap` falhou com `Schema de ambiente ainda ausente`; o teste já validava os contratos CT-40/57/58 antes da implementação.
- GREEN: 2/2 testes bootstrap; `pnpm env:check` aprovou local/mock sem credenciais; `pnpm lint`, `pnpm typecheck` e `pnpm build` aprovados. Build estática `/`, sem chamada financeira.
- Scaffold oficial `create-next-app@16.4.5`, em diretório temporário; cópia seletiva de configs, sem sobrescrever PRD/AGENTS/.git. Fontes do sistema e tokens claros do PRD.
- CT-57/58 aqui cobrem configuração; validação de conector/item e integração permanecem para US-04. CT-40 de inspeção de bundles será repetido em US-00-04.
- Arquivos: package/lock/configs, `src/app`, `src/lib/env`, `scripts/check-env.mjs`, `.env.example`, `tests/bootstrap/env.test.mjs`.
