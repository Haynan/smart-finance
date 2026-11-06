# Decisões de implementação

## US-00-01 — ambiente e contrato

- Base: commit `bcb4340`; branch `codex/sprint-00-fundacao`. PRD é o contrato; não criar planos ou skills duplicados.
- Node 24.22.2 selecionado por `use-node-version` no `.npmrc` e `.node-version`. `pnpm node --version` confirmou o runtime; Node global preservado.
- pnpm inicial: 10.12.2, já disponível; versão será conferida antes do lockfile definitivo.
- Recomendações cloud-first/Neon/fontes remotas/tema escuro da skill Vercel Bootstrap não se aplicam: o usuário autorizou preparação local com Supabase e o PRD exige fonte do sistema e tema claro.
- Skills são apoio do agente, não dependências do aplicativo; inventário em `SKILLS.md`.
- Sprints posteriores não serão implementadas antecipadamente. Serviços de backup, autenticação Google e integração externa serão entregues nas histórias próprias.

Fontes consultadas nesta sprint: [Next.js instalação](https://nextjs.org/docs/app/getting-started/installation), [Vitest em Next.js](https://nextjs.org/docs/app/guides/testing/vitest), [Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started), [pnpm 10](https://pnpm.io/10.x/settings).
