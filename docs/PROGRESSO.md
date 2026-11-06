# Progresso

Escopo autorizado: todas as sprints do PRD, com TDD/Ponytail full, revisão independente por sprint e acompanhamento da PR até merge. Node 24, ambiente local e dados sintéticos; nenhuma conexão bancária pessoal ou produção autorizada.

| História | Estado    | Evidência / próximo passo                                                           |
| -------- | --------- | ----------------------------------------------------------------------------------- |
| US-00-01 | Concluída | dbc2644: contrato e retomada; RED/GREEN                                             |
| US-00-02 | Concluída | e4d12b8: scaffold, versões, env, lint, tipos e build                                |
| US-00-03 | Concluída | 009d2ae: banco local/reset, 14 Vitest, 5 pgTAP, 6 Playwright                        |
| US-00-04 | Concluída | verify completo aprovado; 5 bootstrap, 14 Vitest, 5 pgTAP, 6 E2E; CI local validado |

G0 aprovado: Node 24, banco local, testes e reset protegido. GS: sem credenciais da aplicação de desenvolvimento; não bloqueia Sprint 00. G1/G2: posteriores e não autorizados.

Sprint 00 integrada em [PR #1](https://github.com/Haynan/smart-finance/pull/1), commit `96f1685`. CI do head `2803ece` aprovado: run `42226456938` (PR) e `42226449670` (push). Manter cada cenário futuro pendente até a história própria; fixtures E01–E06 disponíveis não significam cálculos/fluxos financeiros já implementados.

Política atual de navegador: somente Chromium no CI/local, por decisão do proprietário em 06/11/2026. Os contadores com 6 E2E da tabela registram a entrega inicial; a redução foi validada com 2 E2E/axe e 6 contratos bootstrap.

Sprint 01 integrada pela [PR #2](https://github.com/Haynan/smart-finance/pull/2), squash `698ecd1`. US-01-01–05 validadas; Astra read-only xhigh **APPROVED** para `b171594`. CI do head `e83df9b`: runs `42235401961` (PR) e `42235370466` (push) success; árvore integrada idêntica ao head testado.

Sprint 02 implementada na branch `codex/sprint-02-base-produto`, **aguardando Astra read-only xhigh antes de PR/merge**. US-02-01: shell, navegação, filtros/privacidade, foco, axe e reflow. US-02-02: parsers exatos, campos, confirmação comum, RHF preservando dados e desfazer auditado com conflitos. US-02-03: tabela/cards do histórico, estados, paginação, filtros e retorno do detalhe. US-02-04: preparação pessoal retomável com renda/corte em rascunho e integração não liberada; não confirma valores financeiros. US-02-05: manifest/ícones, cache público restrito, offline genérico e limpeza no logout. Verify: 6 bootstrap, 29 Vitest, 71 pgTAP, três probes e 12 E2E Chromium; jornadas repetidas na build de produção local após reconstrução sintética das migrações finais. CT-48 financeiro completo permanece na US-03-03, conforme introdução progressiva da §11.1. Próxima etapa: congelar candidato e aguardar revisão; não iniciar Sprint 03 antes da aprovação/integração.

Google real: NOT_RUN, depende de PRE-11–13; o PRD permite testes locais sem esse provedor. GS/Pluggy: ainda sem credenciais externas, não bloqueia Sprint 01. G1/G2 continuam dependendo das preparações próprias e não autorizam automaticamente produção.
