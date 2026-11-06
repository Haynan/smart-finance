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

## US-00-04 — pipeline e segurança

- RED: `pnpm test:bootstrap` apresentou 2 falhas: workflow ausente e inspeção de bundle ausente. GREEN: 5/5 após implementação.
- Prova fail-fast: `APP_ENV=test` e `PLUGGY_MODE=personal` fizeram `pnpm verify` encerrar com código 1 em env:check, sem executar etapas posteriores. Variáveis de prova removidas do processo em seguida.
- Validação integral: `pnpm verify` executado com Node 24.22.2 e Pluggy mock, **exit 0**. Ambiente, lint, Prettier, tipos, 5 bootstrap, 14 Vitest, 5 pgTAP, 6 Playwright/axe nos três engines, build e segurança aprovados. 1.000 execuções da propriedade monetária com seed fixo.
- CT-40: build com segredo sentinela exclusivamente sintético no servidor; 11 arquivos cliente inspecionados sem sentinela/chaves secretas. `.env.local`, builds, cobertura e relatórios confirmados como ignorados pelo Git.
- `pnpm audit --audit-level=high` terminou com exit 0: 1 moderada em minimatch de desenvolvimento, nenhuma alta/crítica. Avaliação e referência em DECISOES.md; não declarar auditoria sem vulnerabilidades.
- Workflow validado por contrato local; actions e SHAs conferidos contra os repositórios oficiais. Sem deploy ou secrets de produção; retenção de artefatos sintéticos de três dias. Nenhum push e nenhuma execução GitHub Actions nesta entrega.
- Revisão de fluxo: configuração server-only → página sintética; scripts de banco → CLI local sem argumentos externos → PostgreSQL; CI → verify com interrupção na primeira falha. Sem achados bloqueantes no escopo da Sprint 00; limitações de ferramentas registradas.
- Commits das histórias anteriores: US-00-01 `dbc2644`, US-00-02 `e4d12b8`, US-00-03 `009d2ae`. A referência da US-00-04 é o commit `ci: concluir verificações e documentação da US-00-04`, localizável no histórico sem referência circular ao próprio hash.

## Limites do aceite

Sprint 00 é fundação, não aceite dos fluxos financeiros futuros. Cobertura monetária implementada: CT-01/04 e invariantes do helper; exemplos E01–E06 foram preparados como fixtures, sem declarar todos os cenários funcionais aprovados. Não foram testados login Google, RLS financeiro, Pluggy externo, backup de produção, execução remota do CI ou deploy. Nada disso foi apresentado como concluído.

### Conferência final de retomada

`pnpm install --frozen-lockfile` aprovado após todos os ajustes de dependências. Declarações next-env.d.ts regeneradas por `pnpm typecheck` depois de remover somente a saída gerada; passaram a ser ignoradas, conforme documentação TypeScript do Next. Bloco oficial Next do AGENTS preservado. Verificações da aplicação permanecem as do verify integral; alteração final é de documentação/rastreamento de arquivos gerados.

## US-00-04 — redução da matriz para Chromium

Os resultados com seis testes/três engines acima são históricos da primeira entrega. Política vigente: Chromium apenas, conforme solicitação do proprietário.

- RED: o novo contrato falhou porque o workflow ainda instalava chromium/firefox/webkit.
- GREEN: `pnpm test:bootstrap`, 6/6; o contrato verifica tanto a instalação exata no CI quanto a lista de projetos carregada da configuração real.
- `pnpm exec playwright test --list`: somente 2 testes, ambos Chromium (jornada inicial e axe).
- `pnpm test:e2e`: 2/2 aprovados; `pnpm typecheck` aprovado. Nenhuma mudança na aplicação, nos cenários financeiros ou nas regras de segurança.
- Revisão da redução: os mesmos testes e viewports continuam executados, eliminando apenas a multiplicação por engines. Histórico anterior preservado; Firefox/WebKit não são obrigatórios nem instalados no CI atual.
- Acompanhamento da PR #1 até integração autorizado pelo proprietário; execução remota será conferida no commit que contiver esta alteração.
