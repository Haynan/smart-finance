# Decisões de implementação

## US-00-01 — ambiente e contrato

- Base: commit `bcb4340`; branch `codex/sprint-00-fundacao`. PRD é o contrato; não criar planos ou skills duplicados.
- Node 24.22.2 selecionado por `use-node-version` no `.npmrc` e `.node-version`. `pnpm node --version` confirmou o runtime; Node global preservado.
- pnpm inicial: 10.12.2, já disponível; versão será conferida antes do lockfile definitivo.
- Recomendações cloud-first/Neon/fontes remotas/tema escuro da skill Vercel Bootstrap não se aplicam: o usuário autorizou preparação local com Supabase e o PRD exige fonte do sistema e tema claro.
- Skills são apoio do agente, não dependências do aplicativo; inventário em `SKILLS.md`.
- Sprints posteriores não serão implementadas antecipadamente. Serviços de backup, autenticação Google e integração externa serão entregues nas histórias próprias.

Fontes consultadas nesta sprint: [Next.js instalação](https://nextjs.org/docs/app/getting-started/installation), [Vitest em Next.js](https://nextjs.org/docs/app/guides/testing/vitest), [Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started), [pnpm 10](https://pnpm.io/10.x/settings).

## US-00-02 — versões e segurança do scaffold

- Fixados Next 16.4.5, React/React DOM 19.3.1, TypeScript 5.9.3, Tailwind/PostCSS 4.3.4, Zod 4.6.7 e pnpm 10.34.9. Todas as versões diretas exatas; lockfile único. Node 24.22.2 continua selecionado por projeto.
- ESLint 9.39.5 é o maior major aceito pelos plugins import/react/jsx-a11y trazidos por eslint-config-next 16.4.5. ESLint 10.14.0 foi conferido, mas gera conflitos de peers. Limitação: ESLint 9 está depreciado; atualizar assim que o conjunto Next/plugins suportar o major mantido. Não suprimir regras nem peers para forçar a atualização.
- O scaffold atual ativa cacheComponents/partialPrefetching e loader Tailwind Turbopack por padrão. Foram removidos porque não são necessários à fundação e o produto não permite cache compartilhado de finanças; Tailwind usa PostCSS existente.
- Dependências de funcionalidades futuras serão adicionadas na história correspondente. shadcn new-york está configurado, sem gerar componentes ociosos. PRD não é reformatado em massa; Prettier valida os demais arquivos.

## US-00-03 — escopo da fundação

- Supabase CLI 3.0.0 fixa. Nessa versão, reset e geração de tipos são locais por padrão e remoto exige --remote; o wrapper não aceita argumentos extras/referência de projeto e rejeita URLs fora de localhost:54321/54322. `--local` foi removido do comando gen types; usar a interface efetivamente verificada por --help.
- Schema público inicialmente vazio: não antecipar modelo financeiro/RLS da Sprint 01. Seed cria apenas três identidades fictícias; fixtures JSON contêm famílias e E01–E06 para as histórias futuras. Isso não comprova CT-38 completo.
- Somente o helper financeiro mínimo necessário a CT-01/04 foi implementado; políticas, parcelamento, acerto e banco financeiro ficam nas histórias próprias.
- Vitest 5.1.0, MSW 3.0.4, Playwright 1.65.0 e demais dependências de teste fixadas no manifest/lockfile. Usar onUnhandledFrame:error no MSW 3; prova de zero contato evita confundir erro de DNS com bloqueio de rede.
- Supabase não recebe chave OpenAI nem usa Analytics/Edge/Realtime/vector nesta fundação. Sem credenciais cloud, IA, OAuth Google ou Pluggy.

## US-00-04 — qualidade e limites da auditoria

- Workflow GitHub Actions com Ubuntu 24.04, permissões contents:read, credenciais de checkout não persistidas, actions fixadas em SHAs verificados nas origens oficiais e artefatos apenas de testes sintéticos por três dias. Não há deploy, secrets de produção ou pull_request_target.
- O verify executa build antes da inspeção de segurança para analisar os bundles realmente produzidos; unidade e integração executam juntas em test:coverage. A matriz inicial incluía axe em três browsers; foi substituída pela decisão Chromium abaixo. test:a11y permite execução isolada.
- `pnpm audit`: 1 moderada, nenhuma alta/crítica. [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) em minimatch 10.2.6 via typescript-eslint/typescript-estree, apenas ferramenta de desenvolvimento. O ataque exige padrão glob controlado pelo atacante com optimizationLevel >= 2; não há esse caminho na aplicação, que não importa minimatch. Não forçar upgrade transitivo de major incompatível. Acompanhar atualização do conjunto Next/ESLint; registro não é declaração de que o pacote esteja corrigido.
- A validação do workflow nesta sprint é local/estrutural. A execução remota GitHub Actions só poderá ser atestada após push; nenhum push/deploy foi solicitado ou realizado.

## US-00-02 — arquivos gerados no primeiro dev server

- Next 16.4.5 acrescenta seu bloco oficial de orientações ao AGENTS.md ao iniciar dev. O bloco foi preservado e versionado, junto às regras próprias, sem alterar defaults da plataforma.
- next-env.d.ts muda referências entre .next/types e .next/dev/types. É saída gerada, agora ignorada e não rastreada; não manter diff recorrente no repositório. A regeneração foi comprovada removendo somente esse arquivo gerado e executando pnpm typecheck com sucesso.
- Servidor provisório de build e servidor redundante foram encerrados; a entrega usa apenas um dev server na porta 3000 e a stack Supabase local.

## US-00-04 — Chromium como único navegador obrigatório

Decisão do proprietário em 06/11/2026: instalar e executar somente Chromium no CI e no verify local. Firefox/WebKit foram removidos dos projetos padrão, sem criar flags ou outra matriz opcional. Compatibilidade adicional será avaliada se surgir necessidade concreta; o PRD e o README seguem a mesma política. Acessibilidade, responsividade, cenários e demais verificações permanecem obrigatórios.
