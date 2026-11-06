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
