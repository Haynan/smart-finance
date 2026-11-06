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

## US-00-03 — testes e banco local

- RED: bootstrap 2 falhas, `Rateio monetário ainda ausente` e `Proteção de banco local ainda ausente`; GREEN 3/3 após implementação.
- `pnpm test:coverage`: 14 testes, 5 arquivos; dinheiro 100% de branches/linhas; total 97,29% linhas e 89,36% branches. Propriedade de conservação executada 1.000 vezes com seed 20261106.
- MSW 3 renomeou `onUnhandledRequest` para `onUnhandledFrame`. A checagem de tipos detectou a mudança. A prova contra servidor HTTP local falhou quando o modo foi alterado para bypass (requisição chegou e respondeu 200) e passou em error (zero contatos). Nenhuma chamada bancária real.
- `pnpm db:start`: Supabase CLI 3.0.0, PostgreSQL 17.11, stack smart-finance saudável. Chaves exclusivamente locais em `.env.local`, ignorado no Git, sem imprimir valores.
- `pnpm db:reset:local` reconstruiu somente essa stack; `pnpm test:db` aprovou 5 asserções pgTAP depois do reset; `pnpm db:types` gerou tipos do schema local. Identidades sintéticas A/B/externa seedadas; famílias e E01–E06 em fixtures JSON. Tabelas financeiras/RLS de negócio pertencem à Sprint 01.
- `pnpm test:e2e`: 6/6 em Chromium, Firefox e WebKit, incluindo axe e larguras 320/360/390/768/1440. Primeira inspeção teve favicon 404; ícone local acrescentado, sem fonte/imagem externa.
- `pnpm typecheck` aprovado depois do ajuste MSW. O teste de ambiente foi movido de bootstrap para Vitest; conserva seus cenários RED/GREEN originais.
- Arquivos: tests, vitest/playwright, fixtures, money/allocate, scripts/local-database, supabase/config/seed/tests e database.types.ts. Commit da entrega registrado no histórico da história.
