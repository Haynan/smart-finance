# Design system — Finanças do Casal

Estado: **US-05-05 implementada e validada localmente em 16/11/2026**, após US-05-01–04 (`8277fcb`). `pnpm verify` 4214 aprovado e QA final 57826 com 66 combinações de tela/largura e 13 conjuntos financeiros inalterados. Origem: pedido explícito do proprietário durante a Sprint 05 em 10/11/2026. Este contrato complementa o PRD e seus tokens finais em §6. Revisão independente final de toda a sprint ainda pendente neste candidato.

## Direção

**Clareza financeira compartilhada.** Interface clara, sóbria e moderna, com números legíveis, ações previsíveis e densidade adequada à tarefa. O objetivo é consultar, revisar e decidir com segurança. A reformulação deve mudar a hierarquia e a composição das telas, além das cores.

Manter Next.js, React, Tailwind, shadcn/ui `new-york`, primitivas Radix e os componentes financeiros existentes. Sem novo pacote de design, Storybook, serviço, fonte remota, imagem decorativa ou dependência por conveniência. Não copiar marcas ou assets proprietários. As imagens de referência oficiais são somente material de pesquisa ignorado pelo Git, nunca fixtures ou conteúdo do aplicativo.

## Pesquisa e leitura crítica

O principal e o autor de interface consultaram fontes primárias e inspecionaram telas oficiais de Actual no desktop, Monarch em transações mobile e Copilot no mobile. Também compararam as capturas reais da US-05-01 em 1440×900, 360×800 e confirmação mobile. As páginas de referência foram consultadas na sessão atual; datas de demonstração nas imagens não comprovam a versão histórica da interface. A pesquisa não é teste com usuários nem prova de uma preferência universal.

