# Skills do desenvolvimento

B0: `ponytail:ponytail` 5.3.3 em nível full e `test-driven-development` local. São reutilizadas do perfil; não foram copiadas para o projeto.

| Código  | Skill / uso                                                                              |
| ------- | ---------------------------------------------------------------------------------------- |
| K01     | Vercel Bootstrap: scaffold; somente a parte compatível com ambiente local Supabase       |
| K02     | Vercel Env Vars: fronteiras de segredos e ambientes                                      |
| K03     | Vercel Create a Backend: servidor no próprio Next.js                                     |
| K04     | Vercel Functions: runtime, webhooks, orçamento e limites de execução                     |
| K05     | Vercel Routing Middleware: sessão/proxy nas histórias futuras                            |
| K06     | Vercel React Best Practices: revisão de componentes                                      |
| K07     | Vercel Verification: verificar fluxo implementado com evidência real                     |
| K08     | Vercel Deployments CI/CD: pipeline; nenhuma publicação nesta sprint                      |
| K09     | Vercel Access Protected Deployment: preview futuro                                       |
| K10–K12 | pluggy-integration, pluggy-open-finance e pluggy-doctor: integração/revisão na Sprint 04 |
| K13     | Frontend UI Engineering e Frontend Patterns: UI acessível, conforme PRD                  |
| K14     | Postgres Patterns: SQL, constraints e RLS                                                |
| K15     | Security Review: ambiente, arquivos e fronteiras                                         |
| K16     | Code Review and Quality e Ponytail Review: revisão da entrega                            |
| K17     | Spec/Planning/Documentation: manter o PRD e as decisões existentes                       |

Caminhos conferidos: TDD em `C:/Users/haynan.penha/.codex/skills/test-driven-development/SKILL.md`; Ponytail em `C:/Users/haynan.penha/.codex/plugins/cache/ponytail/ponytail/5.3.3/skills/ponytail/SKILL.md`; Pluggy em `C:/Users/haynan.penha/.codex/skills/<nome>/SKILL.md`, commit `1e3ac7f062151cc0a9f06a95de9c33083402d1c9`. Demais caminhos e inventário: seção 16 do PRD. Redescobrir o cache após atualizações.

Nesta sprint também se aplicam Git Workflow, Incremental Implementation e CI/CD and Automation. Na retomada de 16/11/2026, Git Workflow e Code Review and Quality foram reutilizadas do plugin agent-skills 0.6.16; Ponytail full permanece em 5.3.3. Brainstorming e Writing Plans retomam as decisões e os checklists existentes, conforme K17 e `DECISOES.md`. Não há MCP Pluggy nem Chrome DevTools configurado; testes reproduzíveis usam Playwright. Não instalar outro plugin ou iniciar agentes paralelos como requisito implícito.

O template de veredito do Pluggy Doctor menciona produção. Nesta fase, as instruções do proprietário e os gates do PRD limitam o parecer à integração sintética local; aprovação de código não autoriza produção nem substitui smoke externo. O diagnóstico sem MCP usa documentação oficial via web e registra a limitação. Implementações paralelas só seguem a autorização explícita do proprietário, com arquivos/contratos exclusivos e revisão pelo principal.

Em 16/11/2026, o proprietário invocou `gov365-design-system` somente para organização de componentes, excluindo visual/fontes. Consultadas a skill global e suas referências de montagem/receitas/pacote; a implementação mantém Next/shadcn/Radix existentes e usa o visual escuro de `Haynan/finance-ai` com azul e Mulish. A escolha explícita substitui tema claro/Uber e dispensa nova entrevista de direção. `vercel:react-best-practices` foi aplicada à revisão das alterações TSX; o PRD/K17 e `DESIGN_SYSTEM.md` continuam sendo o contrato de execução.
