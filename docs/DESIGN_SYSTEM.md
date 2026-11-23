# Design system — Finanças do Casal

**Candidato validado e revisão independente APPROVED — 16/11/2026:** `a427f377`, tree `ed870fc9`, sem achados remanescentes. P2 de rascunhos/CAS corrigido com RED/GREEN nos pais reais e Chromium. Gate `36952`: 492 Vitest, 1.431 pgTAP e 51 E2E; QA `24210`: 69 telas/larguras, 13 hashes inalterados e zero gravações/erros JS/rede externa. Auditor conferiu 18 PNGs atuais, além das 32 capturas anteriores do mesmo visual. Integração e CI pós-merge são registrados na PR da Sprint 05, vinculada em `docs/PROGRESSO.md`.

## Direção vigente

**Escolha explícita do proprietário em 16/11/2026: reproduzir o visual escuro do seu `finance-ai`, substituindo o verde por azul.** A interface clara do candidato `ab01046` foi rejeitada, apesar dos gates técnicos anteriores. A sugestão intermediária da Uber foi substituída por essa escolha. Implementação, gate integrado, QA e revisão independente desta versão estão concluídos; acompanhar integração na PR. Nenhuma aprovação estética é inferida dos testes antigos.

Referência visual fixada: [Haynan/finance-ai, commit 890ff3708ac7e57b6eb18b5751c35b48869d3e3c](https://github.com/Haynan/finance-ai/tree/890ff3708ac7e57b6eb18b5751c35b48869d3e3c). O código público foi inspecionado diretamente. O endereço publicado informado pelo repositório não pôde ser confirmado; as medidas abaixo vêm das classes e tokens da referência, não de uma alegação de inspeção de sua aplicação autenticada.

| Fonte primária no commit fixado                                                                                                                                                                                                                   | Decisão aplicada                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| [Layout](https://github.com/Haynan/finance-ai/blob/890ff3708ac7e57b6eb18b5751c35b48869d3e3c/app/layout.tsx) e [globals](https://github.com/Haynan/finance-ai/blob/890ff3708ac7e57b6eb18b5751c35b48869d3e3c/app/globals.css)                       | Tema escuro, Mulish, texto quase branco, fundo quase preto; verde primário passa a azul |
| [Navbar](https://github.com/Haynan/finance-ai/blob/890ff3708ac7e57b6eb18b5751c35b48869d3e3c/app/_components/navbar.tsx)                                                                                                                           | Navegação limpa, links cinza e destino ativo azul, divisórias discretas                 |
| [Transações](https://github.com/Haynan/finance-ai/blob/890ff3708ac7e57b6eb18b5751c35b48869d3e3c/app/transactions/page.tsx)                                                                                                                        | Cabeçalho com título de 24 px e ação alinhada; 24 px até o conteúdo; coleção integrada  |
| [Card](https://github.com/Haynan/finance-ai/blob/890ff3708ac7e57b6eb18b5751c35b48869d3e3c/app/_components/ui/card.tsx)                                                                                                                            | Card transparente, borda fina, raio 8 px e padding 24 px                                |
| [Table](https://github.com/Haynan/finance-ai/blob/890ff3708ac7e57b6eb18b5751c35b48869d3e3c/app/_components/ui/table.tsx)                                                                                                                          | Texto 14 px, cabeçalho 48 px, células 16 px e divisórias horizontais                    |
| [Input](https://github.com/Haynan/finance-ai/blob/890ff3708ac7e57b6eb18b5751c35b48869d3e3c/app/_components/ui/input.tsx) e [Form](https://github.com/Haynan/finance-ai/blob/890ff3708ac7e57b6eb18b5751c35b48869d3e3c/app/_components/ui/form.tsx) | Campos alinhados, labels persistentes, raio 6 px, agrupamento de ajuda/erro             |
| [Dialog](https://github.com/Haynan/finance-ai/blob/890ff3708ac7e57b6eb18b5751c35b48869d3e3c/app/_components/ui/dialog.tsx)                                                                                                                        | Overlay preto 80%, largura até 512 px, padding 24 px, gap 16 px e raio 8 px             |
| [Botão de criação](https://github.com/Haynan/finance-ai/blob/890ff3708ac7e57b6eb18b5751c35b48869d3e3c/app/_components/add-transaction-button.tsx)                                                                                                 | Ação principal arredondada, texto 14 px/700, azul com texto branco                      |

GOV365 orienta **somente a organização** por pedido do proprietário: shell estável e compacto, cabeçalho único, toolbar, painel de conteúdo, rodapé de paginação e grupos de campos. Skill consultada: `C:/Users/haynan.penha/.agents/skills/gov365-design-system/SKILL.md`, referências `montar-tela.md`, `pacote-e-template.md` e `receitas.md`. As exigências de pacote, Vite, tokens e Instrument Sans dessa skill não se aplicam: o proprietário excluiu expressamente visual e fontes. Permanecem Next.js, Tailwind, Radix/shadcn existentes, sem dependência GOV365 ou componentes com animação de dinheiro.

## Pesquisa de interação preservada

A pesquisa primária anterior continua válida para comportamento financeiro e organização; sua direção estética clara foi rejeitada. As escolhas de densidade e composição são decisões deste produto, não uma alegação de padrão universal.

| Fonte examinada na sprint                                                                                                                                                                            | Comportamento mantido e limite                                                     |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| [Actual — registro](https://actualbudget.org/docs/tour/accounts/)                                                                                                                                    | Filtros e dinheiro alinhado; não copiar sidebar com saldos nem revelação por hover |
| [Monarch — revisão](https://help.monarch.com/hc/en-us/articles/5528707082516-Reviewing-Transactions)                                                                                                 | Revisão individual/lote; revisão não significa pagamento                           |
| [Copilot — transações](https://help.copilot.money/en/articles/9554412-transactions-tab-overview)                                                                                                     | Consulta antes da edição; preservar original e auditoria exigidos aqui             |
| [Lunch Money — ações](https://support.lunchmoney.app/finances/transactions/transaction-actions)                                                                                                      | Escopo individual/lote e campos protegidos; sem exclusão irrecuperável             |
| [Carbon — tabelas](https://www.carbondesignsystem.com/building-blocks/core/components/data-table/guidelines) e [formulários](https://www.carbondesignsystem.com/building-blocks/core/patterns/forms) | Toolbar, seleção explícita e grupos; sem densidade extrema, IA ou cards aninhados  |
| [shadcn — Field](https://ui.shadcn.com/docs/components/radix/field) e [Radix — Dialog](https://www.radix-ui.com/primitives/docs/components/dialog)                                                   | Labels/ajuda/erro, foco e Escape; reutilizar dependências instaladas               |

Privacidade, centavos exatos, confirmação financeira e rascunhos persistentes são requisitos do PRD. A aparência desses produtos, a proposta clara e a pesquisa intermediária da Uber não orientam mais o tema: a fonte visual vigente é o `finance-ai` escolhido pelo proprietário.

## Tokens e tipografia

| Papel                   | Valor base                                                                      |
| ----------------------- | ------------------------------------------------------------------------------- |
| Canvas                  | `#0C0A09`                                                                       |
| Superfícies em camadas  | `--surface-1: #121216`, `--surface-2: #18181E`, `--surface-3: #202028`          |
| Superfície de conteúdo  | `--card: transparent` preservado no contrato base; painéis usam `--surface-1`   |
| Sobreposição            | Superfície escura opaca (`#171717`), sem dados legíveis por baixo               |
| Texto principal         | `#F2F2F2`                                                                       |
| Texto secundário        | `#A1A1AA`                                                                       |
| Borda decorativa        | `#27272A`                                                                       |
| Borda de controle       | Contraste próprio de pelo menos 3:1; `#71717A` sobre canvas e superfícies       |
| Primária                | `#2563EB`, texto branco                                                         |
| Links e foco            | `#60A5FA`                                                                       |
| Seleção                 | Azul escuro com texto azul claro e marcador adicional                           |
| Sucesso, atenção e erro | Tokens semânticos próprios e rótulo textual; sem confundir revisão com quitação |

Contrastes calculados pelo principal por luminância sRGB: principal/canvas 17,65:1; secundário/canvas 7,71:1; branco/primária 5,17:1; link/canvas 7,77:1. Combinações efetivas dos estados serão conferidas no navegador. Não constituem certificação formal. A borda decorativa não pode ser a única delimitação de um controle essencial.

Mulish com licença OFL hospedada localmente, sem requisição de fonte em runtime. Corpo 16/24 px, auxiliares e labels no mínimo 14/20 px, h1 24/32 px e peso 700; seções 18/26 px. Valores em BRL, integrais, com dígitos tabulares e até 32 px conforme largura/comprimento. Não abreviar centavos, expor comprimento de valores ocultos ou cortar o valor máximo.

Espaçamento em 4/8/12/16/24/32/40/48 px. Margem de 16 px mobile e 24 px desktop; cards e diálogos com raio 8 px, campos com raio 6 px. Preservar alvo mínimo 44×44 px e ação principal mobile com altura 48 px, mesmo sendo maiores que os controles do laboratório. Sombras apenas em sobreposições; respeitar movimento reduzido.

A referência contém tokens CSS malformados (`--primary-foreground` sem separador e `hsl(transparent)`). Copiar a aparência com tokens válidos. Não portar seu uso de ponto flutuante, reset de formulário, Clerk, Prisma, Stripe, IA, planos, exclusões ou dependências. A grade fixa e o overflow global do laboratório não substituem a responsividade já exigida pelo PRD.

## Gramática aplicada

- `AppShell`: identidade com monograma, navegação com ícones decorativos em todos os nove destinos (sidebar desktop, barra inferior mobile e gaveta "Mais opções") e barra superior em cápsula com seção atual visível inclusive no mobile. Período, perspectiva, privacidade, aviso sintético e rodapé de conta com saída permanecem acessíveis.
- `PageHeader`: um h1, descrição concisa quando necessária e ações contextuais em chips/pílulas interativas. Menus de ações secundárias (`details.disclosure`) operam como gatilhos em pílula com painel suspenso.
- `ContentPanel`: superfície elevada (`--surface-1`) por contexto, header opcional com h2; `flush` integra toolbar em faixa (`--surface-2`), tabela/cards e rodapé de paginação. Em grades de indicadores (`section.summary-grid`), adota composição Bento com cabeçalho compacto e valor financeiro em destaque.
- `DataTable`: desktop com cabeçalho destacado (`--surface-2`), colunas legíveis, dinheiro à direita e metadados inteiros; no mobile (`< 1024 px`), lista de cards elevados (`--surface-2`) com espaçamento próprio e cabeçalho interno limpo. Seleção só quando existe ação, com escopo da página.
- Detalhes: descrição, valor, estado e ação antes de dados brutos. Origem, memória e histórico completos por divulgação progressiva. Duas colunas apenas quando há espaço.
- Formulários: Field/FormPanel existentes, grupos alinhados, ajuda/erro junto ao campo, uma instância persistente do editor. Preservar preenchimento, snapshot CAS e recibo após refresh, falha, conflito e recolhimento.
- Confirmação: Radix existente, resumo e efeito financeiro completos; título focado, Tab/Shift+Tab, Escape, retorno ao acionador, prevenção de envio duplicado e resultado persistente.
- Estados: loading, vazio, falha, desatualizado, negado, sucesso e ausência distintos. Desconhecido não é zero. Estado bancário, revisão e pagamento mantêm rótulos separados.
- Privacidade: listas, detalhes, editores, prévias e histórico respeitam ocultação durante navegação/recarga; sem revelação por hover. Dados privados não entram em cache offline.
- PWA: fallback público escuro coerente, tipografia segura do sistema sem ampliar a allowlist de três artefatos públicos. Cache versionado para entregar a mudança a instalações existentes; fontes/HTML privado/finanças não são adicionados ao cache.

Cobertura: visão geral, lançamentos, duplicados/vínculos, compromissos, contas/categorias, acerto/pagamentos, importações, conexões, rendas, regras, configurações/histórico, login, onboarding, MFA, loading, erro e offline. Home apresenta tarefas existentes. Relatórios/conciliação futuros continuam honestos, sem KPIs, dados ou gráficos fictícios.

## Conteúdo intuitivo e ações por ícones

Preferência explícita do proprietário em 16/11/2026, também registrada na memória pessoal: reduzir a poluição de texto e manter somente o necessário. Ações reconhecíveis usam ícones, nome acessível e indicação de finalidade (title); navegação ambígua e decisões financeiras conservam texto curto quando ele é necessário para compreender a ação. Não transformar a tela em uma lista de instruções técnicas.

Remover cabeçalhos repetidos e avisos de seleção vazia que ocupam espaço. Informações educativas recorrentes ficam em ajuda progressiva; erros, bloqueios, origem necessária, diferenças e efeitos financeiros permanecem no ponto de decisão. Controles de privacidade, criar, filtrar, consultar, voltar, editar e atualizar reutilizam SVGs locais, sem nova biblioteca. Navegação mobile combina ícone e rótulo onde isso ajuda a distinguir destinos. Todos os nomes acessíveis, estados e alvos são preservados.

A PWA deve parecer um aplicativo de smartphone, por pedido adicional explícito do proprietário. Barra inferior com ícones/rótulos claros, toolbar compacta, controles de toque e conteúdo financeiro visível na primeira tela. Viewport cobre a tela com insets seguros; tema e barra de sistema escuros; instalação standalone. Esse acabamento não altera a política de rede/cache: o app não revela finanças sem sessão e conexão verificadas.

Gráficos devem ajudar a compreender despesas, por preferência explícita do proprietário em 16/11/2026, registrada também na memória. Usar unidade, período, categorias e valores claros, tabela equivalente e drill-down; máximo de dois gráficos simultâneos no resumo (UX-04/18). O dashboard financeiro completo está previsto na US-10-04 e depende das bases de fechamento/recorrências que ainda não existem nesta sprint. Esta orientação não transforma os atalhos atuais em métricas fictícias nem antecipa módulos financeiros. Manter o critério pendente até sua implementação e validação reais.

## Execução e aceite

Implementação por três frentes exclusivas: shared/tokens/shell; coleções/filtros; detalhes/formulários/acesso. O principal mantém documentos, revisão integrada, banco e QA. Não mudar dinheiro, autorização, versões, regras ou limites para acomodar o visual. O PRD e este documento são a especificação existente; Brainstorming/Writing Plans não geram nova entrevista nem outro plano sobre a escolha já explícita.

- [x] Inspecionar a referência escolhida, fixar commit e registrar diferenças autorizadas.
- [x] Atualizar direção no PRD e instruções do repositório.
- [x] Aplicar a referência a todos os contextos existentes com RED/GREEN significativo.
- [x] Executar `pnpm verify` completo sem reduzir cenários, limites ou thresholds.
- [x] Inspecionar capturas desktop/mobile com dados sintéticos, estados e valores completos.
- [x] Conferir teclado/foco, recibos/rascunhos, privacidade e hashes financeiros durante QA, incluindo os dois formulários de regra reabertos pela revisão independente.
- [x] Congelar candidato; principal revisar todo o diff contra o PRD.
- [x] Obter revisão independente somente leitura de toda a Sprint 05 até `APPROVED`.

Integração e CI pós-merge: consultar o registro operacional da PR da Sprint 05 em `docs/PROGRESSO.md`; Sprint 06 exige novo pedido.

Os resultados anteriores de `pnpm verify` (4214: 457 Vitest, 1.431 pgTAP, 49 E2E) e QA (57826: 66 telas/larguras) são checkpoints históricos do visual rejeitado. O P2 da revisão independente anterior foi reproduzido, corrigido e revalidado no candidato finance-ai. Gate final `63888`: 486 Vitest, 1.431 pgTAP e 50 E2E; QA `49347`: 69 telas/larguras, 13 hashes inalterados, zero gravações/erros JS/rede externa. Evidências detalhadas e limitações externas permanecem em `docs/VALIDACAO.md`.

Verificação principal em Chromium a 360×800 e 1440×900, com tamanhos pontuais quando houver problema concreto. Sem Narrador/NVDA/leitor de tela, certificação formal, conta pessoal, publicação em produção, mudança de planos ou smoke externo fictício. GS/OAuth externos continuam NOT_RUN enquanto faltarem credenciais/configuração explícitas.