| Fonte primária                                                                                                      | Observação relevante                                                                                | Adaptação e limite no produto                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Actual — Account Register](https://actualbudget.org/docs/tour/accounts/)                                           | Cabeçalho contextual, busca, filtros e registro de transações alinhado                              | Separar toolbar e resultados; dinheiro alinhado e integral. Não copiar sidebar com todos os saldos nem comportamento por hover                              |
| [Monarch — Reviewing Transactions](https://help.monarch.com/hc/en-us/articles/5528707082516-Reviewing-Transactions) | Revisão como tarefa identificável, individual ou por seleção; documentação atualizada em 20/10/2026 | Destacar “A revisar” sem confundir revisão, processamento bancário e pagamento. Não exigir swipe ou gestos exclusivos                                       |
| [Copilot — Transactions Tab](https://help.copilot.money/en/articles/9554412-transactions-tab-overview)              | Busca/filtros e detalhe contextual; documentação de 08/09/2026                                      | Consulta antes da edição, detalhe com ação contextual. Preservar original e histórico exigidos pelo PRD, mesmo quando a referência não os oferece           |
| [Lunch Money — Transaction Actions](https://support.lunchmoney.app/finances/transactions/transaction-actions)       | Ações individuais e em lote, campos protegidos conforme origem                                      | Tornar proteção e escopo explícitos. Rejeitar exclusão irrecuperável e criação de movimentos fictícios para representar transferências                      |
| [Carbon — Data Table](https://www.carbondesignsystem.com/building-blocks/core/components/data-table/guidelines)     | Toolbar, seleção, ações em lote e expansão; atualizado em 30/09/2026                                | Tabela desktop e cards mobile equivalentes; barra de seleção com quantidade e limite da página. Não copiar densidade empresarial extrema nem recursos de IA |
| [Carbon — Forms](https://www.carbondesignsystem.com/building-blocks/core/patterns/forms)                            | Agrupamento por tarefa, rótulos concisos e divulgação de campos pertinentes                         | Formular por grupos claros; conservar campos e abrir o grupo com erro antes de focá-lo. Evitar acordeões dentro das confirmações financeiras                |
| [Carbon — Color](https://www.carbondesignsystem.com/building-blocks/foundations/color/overview)                     | Tokens por função e distinção entre estados; atualizado em 25/09/2026                               | Usar tokens semânticos para texto, superfícies, controles, seleção, foco e mensagens. Não importar uma biblioteca ou temas adicionais                       |
| [shadcn — Field](https://ui.shadcn.com/docs/components/radix/field)                                                 | Composição de rótulo, controle, descrição, erro e orientação responsiva                             | Reutilizar os componentes atuais e alinhar sua semântica/estilo; manter RHF/Zod e erros junto ao campo                                                      |
| [Radix — Dialog](https://www.radix-ui.com/primitives/docs/components/dialog)                                        | Foco, Tab, Escape e retorno ao acionador                                                            | Preservar a primitiva instalada, título legível e ações consistentes, sem modal aninhado                                                                    |

Privacidade, precisão de centavos, estados independentes e confirmação financeira são requisitos próprios do PRD, mesmo que alguma referência de mercado adote outro comportamento. Não importar automações, exclusões, recomendações financeiras, assistentes, gráficos ou recursos pagos das referências.

## Diagnóstico do visual atual

1. A regra global de `section` aplica superfície, borda e 24 px de padding inclusive em subseções. O resultado é uma sucessão de caixas aninhadas, com pouco espaço útil no mobile.
2. Cabeçalho, período, perspectiva e aviso ocupam grande parte da primeira tela de 360 px. Valor, estado e ação aparecem tarde.
3. No detalhe, dados brutos de origem antecedem informações de decisão e o desktop não aproveita a largura para organizar informação e edição.
4. Descrições, metadados técnicos, mensagens e valores têm hierarquia semelhante. Links auxiliares e botões primários disputam atenção.
5. A confirmação repete superfícies internas e textos, exigindo rolagem sem uma distinção visual suficiente entre resumo e memória de cálculo.
6. Formulários de criação abertos entre coleções dificultam a consulta. Recolhê-los exige conservar rascunhos e tornar erros acessíveis.

As capturas verificadas da US-05-03 confirmam o diagnóstico também nos vínculos: confirmações e bases históricas acumulam molduras/padding em vários níveis, estreitando excessivamente o texto de 360 px; a classificação proposta chega depois de muitos metadados. A reformulação precisa remover essas superfícies aninhadas e antecipar valor, finalidade e efeito após confirmar, conservando a memória completa em divulgação progressiva. A prova funcional anterior não representa aceite do visual final.

Esses pontos foram observados no código e nas capturas, não inferidos como opiniões dos integrantes.

O baseline final da US-05-04 foi registrado pelo principal fora da limpeza de coverage, em `%TEMP%/smart-finance-design-baseline`, com dados sintéticos e hashes financeiros inalterados. Na fila de1440×900 nenhum movimento aparece na primeira tela; em 360×800 o conteúdo começa abaixo do cabeçalho de399,125px. A confirmação mobile quebra palavras comuns e estreita bases internas. A jornada nova `tests/e2e/design-system.spec.ts`, executada contra a build otimizada do candidato funcional, confirmou RED por cabeçalho 399,125px acima do teto 240px; as demais asserções só serão consideradas comprovadas quando executadas. O teto deixa espaço útil para a tarefa e preserva os cinco destinos, privacidade e acesso aos controles de contexto. Não é um snapshot de classes nem uma certificação universal de layout.

Implementação dividida sem escritores concorrentes: componentes compartilhados/tokens/shell; coleções e filtros; detalhes/formulários/resumos/acesso/offline. O principal mantém documentos, revisão integrada, banco e QA. Dados, ações financeiras, versões e cálculos não mudam por conveniência visual. Problemas concretos de apresentação, como data ISO sem rótulo de origem na lista de fontes associadas, usam os formatadores existentes.

## Tokens da implementação em revisão

Valores próprios do produto, aplicados em `src/app/globals.css` e sujeitos à conferência integrada no componente real. Os aliases existentes foram mantidos; novos tokens têm consumidores atuais. §6 do PRD acompanha esta direção. A alteração documental não representa aceite antecipado do QA.

| Função            | Valor                                                |
| ----------------- | ---------------------------------------------------- |
| Canvas            | `#F6F7FB`                                            |
| Superfície        | `#FFFFFF`                                            |
| Camada discreta   | `#F1F5F9`                                            |
| Texto principal   | `#132238`                                            |
| Texto secundário  | `#526176`                                            |
| Borda decorativa  | `#DCE3EC`                                            |
| Borda de controle | `#7E8DA2`                                            |
| Primária e foco   | `#1D4ED8`                                            |
| Primária hover    | `#1E40AF`                                            |
| Seleção           | fundo `#EFF6FF`, texto `#1D4ED8`, marcador adicional |
| Sucesso           | texto `#166534`, fundo suave pertinente              |
| Atenção           | texto `#92400E`, fundo suave pertinente              |
| Erro              | texto `#B91C1C`, fundo suave pertinente              |

O principal recalculou contraste por luminância sRGB: texto principal 15,99:1 e secundário 6,31:1 sobre branco; primária 6,70:1 sobre branco e 6,16:1 na seleção. Borda de controle proposta: 3,38:1 sobre branco, 3,15:1 no canvas e 3,08:1 na camada discreta. A proposta inicial `#8593A6` foi rejeitada para controles por ficar abaixo de 3:1 no canvas. Borda decorativa não pode ser o único delimitador de um controle essencial. Isso não constitui certificação formal de acessibilidade.

Fonte local: `system-ui, sans-serif`, com dígitos tabulares nos valores. Sem download de fontes. Corpo 16/24 px; auxiliares e rótulos 14/20 px; título de página 28/36 px no desktop e 24/32 px no mobile; seção 18/26 px com peso 600; valor principal 32/40 px, sem abreviação dos centavos.

Espaçamento: 4, 8, 12, 16, 24, 32, 40 e 48 px. Controles com alvo mínimo de 44×44 px; ação principal mobile com 48 px de altura. Raios: controles 8 px, superfícies 12 px e diálogo 16 px. Sombras discretas somente em sobreposições. Movimento utilitário até 180 ms e respeito a `prefers-reduced-motion`; nenhuma animação decorativa contínua.

## Gramática das telas e componentes

### Shell e navegação

Cabeçalho compacto, título claro, período/perspectiva agrupados e privacidade sempre acessível. Aviso sintético curto e visível. Sidebar clara, seleção suave com marcador e rótulo, sem um grande bloco saturado competindo com a ação financeira. Preservar os destinos e nomes canônicos; alias mobile só com justificativa de clareza, sem mudar o significado de um módulo. Não acrescentar busca global ou funções não implementadas.

### Coleções

Toolbar única com busca, filtros principais e ação contextual. Filtros secundários podem ser recolhidos, com indicação dos ativos e conservação da URL. Tabela no desktop; cards compactos no mobile com descrição/valor no topo, contexto e estados abaixo. Valores completos, alinhados à direita, sem totalizar uma página como se fosse o universo. Estado vazio informa o próximo passo; falha não vira zero.

Seleção mostra quantidade e “somente nesta página”, permite limpar e abre a classificação. Não levar seleção invisível para outra página. Barra fixa, se necessária, reserva espaço e fica acima da navegação mobile; foco e última linha nunca podem ser encobertos.

Metadados preservam palavras e datas inteiras; descrições extensas continuam quebráveis, sem dominar todas as colunas. Texto auxiliar, inclusive `small`, mantém pelo menos 14 px. Histórico de alterações é consulta somente leitura, sem seleção sem ação; mantém filtros, reversões, paginação e retorno ao mesmo contexto. Motivos longos quebram dentro da célula e o instante de auditoria permanece inteiro.

### Detalhe financeiro

Primeiro: descrição, valor BRL completo, data, conta, estados separados e ação principal. Pendências bloqueantes ficam visíveis. Depois: edição e composição, vínculos e pagamentos; origem bruta e histórico podem usar divulgação progressiva. No desktop, composição em colunas quando houver espaço; no mobile, ordem de leitura única e coerente. Histórico e original permanecem disponíveis; não desmontar rascunhos ao recolher grupos.

### Formulários e confirmações

Uma superfície por contexto, grupos por tarefa e campos adicionais conforme a escolha. Rótulos persistentes, ajuda concisa e erro junto ao controle; não substituir rótulo por placeholder. Ações primária, secundária e destrutiva visualmente distintas. Campos e seleção não se perdem em erro, conflito, ocultação ou atualização da versão canônica.

Confirmação com título alinhado à esquerda, resumo das diferenças, valores e responsáveis, memória de cálculo acessível e rodapé interno consistente. Não esconder efeitos financeiros para tornar o diálogo menor. Manter foco inicial no título, Tab/Shift+Tab, Escape, retorno de foco, prevenção de duplo envio e recibo persistente.

### Estados e privacidade

Banco, revisão e pagamento têm rótulos próprios. Revisão confirmada não recebe aparência de pagamento quitado. Sucesso, atenção, erro, ausência e indisponibilidade usam texto além de cor. Valor desconhecido é “Não disponível”, nunca zero. Ocultação cobre listas, detalhe, editor, prévia e histórico e persiste em navegação/recarga; sem revelação por hover.

### Cobertura do sistema

Aplicar os mesmos padrões em home, lançamentos, compromissos, contas/categorias, acerto/pagamentos, importações, conexões, rendas, regras, configurações/histórico, login, onboarding, MFA, loading, erro e offline. Telas futuras ainda não implementadas continuam honestas; não preencher a home com indicadores ou gráficos fictícios. Não alterar contratos, cálculos, versões, regras ou autorizações durante o trabalho visual.

O fallback público `offline-v1.html` também precisa de apresentação coerente, independente de dados privados e recursos remotos. Ao alterar esse artefato, atualizar a versão do cache público do service worker para que uma instalação existente receba o visual novo; manter allowlist restrita a artefatos públicos e todas as provas de logout/offline. Não armazenar CSS/HTML privado nem dados financeiros para conseguir consistência visual.

## Implementação e aceite

### Catálogo e alcance da entrega em validação

| Contexto            | Componentes e consumidores                                                                      | Contrato preservado                                                                                                                         |
| ------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Estrutura           | `AppShell`; `.surface`, `.stack`, `.section-group`, `.page-title`, `.detail-layout`             | Cabeçalho compacto, cinco destinos mobile com nomes canônicos e14px; privacidade e controles de contexto disponíveis                        |
| Coleções            | `DataTable`, sete adapters `*-collection.tsx`, fila de lançamentos e `AuditHistory`             | Tabela/cards equivalentes; seleção controlada elegível da página; paginação contextual opcional; consultas sem seleção fictícia             |
| Consulta e filtros  | `ReviewFilters`, toolbars e disclosures de ações secundárias                                    | Busca/revisão visíveis; filtros GET e URL completos; seleção não atravessa páginas; rascunhos de lote montados                              |
| Dinheiro            | `MoneyValue`, `MoneyField`, `.financial-value`, summaries financeiros existentes                | Centavos strings/bigint; desconhecido distinto de zero; valor longo integral e privacidade sem sinalizar seu comprimento                    |
| Formulários         | Editores RHF existentes, `FormPanel` nos grupos recolhíveis                                     | Uma instância persistente; erro assíncrono revela o contexto; invalid/submit revela antes do foco; não sequestrar foco de outro formulário  |
| Confirmação         | Radix `Dialog`, `FinancialConfirmation`, summaries de classificação/vínculo/mesclagem/pagamento | Efeito primeiro, origem/memória acessíveis; foco no título, X reservado, Tab/Escape/retorno; Cancelar→Confirmar na mesma ordem visual e DOM |
| Detalhe e histórico | Movimento/vínculo/duplicado, compra, pagamento, regra, lote, conexão e evento                   | Valor/estado/ação antes de dados brutos; original, base aprovada e links históricos completos por expansão; datas de consulta em português  |
| Acesso e preparação | Home pública, login, onboarding, segurança/MFA e rendas                                         | Hierarquia e controles comuns, sem alterar autorização, segredos, política de compartilhamento ou dados confirmados                         |
| Estados e PWA       | `CollectionState`, loading/error, `PwaRuntime`, `offline-v1.html`, manifest e service worker    | Vazio/erro/ausência distintos; cache público versionado v2 e allowlist restrita aos mesmos três artefatos públicos                          |

As coleções de contas/categorias, compromissos, acerto/pagamentos, regras, importações, conexões e duplicados usam os adapters locais e o mesmo DataTable. Home apresenta atalhos para tarefas existentes. Conciliação e relatórios ainda futuros continuam identificados como preparação, sem dados ou gráficos fictícios. A frente visual preserva contratos, cálculos e dependências. O gate integrado revelou uma consulta lenta de contraparte da US-05-04; sua correção pontual no helper SQL, com RED/GREEN sobre massa retida e sem mudar as regras financeiras, está registrada separadamente em `VALIDACAO.md`.

### Checklist de aceite

- [x] Pesquisa primária e inspeção visual de referências/candidato atual.
- [x] Direção revisada pelo principal; tokens de contraste ajustados com cálculo próprio.
- [x] Atualizar tokens e §6 do PRD com a direção final implementada.
- [x] Reproduzir desvios por provas adequadas e implementar componentes compartilhados, sem apenas acrescentar overrides globais.
- [x] Aplicar a gramática às telas existentes e registrar o alcance por rota/componente.
- [x] Executar `pnpm verify` sem reduzir cenários, limites ou thresholds.
- [x] Revisar visualmente desktop/mobile, teclado, foco, rascunhos, conflitos, privacidade, estados e ausência de overflow.
- [x] Conferir integridade dos dados durante QA e fechar a US-05-05 antes da PR final.
- [ ] Após implementar e validar o visual, obter revisão independente de subagente somente leitura de todos os itens da Sprint 05, corrigindo achados até `APPROVED`, conforme pedido adicional do proprietário em 10/11/2026.

Verificação principal em Chromium, 360×800 e 1440×900. Sem leitor de tela, certificação formal ou intervenção manual de rotina. Imagens finais usam somente dados sintéticos. Aprovação visual não autoriza GS, dados pessoais, produção, alteração de planos ou contratação.
