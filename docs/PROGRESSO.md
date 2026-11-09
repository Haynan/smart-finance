# Progresso

Escopo autorizado: todas as sprints do PRD, com TDD/Ponytail full, revisão independente por sprint e acompanhamento da PR até merge. Node 24, ambiente local e dados sintéticos; nenhuma conexão bancária pessoal ou produção autorizada.

**Objetivo ativo atualizado pelo proprietário:** concluir somente até a **Sprint 03**, incluindo revisão Astra, PR, CI e merge. Encerrar este objetivo após essa integração; a execução da Sprint 04 aguarda novo pedido.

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

Sprint 02 integrada pela [PR #3](https://github.com/Haynan/smart-finance/pull/3), squash `34f31e09f640052d61ba7d7fae016c9d6394b7c4`. **Astra read-only xhigh APPROVED `ea4012e`**; somente registro documental posterior. CI do head final `339d1de`: runs `42254360307` (PR) e `42254326198` (push) success; CI pós-merge `42255241983` também success. Árvore integrada idêntica ao head testado e main sincronizada. US-02-01–05 concluídas; verify com 6 bootstrap, 31 Vitest, 71 pgTAP, três probes, 12 E2E Chromium, build/segurança aprovados. Zoom nativo 200% e relato do proprietário com Narrador registrados. CT-02/48 financeiros completos continuam nas histórias da Sprint 03 conforme §11.1. Nas próximas sprints, executar QA local com Computador; pedir intervenção apenas para dependências reais de acesso/chaves/configuração.

Sprint 03 em implementação na branch local `codex/sprint-03-nucleo-financeiro`, baseada em `34f31e0`. **US-03-01–04 concluídas:** dinheiro/calendário, renda, componentes/responsabilidade e contas/movimentos com confirmação em espécie. **US-03-05 parcial:** matemática, pagamentos persistidos e interface validados; falta saldo inicial bilateral explícito e aceite final da história. Concluir antes do gate Astra/PR/merge. Não há nova PR desta sprint.

**US-03-02 validada:** editor mensal, confirmação, histórico financeiro, pesos/projeção, bloqueio de mês fechado e concorrência. `pnpm verify` exit 0 após migração nova reconstruída: 6 bootstrap, 46 Vitest, 102 pgTAP, três probes e 14 E2E Chromium, build/segurança aprovados; dinheiro/datas 100%. A aba conectada também abriu com a fixture sintética e apresentou pesos 70/30 e foco inicial por Tab. Em 06/11/2026 o proprietário retirou o requisito de leitor de tela e pediu QA proporcional ao uso pessoal; não usar Narrador/NVDA nem retomar suas tentativas. Leitura real e zoom nativo desta tela não foram executados e não são gates no contrato atual. Checkboxes fechados pelas evidências existentes e pela alteração explícita de escopo, sem inventar resultado de leitura. Próxima implementação US-03-03; detalhes em `docs/VALIDACAO.md`.

**US-03-03 validada:** seis modos de responsabilidade, compras mistas, desconto/encargo com rateios próprios, snapshot persistido e prévia validada novamente sob lock. Editor, detalhe, listagem paginada e histórico conectados. Migração 005 reconstruída na stack local; `pnpm verify` final exit 0: 6 bootstrap, **57 Vitest, 156 pgTAP, três probes e 17 E2E Chromium**, lint/formato/tipos/build/27 bundles aprovados; dinheiro/datas 100%. Conferidos desktop 1440×900 e mobile 360×800; foco inicial da confirmação corrigido e validado no título visível. Nenhuma compra confirma pagamento; comandos de pagamento/acerto continuam na US-03-05. Não há dependência manual para iniciar a US-03-04.

Google real: NOT_RUN, depende de PRE-11–13; o PRD permite testes locais sem esse provedor. GS/Pluggy: ainda sem credenciais externas, não bloqueia Sprint 01. G1/G2 continuam dependendo das preparações próprias e não autorizam automaticamente produção.

**US-03-04 parcial validada:** migração 006 reconstruída localmente; cadastros, categorias, movimento pendente, vínculo e auditoria conectados. `pnpm verify` exit 0: 6 bootstrap, **65 Vitest, 208 pgTAP, três probes e 19 E2E Chromium**, build/segurança aprovados; dinheiro/datas 100%. Desktop/mobile conferidos com sessão sintética e sem leitor de tela. Pendente a confirmação em espécie pelo motor de contribuição/acerto; não marcar a história como concluída antes dessa integração. Próxima implementação **US-03-05**, sem dependência manual de chaves/acesso.

**US-03-05 em implementação:** núcleo matemático em TS/SQL com paridade real PostgreSQL; payments, payment_contributions, payment_allocations e settlement_postings conectados por RPCs de prévia/registrar/reverter. Versão, idempotência, lock da família, origem única, conservação adiada, RLS/AAL2/aceite, provisório e confirmação em espécie validados. Próximo incremento: Server Actions/formulários de pagamento e reversão, painel/detalhe/histórico e saldo inicial/acerto bilateral explícitos. US-03-04/05 seguem abertas; nenhuma PR da Sprint 03 antes da conclusão e revisão Astra aprovada.

Última verificação: `pnpm verify` **exit 0**, 6 bootstrap, **75 Vitest, 319 pgTAP, três probes e 20 E2E Chromium**, build/segurança aprovados; dinheiro/datas 100%. Migração 008 reconstruída na stack local; E01 persistido gera 430, reversão/reaplicação conserva snapshots, pagamentos parciais após reversão e contribuição dos dois integrantes fecham exatamente. Duas sessões reais A/B exercitam conflitos/limites no PostgREST. Interface de confirmação e saldo inicial continuam pendentes, sem intervenção manual necessária.

**Checkpoint 09/11/2026 — US-03-04 concluída / US-03-05 parcial:** interface de pagamento/reversão, painel acumulado, detalhe e histórico conectados aos RPCs. `pnpm verify` exit 0: **6 bootstrap, 80 Vitest, 319 pgTAP, três probes e 22 E2E Chromium**, build/segurança aprovados. Depois, entrada inválida no formulário e sobreposição do título mobile foram reproduzidas em RED e corrigidas; cobertura, build e **10 E2E afetados** passaram. QA do build em 1440×900/360×800, teclado/foco e privacidade aprovados, sem leitor de tela. Falta o saldo inicial bilateral com aceite do outro integrante; reembolso conciliado pelas duas pontas bancárias continua na Sprint 10. Nenhuma intervenção manual necessária.
