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

## Sprint 00 — integração

PR #1 integrada por squash em `96f1685a0d9ffb6fe78616e032770438e0407f54`. Head validado `2803eced3a78cba11456b5690b63b8d0553669b4`: runs GitHub Actions `42226456938` (PR) e `42226449670` (push), ambos success. A execução antiga com três browsers foi cancelada; política final somente Chromium.

## Sprint 01 — candidato à revisão independente

História verificada: identidade autorizada → sessão SSR → aceite da política → enrolamento/challenge TOTP → AAL2 → comando autenticado → RPC atômica/RLS/audit → resultado da interface → logout. Implementação local; Google real continua NOT_RUN, conforme dependência PRE-11–13 prevista no PRD.

- US-01-01: migrations incrementais de famílias, perfis, integrantes e allowlist privada. RED pgTAP inicial: tabelas ausentes. GREEN: inicialização repetida, limite de dois, e-mail desconhecido, provedor errado e perfil tentando escolher outra família. Aceite de compartilhamento tem versão e evento; nomes/e-mails são sintéticos.
- US-01-02: SDK Supabase JS 2.119.0/SSR 0.12.7; PKCE, callback com destinos exatos, claims verificados, Proxy para cookies e ações com autorização própria. RED de normalização: `/app/../../auth/callback` era aceito; GREEN com allowlist de três destinos exatos. E2E cobre callback sem PKCE válido, ausência de sessão, JWT forjado rejeitado na API, cadastro externo recusado com 403 pelo hook e Origin estrangeiro recusado no logout. Não confundir isso com login Google externo validado.
- US-01-03: RED de jornada real encontrou Auth ainda com TOTP desabilitado no container e QR SVG terminando em newline rejeitado pelo Next Image. Reinício restrito à stack preservando volumes aplicou config; trimEnd corrigiu QR. GREEN: enrolar/cancelar, código inválido/válido, AAL1 bloqueado, troca em AAL2, remoção explícita do fator antigo, novo login com challenge do substituto e logout. O teste foi corrigido para não depender da ordem dos fatores. Recuperação administrativa documentada; operação sobre conta Google real NOT_RUN.
- US-01-04: matriz pgTAP anônimo/AAL1/A/B/estrangeiro/sem membership/revogado; DML direto negado, FK composta, view invoker, bucket privado e leitura de metadados reais de objetos de teste filtrada por família/AAL2. Inserção de objeto pelo usuário continua negada até a história de anexos. Regressão falha para qualquer tabela pública sem RLS ou sem policy e para view sem invoker.
- US-01-05: RED pgTAP: audit/operation_keys/comando ausentes; RED Vitest: serialização/log de comando ausentes. GREEN: RPC concreta de nome da família, motivo, lock, expectedVersion, SHA-256 do payload, chave escopada por ator/operação/família, retorno idêntico e reversão como novo evento. Dois RPCs HTTP simultâneos com a mesma chave retornam o mesmo resultado; dois payloads distintos com a mesma versão produzem um sucesso e um VERSION_CONFLICT. Payload diferente na mesma chave retorna IDEMPOTENCY_CONFLICT. Audit é append-only e ator estrangeiro viola FK composta. Logs têm apenas evento, sucesso/código estável e correlação; nenhum nome/e-mail/payload/SQL.
- `pnpm verify`: exit 0, ambiente, lint sem avisos da aplicação, formato, tipos, **6 bootstrap, 17 Vitest, 56 pgTAP, 4 E2E Chromium/axe**, build e segurança. Cobertura: 97,95% linhas, 92,30% branches; dinheiro, política pura de acesso e resultado/log com 100% de linhas/branches. Após ajuste dos testes de troca/capturas e normalização de whitespace da saída gerada, E2E de identidade, tipos e lint repetidos com sucesso. `git diff --check` limpo.
- Capturas sem QR/token em test-results: login, configuração de segurança antes do enrolamento e aceite. Inspeção visual concluída; controles com tamanho mínimo e labels. Reflow da segurança em 320/360/390/768/1440, axe durante enrolamento e root aprovados. Dados apenas sintéticos. Warning NO_COLOR/FORCE_COLOR é do runner herdado do terminal, sem erro/aviso de lint ou console da aplicação.
- CT-38/39/50 cobrem as fronteiras existentes. CT-37/44/54 foram exercitados no comando transacional inicial; conciliação/classificação/pagamentos correspondentes continuam pendentes nas sprints próprias. CT-40: 12 bundles cliente sem segredo; auditoria mantém 1 moderada de desenvolvimento já registrada, nenhuma alta/crítica. Offline/PWA e cache financeiro completo permanecem para Sprint 02/11.
- Gate de entrega ainda pendente: parecer **read-only GPT-6 Astra xhigh**, correções se necessárias, CI do novo head e PR/merge. Checkboxes principais da Sprint 01 permanecem abertos até completar esses passos pertinentes.

### Revisão independente e correções

GPT-6 Astra xhigh, somente leitura, retornou **CHANGES_REQUESTED** para `d1589f6`: artefatos sensíveis (P1), cookies Secure, seleção de fator removido e CSP (P2). O candidato permaneceu congelado até o parecer final; nenhuma PR foi aberta.

- RED: prova de falha controlada reteve trace; com trace desligado e snapshot automático reativado por mutação temporária, detectou canário no contexto de erro. GREEN: `test:artifacts` provoca falha esperada com canário sintético visível e verifica logs/arquivos sem canário, JWT ou mídia. Trace/screenshot/video automáticos e snapshot textual de erro desabilitados. CI publica apenas a lista explícita de resumos seguros, sem diretórios brutos de Playwright. A configuração usa a flag reconhecida na versão fixada do Playwright; o teste comportamental protege atualizações.
- RED: teste de cookie PKCE sem política compartilhada; GREEN: SDK real emitindo cookies com Secure em HTTPS e sem Secure no HTTP local, incluindo chunks/remoções. Os três clientes usam a mesma política SameSite=Lax/path=/; browser obtém origin da página, SSR/Proxy do origin configurado.
- RED: confirmar o fator remanescente sem recarregar após remover o selecionado falhou. GREEN: seleção atualizada juntamente com fatores; challenge do substituto passa na mesma página, sem depender de ordenação/relogin.
- RED: teste de header CSP recebeu undefined. GREEN: nonce aleatório por resposta, encaminhado ao Next; todas as páginas HTML dinâmicas. Scripts por nonce/strict-dynamic; unsafe-eval somente dev; style inline necessário aos estilos do SDK/Next, sem liberar scripts inline. Origens Auth/Google explícitas no form-action, Auth no connect-src e data: para QR. Frame-ancestors none e demais headers preservados. Provedor Google real continua NOT_RUN.
- `pnpm verify` integral novamente exit 0: **6 bootstrap, 18 Vitest, 56 pgTAP, prova de privacidade e 5 E2E Chromium/axe**, lint/tipos/formato/build/segurança. Cobertura ampliada para cookies: 98% linhas, 92,53% branches; 100% no helper de cookies.
- Build de produção local iniciada com `pnpm start`, sem deploy; resposta /login 200 com CSP e sem unsafe-eval. **5/5 E2E Chromium aprovados também nessa build**, incluindo enrolamento/troca/challenge TOTP e comando da interface. Servidor dev anterior encerrado após conferir propriedade dos processos; nenhuma outra stack afetada.
- Aguardando novo parecer Astra sobre o candidato corrigido antes da PR.

### Segunda revisão — contexto de assertions

Astra retornou **CHANGES_REQUESTED** para `b42c9e9`: cookies, seleção e CSP resolvidos; permaneceu P1 porque assertions de locator/URL têm caminho próprio de ariaSnapshot, fora da flag de fallback. A prova booleana inicial não cobria esse caminho.

RED: ampliada a prova para boolean, locator e URL contra a build anterior, o verificador detectou segredo retido. GREEN: removida a chave textual do DOM; segredo fica somente em memória, copiado por botão com confirmação acessível. O runner verifica a cópia sem imprimir seu conteúdo. A prova dos três tipos de falha passou sem segredo/JWT/mídia em arquivos e logs; o probe usa canário sintético e QR vazio, não dados de pessoas. A flag de fallback continua como defesa adicional; não é apresentada como proteção de todos os snapshots. CI mantém apenas coverage-summary.json/auth-artifacts-check.json.

Build local refeita e reiniciada. `pnpm test:artifacts` e **5/5 E2E Chromium/axe** aprovados também em produção local com o fluxo de cópia, seguido de typecheck/lint/formato aprovados. Nenhum deploy. Candidato será reapresentado ao Astra antes de qualquer PR.

### Aprovação independente

Terceiro parecer **APPROVED**, GPT-6 Astra xhigh read-only, candidato `b171594174edd5462f8ac0815d689a881b8d4bb6`: quatro achados resolvidos, sem novos bloqueadores conectados. Revisor conferiu diff, resumo dos três probes, restrições de artefatos, árvore limpa e diff-check; não executou testes mutáveis. Alteração seguinte é somente documental para marcar o aceite local. CI remoto do head final e merge ainda em acompanhamento; Google real e produção continuam fora deste aceite.

### Sprint 01 — integração

[PR #2](https://github.com/Haynan/smart-finance/pull/2) integrada por squash em `698ecd1da932135fcb01664b01150ccd9e7d53fc`. Head `e83df9bd4df387c6f4d704e1fbd53bb2ec68ab9d` aprovado nos runs `42235401961` (PR) e `42235370466` (push). Sem comentários/reviews pendentes ou conflitos. Main sincronizada; comparação entre árvore integrada e head testado sem diferenças.

## Sprint 02 — checkpoint de shell e formulários (incompleta)

- US-02-01 RED: navegação principal inexistente. GREEN: sidebar desktop, Configurações no rodapé, cinco itens mobile e Mais em Dialog, breadcrumb, competência MM/aaaa, perspectiva e privacidade. Teste real de teclado/skip link, Escape e retorno de foco, filtros na URL, erro de competência preservando texto e reflow 320/360/390/768/1440. Axe no shell e diálogo, capturas visuais inspecionadas. Preferência escura do SO não altera o tema claro; indicador dev do Next ocultado por encobrir Início no mobile, preservando erros no terminal.
- US-02-02 RED: parsers/campos/diálogo ausentes; stubs de interface permitiram comprovar falta de rótulos/valores/ações sem mascarar isso como erro de importação. GREEN: campos monetários/civis/competência/responsabilidade, resumo conservando centavos, distinção zero/ausência e privacidade sem valor no texto. Entrada numérica de datas recebe separadores; calendário validado em strings, sem converter para UTC.
- Dinheiro: decimal.js converte BRL para string inteira; formatter usa bigint. Mil propriedades de ida/volta com seed 20261106, limite máximo, inválidos e zero aprovados. Domínios de dinheiro e datas com 100% das branches; o limite de entrada está em DECISOES.md.
- Confirmação comum testada com envio único mesmo em clique repetido, pending, erro persistente dentro/fora do diálogo, cancelamento/foco, sucesso e falha inesperada sem expor erro técnico. Uso nas etapas financeiras de onboarding e desfazer ainda pendente.
- RED real de preservação: conflito de versão apagava o nome digitado ao resolver Server Action. RHF + Zod compartilhado entre cliente/servidor corrigiram; campos só habilitam após isReady, e formulário usa POST/prevenção de submit nativo. Versão/chave permanecem as lidas antes da edição, sem aceitar rebase silencioso de RSC. GREEN: nome/motivo preservados e nova tentativa continua em conflito sem sobrescrever a edição concorrente.
- Um verify foi invalidado por sobreposição acidental de dois runners usando a mesma fixture B. Não foi tratado como regressão do MFA. Runners encerraram; repetição isolada comprovou o bug do formulário, e verificação integral posterior em sequência passou.
- `pnpm verify` deste checkpoint: exit 0, **6 bootstrap, 25 Vitest, 56 pgTAP, três probes de privacidade e 7 E2E Chromium**, lint, formato, tipos, build e inspeção de 16 bundles aprovados. Cobertura total: 98,64% linhas, 94,25% branches. A preferência de tema foi verificada depois por teste direcionado adicional aprovado. Mantém 1 moderada de desenvolvimento, nenhuma alta/crítica.
- Limites: Sprint 02 não concluída nem revisada pelo Astra; tabela/estados, onboarding completo, desfazer e PWA ainda pendentes. Não houve nova PR/push. Leitor de tela e zoom nativo 200% não foram atestados por axe/reflow; manter essa distinção no aceite. Google/Pluggy externos e produção seguem NOT_RUN.

### US-02-02 — desfazer com auditoria

RED no navegador: botão de desfazer ausente após salvar. GREEN: o servidor resolve o evento pela correlação, família e ator autenticados; obtém o nome anterior do audit e chama a RPC existente com reverses, versão e chave próprias. Não recebe household/actor como autorização do navegador. O histórico original é preservado, com um novo evento de reversão. Repetição usa a mesma chave; edição posterior retorna conflito sem sobrescrever.

E2E de sucesso comprovou nome anterior restaurado, evento original e uma reversão persistidos. E2E de conflito comprovou edição posterior preservada. `pnpm verify` repetido após essas mudanças: **6 bootstrap, 25 Vitest, 56 pgTAP, três probes e 9 E2E Chromium**, build/lint/tipos/formato/16 bundles aprovados, mesma cobertura e moderada de desenvolvimento. Tabela/estados, onboarding completo e PWA continuam pendentes; o item desfazer do checkpoint anterior foi concluído.

CI pós-merge da Sprint 01 também aprovado: run `42236113296`, head `698ecd1`. Nenhum push da Sprint 02 até este checkpoint.

## US-02-03 — consultas e estados

Base: `2bb097a`; implementação no commit US-02-03 desta entrada. RED: Vitest falhou pela ausência de tabela/estados/query; Chromium falhou pela ausência do histórico. Um segundo RED provou que o shell perdia o nome da seção no detalhe; corrigido no reconhecimento de rotas filhas.

GREEN: TanStack 9.3.1 com tabela semântica e cards mobile equivalentes, seleção explícita de conferência limitada à página, paginação por URL, ordenação estável por instante/UUID e histórico real protegido por JWT/RLS. Retorno do detalhe normaliza o destino e preserva filtros/página. Erro de consulta ou contagem ausente não vira total zero. Estados de carregamento/vazio/falha/ausência/atraso testados; valor desconhecido continua “Não disponível”, sem fabricar zero. Nenhuma ação apaga auditoria.

`pnpm verify`: exit 0, **6 bootstrap, 28 Vitest, 56 pgTAP, três probes de artefatos, 10 E2E Chromium**, lint/formato/tipos/build e inspeção de 19 bundles aprovados. Cobertura: 98,92% linhas, 93,85% branches; dinheiro/datas mantêm 100%. Audit mantém uma moderada de ferramenta já analisada. Após ajustes defensivos de contagem/rotas: typecheck, três Vitest focados e cinco E2E de histórico/shell/formulários passaram. CT-42: axe e viewport 360 px sem overflow; seleção, filtros e detalhe exercitados no browser real. CT-48: esta base não atribui renda nem confirma projeções; a regra financeira completa continua na US-03-03. Onboarding/PWA e aceite final da Sprint 02 ainda pendentes. Nenhuma PR desta sprint aberta neste checkpoint.

## US-02-04 — preparação privada retomável

Base `027c3aa`; commit US-02-04 desta entrada. RED: Vitest sem schema, pgTAP sem tabela/RPC e E2E sem etapa MFA. GREEN: perfil, política, proteção MFA, renda/corte em rascunho, preparação das integrações e opção manual. Persistência pessoal por integrante, RLS/AAL2, aceite explícito exigido no comando, versão/idempotência/audit e centavos textuais na view. Renda e corte não preenchem as entidades financeiras confirmadas. Checklists informam pendências e integração não liberada. Resumo final usa a confirmação comum. E2E recarrega a etapa salva e confere os valores persistidos.

`pnpm db:reset:local` comprovou reconstrução sintética com a nova migração, seguida de geração de tipos. Ajustes finais da mesma migração foram aplicados somente à função/tabela local, sem reset adicional. `pnpm verify` final: exit 0, **6 bootstrap, 29 Vitest, 71 pgTAP, três probes, 11 E2E Chromium**, build/lint/formato/tipos/22 bundles aprovados. Cobertura 99,1% linhas, 94,35% branches; dinheiro/datas 100%. Uma execução anterior detectou dependência do teste de identidade no nome imutável da fixture; agora compara o nome persistido, preservando a prova da saudação após edição do perfil. Google/Pluggy externos e PWA continuam NOT_RUN/pendentes nesta entrada; nenhuma conexão pessoal.

## US-02-05 — PWA e fechamento local da Sprint 02

Base `5eb92a1`; commit US-02-05 desta entrada. RED antes do worker: teste de manifest/cache/offline/logout recebeu 404 no manifest. GREEN: manifest standalone, ícones PNG 192/512 derivados do SVG existente, instruções de instalação; worker sem dependência adicional, lista fechada de três recursos públicos versionados. Nenhum HTML privado, API, RSC, anexo ou token é gravado no Cache Storage. POST não recebe fallback de sucesso. Offline oculta/desabilita a página e preserva campos em memória; navegação retorna apenas HTML genérico. Retorno de BFCache exige reload antes de mostrar o documento. Logout mantém Origin estrito e acrescenta limpeza de storage/cache; o teste injeta resíduos sintéticos e comprova sua remoção.

`pnpm verify` exit 0: **6 bootstrap, 29 Vitest, 71 pgTAP, três probes de artefatos e 12 E2E Chromium**, lint/formato/tipos/build/23 bundles aprovados, 99,1% linhas/94,35% branches, dinheiro/datas 100%. Chromium CDP `Page.getInstallabilityErrors`: lista vazia. Cache inspecionado: apenas `/offline-v1.html` e os dois ícones; retorno após logout sem histórico. Axe e screenshots de preparação em 360/1440 px conferidos; sem corte/overflow, etapa corrente indicada. Formato final repetido após ampliar a prova de POST offline/voltar.

Build `pnpm start` iniciada somente no ambiente local. Migrações finais reconstruídas com `pnpm db:reset:local`, tipos regenerados sem diff, **71 pgTAP + três probes + 12 E2E** repetidos nessa build, todos aprovados. Nenhum deploy. Instalação no sistema operacional e Safari/iOS físicos: NOT_RUN; há instrução compatível, a validação automática cobre Chromium conforme decisão do proprietário.

Verificações automatizadas US-02-01–05 locais aprovadas. A pendência de leitor de tela real (§6.7) foi resolvida pelo relato do proprietário registrado abaixo; aguardando nova revisão independente. Zoom nativo a 200% validado após a revisão. A declaração de DoD integral do candidato inicial era indevida e foi corrigida após revisão. CT-04/54: propriedades/concorrência/RPC, CT-39: identidade/RLS, CT-42: browser/axe/reflow, CT-50: cache/offline/logout. CT-02/48 nesta camada preservam renda ausente/rascunho e não produzem rateio, projeção confirmada ou fechamento fictício; cenários financeiros completos continuam pendentes para US-03-03, como permite §11.1. Nenhuma PR/merge desta sprint antes do parecer independente aprovado.

### Revisão Astra — correções em validação

GPT-6 Astra xhigh read-only retornou **CHANGES_REQUESTED** para `60047af77c34a2432f5664b02d1cb93ad47a449e`: erro em campo desmontado bloqueava avanço no perfil; portal escapava da proteção offline; faltavam zoom/leitor de tela para a DoD. Candidato permaneceu congelado até o parecer final.

RED real: dois testes de componente reproduziram renda/corte inválidos invisíveis após voltar ao perfil; Chromium reproduziu diálogo ainda presente ao desconectar. GREEN: validação encaminha para a etapa do campo inválido sem apagar o valor; contexto de conectividade alcança DialogContent através do portal, desmontando o diálogo enquanto offline e restaurando seu resumo ao reconectar. Dois testes de componente e dois E2E focados passaram, seguidos do verify completo abaixo. Aceites principais reabertos até concluir §6.7; não substituir leitura real por axe/árvore ARIA.

Zoom **nativo** ajustado em chrome://settings/appearance num perfil Chromium isolado, sem emulação de escala CSS. Antes: 1427×788 CSS px, DPR 1,25; 200%: 713×394 CSS px, DPR 2,5. Encontrou menu Mais de 425,6 px com y=-15,8 (corte real). RED automatizado na mesma área CSS recebeu y=-16. GREEN no DialogContent compartilhado: altura limitada ao viewport e overflow-y auto; menu passou a y=16, altura=362, fim=378 dentro de 394. Tab até Sair colocou o botão inteiro entre y=329,2 e 377,2; Escape retorna ao gatilho. Cards, validação de renda/corte após revisar perfil e resumo financeiro exercitados nesse zoom, sem overflow horizontal. Resumo: y=74,6/altura=244,8. Capturas nativas via CDP fromSurface=false conferidas (`test-results/sprint02-zoom200-*-fixed.png`); captura padrão do Playwright recortava o viewport com esse zoom e foi substituída. O controlador Sky não recuperou a janela (owner Chrome), então o ajuste foi feito nos controles reais do Chrome, sem alterar o navegador pessoal.

`pnpm verify` final após as três correções: exit 0, **6 bootstrap, 31 Vitest, 71 pgTAP, três probes e 12 E2E Chromium**, lint/formato/tipos/build/23 bundles aprovados. Cobertura permanece 99,1% linhas/94,35% branches e dinheiro/datas 100%; uma moderada de ferramenta já registrada. Build de produção local reiniciada com esse código e sessão sintética visível preparada. Zoom do perfil de teste restaurado a 100% após a prova.

**Pendência de acessibilidade resolvida em 06/11/2026:** após o handoff da sessão sintética do candidato `cf815634a0d016c33f1305713e44e766946eb366`, o proprietário informou: “Testei com o Narrador e não encontrei problemas de leitura ou foco.” Evidência declarada pelo proprietário, sem alegar captura automática de áudio nem versão do Narrador (não informada). O relato atende à verificação solicitada dos fluxos críticos; nenhum problema adicional reportado. Autorizou retomar Astra, PR e acompanhamento do CI até merge. Checkboxes da Sprint 02 fechados com essa evidência e as verificações anteriores; integração ainda depende do parecer Astra aprovado e CI do head final.

Orientação incorporada ao AGENTS/PRD/OPERACAO: nas próximas histórias, o Codex executa QA local com Computador e ferramentas de acessibilidade; somente dependências reais de acesso/chaves/configuração externa justificam intervenção do proprietário. Isso preserva os requisitos de acessibilidade e o registro honesto dos resultados. Mudança atual apenas documental; não há alteração de runtime após `cf81563`.

### Aprovação independente da Sprint 02

GPT-6 Astra xhigh read-only retornou **APPROVED** para `ea4012e88192fb053d09f7bfec29c0ca08d1b78c`. Os três achados anteriores foram resolvidos; revisão conferiu código/testes conectados, evidência de zoom e relato do proprietário com Narrador, sem novos achados acionáveis. Árvore limpa e diff-check aprovados. Não executou testes nem alterou arquivos/banco. Gate de PR/CI liberado; Sprint 03 somente após CI aprovado e integração. O registro deste parecer altera somente documentação, preservando o runtime aprovado. Google/Pluggy externos e produção continuam fora do aceite; CT-02/48 completos seguem nas histórias financeiras previstas.

### Integração da Sprint 02

[PR #3](https://github.com/Haynan/smart-finance/pull/3), head `339d1de3a6d0d0956b31d52cc3a6de9979d6a6e6`: [CI da PR](https://github.com/Haynan/smart-finance/actions/runs/42254360307) e [CI do push](https://github.com/Haynan/smart-finance/actions/runs/42254326198) concluídos **SUCCESS**. Logs da PR confirmaram 71 pgTAP, três probes de privacidade, 12 E2E Chromium e inspeção dos 23 bundles. PR CLEAN/MERGEABLE, sem comentários/reviews/requisições pendentes; merge squash com expected_head_sha conferido.

Merge `34f31e09f640052d61ba7d7fae016c9d6394b7c4`, PR encerrada como merged. Main local sincronizada por fast-forward; `git diff --exit-code 339d1de HEAD --` retornou zero (árvore idêntica ao candidato testado). [CI pós-merge](https://github.com/Haynan/smart-finance/actions/runs/42255241983), head `34f31e0`, também **SUCCESS**. Nenhum deploy ou dado pessoal. Sprint 03 liberada; este registro não conclui suas histórias nem os CTs financeiros posteriores.

## US-03-01 — núcleo matemático e calendário ancorado

Base `3ad2ebb`; commit US-03-01 desta entrada. RED: sete testes falharam por módulos ausentes e por um bug reproduzido no parser existente — com Decimal.precision=2, `1.234,56` virava `120000` centavos. GREEN: clone privado com precisão 40 e parser comum para BRL/decimal externo, validação de DTO string/overflow, soma BRL sem misturar moedas/ausências, parcelas com resíduo final, rateio cumulativo e reversão do snapshot original. Calendário ancorado com date-fns/tz, ano bissexto, mudança de ano, seis parcelas finitas, timezone do host e normalização de origem com semântica explícita.

`pnpm exec vitest run tests/unit/financial-core.test.ts tests/unit/calendar.test.ts tests/unit/financial-fields.test.ts` aprovou as primeiras nove provas; suíte ampliada depois com independência de timezone e overflow de calendário. Propriedades determinísticas com seed 20261106 e 1.000 casos por propriedade conservam totais, confirmam maior resto/desempate, parcelas não decrescentes com diferença máxima de um centavo, reversão exata e rateio final independente do fracionamento do pagamento. CT-04/05/06/07/49/53 atendidos na camada de domínio. Importação OFX real e gravações/snapshots financeiros permanecem nas histórias próprias; a prova de date-only compacto não declara um importador OFX entregue.

`pnpm verify` integral exit 0: **6 bootstrap, 39 Vitest (18 arquivos), 71 pgTAP, três probes de artefatos e 12 E2E Chromium/axe**, lint/formato/tipos/build/23 bundles aprovados. Cobertura global **99,35% linhas / 95,7% branches**; módulos críticos dinheiro/datas **100%**. Apenas a moderada de ferramenta já registrada no audit. Servidor local mudou da build anterior para dev com o código atual antes dos E2E; sessão sintética de handoff encerrada antes dos runners. Sem nova UI/migração nesta história; regressão cobre os formulários existentes que reutilizam o parser. Próxima implementação US-03-02; gate Astra/PR somente ao finalizar toda a Sprint 03.

## US-03-02 — validação automática e revisão do escopo de QA

Branch local `codex/sprint-03-nucleo-financeiro`, após `2092773`; alterações desta história ainda sem commit/PR. REDs observados: módulo/tabela/fluxo ausentes, histórico de renda inexistente, recarga após conflito inexistente, DTO de pesos inválido lançando BigInt, renda bruta acessível pelo REST e histórico financeiro legível com aceite vencido. GREEN: editor por mês/membro, confirmação e motivo, histórico antes/depois com MoneyValue, pesos 70/30, projeção identificada, um zero válido, dois zeros/ausência bloqueados e snapshot fechado preservado. Recarga explícita conserva campos e permite confirmar sobre versão atual após nova prévia; duplicatas concorrentes com mesma chave retornam o mesmo resultado e um evento.

A migração 004 foi reconstruída na stack local sintética após isolar income_periods no schema private e regenerar tipos. `pnpm verify` final **exit 0**: 6 bootstrap, **46 Vitest/19 arquivos, 102 pgTAP/6 arquivos, três probes de artefatos e 14 E2E Chromium**, lint/formato/tipos/build/25 bundles aprovados. Cobertura **99,48% linhas / 96,33% branches**, dinheiro/datas **100%**. Audit mantém somente a moderada dev-only anteriormente documentada. Teste de calendário com 1.000 gerações ganhou timeout específico de 15 s após exceder 5 s sob instrumentação/concorrência; nenhuma propriedade/quantidade foi removida. A asserção de título agora precede axe para aguardar a conclusão da navegação Next; não há exclusão da regra. E2E de renda verifica projeção, ocultação, histórico, ausência de overflow em 360 px e axe sem violações.

Registro histórico das tentativas de QA, superado pela decisão de escopo abaixo: dev encerrado; `pnpm start` local, sessão 80823. Computador iniciou Narrador e mostrou o aviso de novidades, encerrado por clique observado; isso **não prova leitura do produto**. Chrome for Testing recusado pelo helper após nova seleção/retry com `window id ... no longer belongs to Chrome; current owner is Chrome`. Tentativa alternativa com Brave instalado e perfil temporário isolado foi encerrada pelo próprio Computador: não conseguiu determinar a URL com confiança suficiente para aplicar a política. Nenhuma interação posterior de UI naquela rodada; completion_summary enviado. **Zoom nativo/Narrador do editor de renda: NOT_RUN**, sem substituir por ARIA nem atribuir ao relato anterior do proprietário sobre a Sprint 02.

Tentativa posterior: acessibilidade forçada do Brave não resolveu o controle nativo. O perfil temporário foi encerrado e a fixture AAL2 foi aberta em aba conectada por entrada HTTP de uso único em loopback, sem rota de login de teste no produto nem credenciais em URL/log. A aba exibiu 7.000/3.000 e 70/30, com foco inicial por Tab. O controle nativo permaneceu indisponível; isso não comprova leitura real. CT-01/02/03/08/48 cobrem nesta história a base TS/SQL e proteção do marcador; snapshots reais de parcelas e fechamento completo continuam pendentes nas histórias próprias.

**Decisão posterior do proprietário em 06/11/2026:** “Desative o narrador e não use mais. Não precisamos dessa função nesse sistema, lembre que esse é um aplicativo de uso pessoal, não precisamos de toda essa robustez”. PRD §6.7/CT-42/US-11-04, AGENTS e operação atualizados: não iniciar nem usar leitores de tela; usabilidade básica em Chromium, teclado/foco e mobile, sem certificação formal nem zoom nativo obrigatório por história. Preservados TDD, exatidão financeira, segurança/privacidade e revisão Astra por sprint. Assim, a US-03-02 foi concluída pelas evidências de verify já registradas e pelo contrato revisado; nenhum teste de leitor de tela foi convertido em aprovação. Próxima história US-03-03.

O pedido de encerrar o Narrador no Windows foi tentado: Stop-Process retornou acesso negado e o Computador informou integridade superior à do helper. Não foi possível confirmar seu encerramento automático; orientado o atalho manual Windows+Ctrl+Enter. Não haverá nova inicialização, uso ou tentativa de teste com o leitor sem pedido explícito. Essa limitação operacional não é gate de desenvolvimento do aplicativo.

## US-03-03 — componentes, snapshot e compra mista

Base `62162cc`, branch local codex/sprint-03-nucleo-financeiro; commit desta entrada. REDs observados: módulo de responsabilidade e quatro tabelas/RPC inexistentes; rateio SQL no limite bigint com overflow após arredondamento da divisão; snapshot líquido alterável sem corresponder aos shares; rota sem Nova compra; DTO aprovado aceitando base de renda indisponível; filtro de perspectiva perdido ao confirmar; foco inicial da prévia no botão Cancelar fora do viewport. Cada causa foi corrigida na regra/componente compartilhado e validada novamente.

GREEN: seis modos, componentes mistos e conservação exata; 800 por renda 7.000/3.000 resulta em 560/240. Compra com 600 proporcionais e 200 pessoais de B resulta em 420/380. CT-47 na camada atual: base 1.000 + encargo 100 de A - desconto 200 de B resulta em líquido 900, shares 600/300, e rateio parcial cumulativo fecha com esse líquido. Customizações não aceitam diferença de um centavo. Snapshot registra pesos, política, membros, renda/versões/origem quando aplicável; nova renda não reescreve obrigações existentes. Renda ausente bloqueia só o proporcional; um zero é válido; projeção é identificada. Pagamentos persistidos/adiantamentos e os respectivos E2E continuam na US-03-05, conforme §11.1; parcelamentos/recorrências permanecem nas histórias próprias.

Migração 005 aplicada primeiro na stack local e reconstruída depois com `pnpm db:reset:local`; tipos regenerados. 54 provas novas pgTAP cobrem modos, DTO textual, FKs de compromisso/integrante estrangeiros, RLS/AAL1/aceite/anon, idempotência, snapshot/versão, mês fechado e constraints adiadas. E2E comprova compra mista do editor ao registro e histórico, paridade TS/SQL do snapshot, filtros, ocultação de valores, zero overflow/axe em 360 px, customizações, requisições concorrentes com um evento e conflito de renda preservando texto/motivo. Verificação de erro JS na jornada retorna lista vazia.

`pnpm verify` final **exit 0**: **6 bootstrap, 57 Vitest/21 arquivos, 156 pgTAP/7 arquivos, três probes de artefatos e 17 E2E Chromium**, lint/formato/tipos/build/27 bundles aprovados. Cobertura global **99,61% linhas / 96,74% branches**, módulos críticos dinheiro/datas **100%**. Audit mantém a moderada dev-only já registrada, sem alta/crítica. A repetição do verify após a última aprovação foi necessária pela correção no FinancialConfirmation compartilhado com renda/onboarding.

Conferência visual em build local otimizada, somente fixture sintética: editor em 1440×900 e prévia em 360×800 legíveis; rolagem vertical da prévia alcança Confirmar/Cancelar sem overflow horizontal. Capturas temporárias em test-results/purchase-desktop-viewport.png, purchase-mobile-preview.png e purchase-mobile-footer.png, não versionadas. Essa inspeção encontrou Cancelar com foco abaixo do viewport (top 992 em altura 800); correção comprovada primeiro por RED unitário e depois por E2E mobile exigindo título focado e dentro do viewport. Prévia visual foi cancelada sem gravação; navegador de QA, MFA da fixture e servidor próprio encerrados antes dos runners finais. Nenhum leitor de tela foi usado.

US-03-03 concluída; próxima US-03-04. Sprint 03 ainda exige US-03-04/05 e gate Astra read-only xhigh antes de PR/CI/merge. Nenhum push, PR, deploy ou acesso bancário pessoal nesta história.

## US-03-04 — cadastros e movimentos manuais (parcial)

Contas BANK/CASH/CREDIT_CARD, categorias arquiváveis e relato de movimento manual conectados ao banco/UI/histórico. Titular, pagador e responsável operacional permanecem separados; responsabilidade financeira vem da compra aprovada. Vínculo parcial não duplica consumo, não muda shares e não confirma pagamento. A confirmação manual em espécie continua pendente para integração com a US-03-05; checkbox principal da US-03-04 permanece aberto.

RED observado: módulo manual-entry ausente e tabelas/RPC ausentes; posteriormente manual-fields ausente e formulário Nova conta manual ausente no Chromium. Novo filtro de histórico retornava vazio para account.create; teste tornou esse comportamento explícito antes da alteração. Falha de rede nos cadastros produzia rejeição não tratada e nenhuma mensagem; RED nos dois formulários, seguido de tratamento que preserva campos/chave e libera tentativa segura. Corrigido também seletor ambíguo de título no próprio teste E2E, sem alterar o requisito de foco.

GREEN: quatro casos de domínio para CT-45, papéis, categoria arquivada, direções/tipos e valores/datas; parser do formulário e dois casos de falha de rede. **52 pgTAP novos** cobrem criação dos três tipos, titular estrangeiro, saldo ausente, idempotência, categoria arquivada/reativada e versão, vínculo sem outra despesa, pendência sem confirmação fictícia, DTO textual, erro de um centavo, tipo econômico, fechamento, AAL1, aceite vencido e RLS entre famílias. Migração 006 reconstruída por `pnpm db:reset:local`, somente na stack sintética smart-finance; tipos regenerados por `pnpm db:types`.

Dois E2E novos: criação real de conta/categoria, conjunta sem pagador, prévia/cancelar/foco mobile, persistência e histórico da categoria arquivada; vínculo parcial com compra existente, arquivamento entre prévia/confirmação recusado no servidor com campos preservados, retry concorrente com um evento, auditoria financeira e ausência de erro JavaScript. Não foram adicionados pagamentos, contribuições ou quitação temporária para contornar a dependência da US-03-05.

`pnpm verify` **exit 0**: **6 bootstrap, 65 Vitest/24 arquivos, 208 pgTAP/8 arquivos, três probes de artefatos e 19 E2E Chromium**, lint/formato/tipos/build/29 bundles aprovados. Cobertura global **99,65% linhas / 97,27% branches**; dinheiro/datas **100%**. Auditoria de dependências mantém uma moderada dev-only, nenhuma alta/crítica. Node do projeto confirmado **24.22.2**.

Conferência visual no build otimizado: contas/editor desktop 1440×900 e prévia mobile 360×800 legíveis, sem overflow horizontal (largura do documento 360); título inicialmente focado em top 41, sem erros JavaScript. Prévia cancelada sem gravação. Capturas sintéticas temporárias em test-results/manual-catalog-desktop.png, manual-editor-desktop.png e manual-preview-mobile.png, ignoradas no Git. Navegador, MFA da fixture e servidor próprios encerrados após a inspeção. Nenhum leitor de tela usado.

Próximo passo: US-03-05 e confirmação em espécie para concluir também a US-03-04; depois congelar Sprint 03 e aguardar Astra read-only xhigh antes de PR/CI/merge. Sem intervenção manual necessária para este próximo passo. Pluggy/Google externos e produção continuam NOT_RUN.

## Regressão US-02-01 — preferência de ocultação

Durante o verify da US-03-05, o E2E de renda detectou document-title ausente na análise axe, apesar de o título estar presente na asserção imediatamente anterior. Inspeção identificou a navegação RSC disparada por ocultar valores, uma preferência local de apresentação. Novo RED determinístico no fluxo de navegação capturou uma requisição de servidor para ocultar=1, quando a preferência deve mudar sem buscar outra página.

Corrigido no AppShell compartilhado: apenas ocultar usa a API History nativa integrada ao useSearchParams; período/perspectiva continuam com navegação de servidor. Referência lida: guia embarcado Next 16.4.5, seção Native History API de linking-and-navigating. Nenhuma supressão de regra axe, retry automático ou sleep acrescentado. Dois fluxos afetados repetidos duas vezes: **4 E2E Chromium aprovados**, incluindo ausência de navegação RSC na ocultação, URL preservada, título/axe, teclado e mobile. Nenhum leitor de tela iniciado.

## US-03-05 — núcleo matemático de contribuição (parcial)

RED: oito casos de domínio encontraram módulo contributions ausente; teste de paridade real encontrou private.funded_responsibility ausente. Depois, o caso de saldo bilateral agregado acima de bigint encontrou a assinatura SQL inadequada; corrigida para numeric inteiro no agregado, preservando bigint nas parcelas individuais. Entrada fracionária no saldo é rejeitada. Migração 007 reconstruída com `pnpm db:reset:local`, somente na stack sintética; tipos públicos regenerados, sem mudança de contrato público nesta camada.

GREEN: E01 produz **43000/-43000 centavos** e reembolso na direção correta; E06 exclui recebimento/aquisição financiada e calcula **36000/-36000** na devolução. Pagamentos parciais distribuem o líquido aprovado, preservando desconto/encargo; soma zero, reversão do snapshot e limites de responsabilidade são exercitados com seed **20261106**. Reversão intermediária pode deixar a contribuição financiada assimétrica; novo rateio conserva os snapshots ativos e fica limitado ao saldo individual, fechando exatamente na quitação. São testes da matemática, ainda sem afirmar execução do fluxo persistido de E01/E06 ou de estado confirmado/provisório.

**37 pgTAP novos** validam o cálculo SQL, origens elegíveis, reembolso, rejeições e privilégios das funções privadas. Integração executa as mesmas **1.000 entradas** no TypeScript e no PostgreSQL real por comando local somente de leitura; compara responsabilidade, crédito e valor elegível como strings de centavos. Sem mock financeiro, ORM, endpoint de cálculo público ou dependência nova.

Após o ajuste de ocultação registrado acima, `pnpm verify` final **exit 0**: **6 bootstrap, 74 Vitest/26 arquivos, 245 pgTAP/9 arquivos, três probes de artefatos e 19 E2E Chromium**, lint/formato/tipos/build/29 bundles aprovados. Cobertura global **99,68% linhas / 97,65% branches**; dinheiro/datas **100%**. Uma moderada dev-only conhecida, nenhuma alta/crítica. Bootstrap/formato das instruções também conferidos após atualizar o limite do objetivo para a Sprint 03.

US-03-05 e US-03-04 permanecem abertas. Próximo incremento: persistência de pagamentos/contribuições/alocações/postings, comandos atômicos com origem única, versão/idempotência/RLS, estados confirmado/provisório, saldo inicial explícito, reversão e confirmação em espécie. Esses itens não foram convertidos em aprovação por testes puros. Sem dependência manual para continuar. Revisão Astra/PR/CI/merge aguardam conclusão integral da Sprint 03; encerrar o objetivo depois dessa integração, sem iniciar a Sprint 04. Google/Pluggy externos e produção continuam NOT_RUN.

## US-03-05 — serviço de pagamentos persistidos (parcial)

RED observado para as quatro tabelas e RPCs ausentes; posteriormente reverse_payment ausente após os primeiros 34 checks reais aprovados. O contrato comum também descartava ALLOCATION_EXCEEDS_BALANCE; teste RED antes de aceitar esse código estável. Nova regressão construiu o grafo completo com integrantes invertidos, que era aceito; constraint corrigida para exigir a mesma ordem do snapshot aprovado. A prova usa constraints diferidas durante a montagem para testar o grafo inteiro.

Migração 008: pagamentos versionados, contribuições/alocações/postings imutáveis, origem única e reversão por inverso do snapshot. RPCs preview_payment, record_payment e reverse_payment derivam ator/família e exigem AAL2/aceite vigente; lock, versão, motivo e chave idempotente. E01 completo até os quatro pagamentos persiste **43000/-43000**; reverter supermercado retira somente **30000/-30000**, deixando 13000; reaplicar restaura 43000 pela mesma origem e nova geração. Quitação/reversão não criam consumo nem apagam o movimento confirmado. A transferência bilateral para zerar E01 ainda pertence ao próximo incremento do motor.

**74 pgTAP novos (64 + 10)**: preview adulterado e um centavo sem contribuição recusados, DTO textual, replay/conflito, provisório BANK em coluna separada sem postings confirmados, confirmação manual CASH, RLS entre famílias/AAL1/aceite vencido/anônimo, rollback de grafo incompleto, snapshots imutáveis, fechamento e ordem dos integrantes. Dez pagamentos de um centavo, cinco reversões intermediárias e novas parcelas recompõem os shares; contribuição simultânea de A/B encerra em saldo interno zero. Testes comparam o efeito de suas próprias operações ao saldo inicial da execução, funcionando também com fixtures já existentes, sem reset entre cenários.

E2E de API usa **duas sessões reais e independentes A/B**, com MFA sintético preparado/limpo sem imprimir tokens/segredos: movimentos distintos para o mesmo saldo geram uma confirmação e ALLOCATION_EXCEEDS_BALANCE; mesma origem gera uma confirmação e VERSION_CONFLICT. Replay repete o resultado, há um pagamento por origem e dois postings de soma zero; o outro integrante pode reverter preservando o caixa. Fixture A adicionada ao helper existente, mantendo B como padrão.

A regressão completa capturou duas instâncias de data-testid no teste de ocultação durante a navegação; inspeções isoladas posteriores mostraram uma instância visível. Seletor passou a usar o heading visível, exigir contagem um e conferir ocultação também após sair e voltar da página. Duas execuções focadas e a regressão final aprovadas. O guia embarcado Next sobre preservação de UI orienta seletores conscientes da visibilidade; múltiplas instâncias visíveis continuam falhando. Diagnóstico temporário removido, sem sleep/retry automático nem alteração de cache ou de leitor de tela.

Migração inteira reconstruída por `pnpm db:reset:local` na stack sintética e tipos regenerados. `pnpm verify` final **exit 0**: **6 bootstrap, 75 Vitest/26 arquivos, 319 pgTAP/11 arquivos, três probes de artefatos e 20 E2E Chromium**, lint/formato/tipos/build/29 bundles aprovados. Cobertura global **99,68% linhas / 97,65% branches**; dinheiro/datas **100%**. Uma moderada dev-only conhecida, nenhuma alta/crítica.

US-03-04/05 ainda abertas: faltam os formulários/Server Actions, leitura/histórico na interface e saldo inicial/acerto bilateral explícitos. Nenhuma PR/push/deploy; não houve nova inspeção visual de funcionalidade de pagamento, pois a interface ainda não foi implementada. Próximo passo continua US-03-05, sem dependência manual. Concluir e revisar a Sprint 03 antes da PR/CI/merge e encerrar o objetivo nesse ponto.

## US-03-04/05 — interface de pagamentos e reversão

RED observado: quatro testes sem schema/campos de pagamento, formulário ausente no Chromium e filtro payment.record ignorado. GREEN conecta o movimento ao editor de contribuições explícitas, prévia calculada no servidor, confirmação em espécie ou relato bancário provisório, detalhe, painel acumulado e histórico financeiro. Nova regressão detectou a página perdida no retorno do detalhe; a URL agora conserva página e filtros globais.

Dois E2E de interface exercitam diferença de um centavo, revisão/cancelamento com campos e foco preservados, confirmação, privacidade, reversão que conserva POSTED e restitui exatamente o saldo anterior, banco provisório sem mudar o confirmado e leitura no painel/histórico. O terceiro E2E de pagamentos continua provando concorrência real A/B. Não se usa o status de caixa como substituto de contribuição nem a renda atual para recalcular o snapshot histórico.

`pnpm verify` **exit 0** em 09/11/2026: **6 bootstrap, 80 Vitest/27 arquivos, 319 pgTAP/11 arquivos, três probes e 22 E2E Chromium**, lint/formato/tipos/build e inspeção de **31 bundles** aprovados. Cobertura global **99,71% linhas / 97,77% branches**; dinheiro/datas **100%**. Uma moderada dev-only conhecida, nenhuma alta/crítica.

Após esse verify, novo RED mostrou safeParse lançando BigInt para total esperado inválido. O refinamento agora valida a string antes do cálculo; **80 Vitest** e cobertura passaram novamente (97,78% branches globais, dinheiro/datas 100%). A conferência visual encontrou texto do título sob o botão fechar no mobile: teste de interseção dos retângulos de texto/controle falhou antes da correção mínima no DialogTitle compartilhado. **10 E2E afetados** (pagamento, navegação/confirmação e compras), lint focado, formato e novo build passaram depois das correções.

QA do build em **1440×900 e 360×800**, sem leitor de tela: abertura por Tab/Enter, foco no título em top 41, texto sem sobreposição com fechar, rolagem do diálogo até Confirmar/Cancelar, largura do documento/conteúdo sem overflow e nenhum erro JavaScript. Prévia cancelada sem gravar; campos e versão preservados. Capturas sintéticas ignoradas em test-results/payment-preview-desktop.png, payment-preview-mobile.png e payment-preview-mobile-footer.png. Servidor, navegador e MFA próprios encerrados/limpos.

**US-03-04 concluída:** confirmação em espécie integrada ao motor da US-03-05, sem repetir consumo. **US-03-05 continua parcial:** falta saldo inicial bilateral explícito com aceite e validação final. CT-09 tem E01 persistido=430 e reembolso matemático; reembolso conciliado com duas pontas bancárias depende da Sprint 10. CT-27/32 completos dependem dos módulos de cartão/empréstimo; contratos matemáticos desta camada já estão comprovados, conforme §11.1. Nenhuma PR/push/produção ou conta pessoal; nenhuma dependência manual para continuar.

## US-03-05 — saldo inicial bilateral e validação local final

RED: módulo opening ausente em dois testes; tabela/comandos ausentes no pgTAP; tela sem estado de saldo inicial; histórico descartando opening.propose/accept/reverse. GREEN: migração 009 reconstruída por `pnpm db:reset:local`, somente na stack sintética, e tipos públicos regenerados. Proposta explícita, outro integrante aceita, zero exige acordo próprio, origens do ledger são exclusivas, cancelamento/reversão preservam snapshots e histórico.

**49 pgTAP novos** comprovam validação textual/data/centavo, zero bilateral, autorização/AAL2/RLS, uma proposta ativa, versão/idempotência, competência fechada, par de postings e inversos, ausência de renda/consumo/caixa novo e recusa de adulteração mesmo quando a soma é zero. As novas origens não abrem caminho para posting sem origem. Os 319 checks anteriores continuam passando.

Dois E2E novos com **sessões reais A/B**: propostas concorrentes produzem um acordo e um conflito; proponente não aceita por ambos; aceite e reversão repetidos não duplicam eventos; interface mostra proposta sem efeito confirmado, aceite do outro ator, crédito exato, privacidade e reversão com saldo anterior restaurado. A consulta do integrante no teste foi corrigida para o user_id da fixture A, e a asserção passou a exigir o texto exato do crédito confirmado, incluindo o sinal. Isso elimina uma falsa aprovação por substring do valor negativo.

Conferência visual encontrou descrição sobre o botão fechar e texto de botão longo cortado. Dois asserts geométricos falharam antes da correção; o cabeçalho agora reserva espaço para fechar e o Button padrão quebra linhas com altura automática. Verificação de mutação: inverter a condição de soma zero fez os **três testes de opening falharem**; fonte restaurada em finally e hash idêntico confirmado. Nenhuma mutação ficou no candidato.

`pnpm verify` final **exit 0** em 09/11/2026, após as correções: **6 bootstrap, 84 Vitest/28 arquivos, 368 pgTAP/12 arquivos, três probes de artefatos e 24 E2E Chromium**, lint/formato/tipos/build/32 bundles aprovados. Cobertura global **99,73% linhas / 97,82% branches**; dinheiro/datas **100%**. Uma moderada dev-only conhecida, nenhuma alta/crítica. Node do projeto 24.22.2; Pluggy mock. Main remota ainda em 34f31e0 na conferência antes do gate.

QA final no build otimizado: **1440×900 e 360×800**, Tab/Enter, cancelamento com campos preservados, foco no título em top 130,64, descrição sem interseção com fechar, botão longo inteiro com altura 72,375 e largura do documento 360. Aceite real A/B adicionou 43000 ao crédito de A uma vez, reversão restaurou o saldo anterior; zero erros JavaScript. Capturas sintéticas em test-results/opening-preview-desktop.png, opening-preview-mobile.png, opening-confirmed-desktop.png e opening-confirmed-mobile.png, ignoradas no Git. Servidor/navegador próprios encerrados, MFA sintético limpo. Nenhum leitor de tela usado.

| Cenário da US-03-05 | Evidência desta fundação                                                                                       | Jornada integral posterior                                      |
| ------------------- | -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| CT-09 / E01         | Quatro pagamentos persistidos geram 430; cálculo de reembolso zera sem consumo/renda                           | **PENDENTE**: reembolso conciliado por movimentos na Sprint 10  |
| CT-27               | Alocação cumulativa/contribuições e soma zero em TS/SQL, inclusive pagamentos persistidos em partes            | **PENDENTE**: fatura própria na US-06-03                        |
| CT-32 / E06         | Recebimento/aquisição financiada excluídos da base; devolução gera 360 uma vez, com paridade TS/SQL            | **PENDENTE**: empréstimo vinculado à compra na US-09-05         |
| CT-37               | Duas sessões A/B: origem e saldo sob lock, uma confirmação e um conflito                                       | Aprovado para os comandos desta camada                          |
| CT-53               | Mil entradas de paridade e sequência persistida com reversão intermediária/centavos fecham os shares originais | Adaptações dos módulos futuros continuam nas histórias próprias |
| CT-54               | Retry retorna resultado/evento único; outra carga com a mesma chave retorna conflito                           | Aprovado para os comandos desta camada                          |

**US-03-01–05 validadas localmente**, respeitando a introdução progressiva de CTs do §11.1. Nenhum cenário integral futuro foi aprovado por mock. Gate da Sprint 03 ainda pendente: congelar candidato, aguardar Astra read-only xhigh e corrigir achados antes de PR/CI/merge. A Sprint 04 aguarda novo pedido. Google/Pluggy externos, contas pessoais e produção continuam NOT_RUN; não há dependência manual para concluir a entrega local desta sprint.

## Revisão Astra de 7013536 — CHANGES_REQUESTED

Revisão independente read-only GPT-6 Astra xhigh do range completo desde 34f31e0 encontrou três lacunas não cobertas pela suíte anterior: provisórios BANK calculados isoladamente, ocultação perdida nos links/recarga e paginação perdida no detalhe de compra. A delimitação CT-09/27/32 está compatível com §11.1. US-03-03/05 foram reabertas; nenhum push/PR foi feito.

**Achados 2/3 — correções de navegação:** RED determinístico confirmou href sem ocultar=1 depois de ocultar valores e detalhe de compra sem pagina=2. Outro RED mostrou o filtro GET do histórico descartando a preferência. A ocultação continua usando History API sem navegação RSC; PrivateLink e os quatro redirecionamentos de gravação agora aplicam a preferência atual, e o campo GET usa o mesmo contexto. O shell deriva a preferência da URL. Listagem/detalhe da compra transportam a página validada no retorno.

**GREEN focado:** dez E2E afetados passaram no lote de navegação/pagamentos/shell/histórico; o caso GET, após aguardar a mudança efetiva do controle/hidden input, também passou. Aguardar o heading de destino antes de recarregar evita cancelar a navegação que o próprio teste disparou. As provas cobrem valores escondidos no histórico após recarga, mostrar novamente, filtro GET nos dois sentidos, salvar após revelar uma tela inicialmente oculta e retorno real à página 2 com mais de 20 compras. **85 Vitest/29 arquivos** e cobertura aprovados, dinheiro/datas 100%; tipos/lint focados conferidos. Nova verificação completa e aprovação Astra continuam pendentes após corrigir o achado monetário.

**RED do achado 1:** para obrigação de dois centavos 50/50, dois relatos de um centavo pagos por A precisam projetar o mesmo +1/-1 de um relato de dois centavos. O código anterior falhou em oito das 29 asserções SQL iniciais, incluindo excesso e alteração/reversão do conjunto. A prévia de reversão nova e seu contrato também falharam antes de existir RPC/schema.

## Sprint 03 — candidato corrigido após Astra

Migração 010 reconstruída na stack local sintética, tipos públicos regenerados. Projeções ativas agora usam alocação cumulativa estável, com o confirmado como base; provisórios não financiam o confirmado. Ambos compartilham o limite da obrigação. Alterar/reverter/reaplicar recompõe a projeção nas views, preservando os registros históricos. Prévia de reversão informa variação confirmada e provisória, inclusive dos outros relatos; confirmação revalida a prévia inteira sob lock. RPC legado sem prévia conserva os retries idempotentes anteriores.

**38 pgTAP novos** passaram: equivalência 1+1 versus 2 centavos, resíduo, limite na prévia/escrita, edição/cancelamento/reaplicação, espécie mista, confirmado calculado sem provisório, snapshots imutáveis, recomposição ao reverter espécie, prévia obsoleta recusada, AAL1/outra família e versão obsoleta recusadas. Novo E2E confere o conjunto em banco real, cancela/revisa a prévia com campos preservados, reverte e verifica recomposição sem postings confirmados. Contrato de DTO exige pares textuais canônicos de soma zero.

`pnpm verify` **exit 0** em 09/11/2026: **6 bootstrap, 86 Vitest/29 arquivos, 406 pgTAP/13 arquivos, três probes de artefatos e 28 E2E Chromium**, lint/formato/tipos/build/32 bundles aprovados. Cobertura global **99,73% linhas / 97,85% branches**; dinheiro/datas **100%**. Uma moderada dev-only conhecida, nenhuma alta/crítica; Node 24.22.2 e Pluggy mock. O servidor de desenvolvimento emitiu mensagem isolada de stream durante as navegações; nenhum cenário falhou nessa execução. QA posterior no build otimizado não apresentou erros no cliente ou servidor.

QA da nova reversão no build otimizado em **1440×900 e 360×800**: Tab/Enter, foco no título visível (top 145,05/41), nenhuma sobreposição com fechar, rodapé alcançável por rolagem e nenhum overflow horizontal (documento 1440/360; conteúdo 510/326). Cancelar restaura foco e campos; status/versão do pagamento permaneceram iguais, sem gravação financeira. Zero erros JavaScript. Capturas sintéticas em test-results/reversal-current-desktop.png, reversal-current-mobile.png e respectivos footers; navegador, servidor e MFA próprios encerrados/limpos. Narrador confirmado fora de execução; nenhum leitor de tela usado.

Na repetição do lote de navegação, o teste GET revelou corrida: a URL já mudara, mas a asserção seguinte ainda encontrava o botão do documento anterior. A prova agora aguarda a navegação GET terminar em load antes de alternar a ocultação novamente, sem sleeps ou relaxamento das asserções. **Três repetições consecutivas passaram** após a correção, sem erro de stream nesse lote. Código da aplicação permanece o mesmo do verify completo e QA otimizado acima; somente a sincronização desse teste foi alterada depois.

US-03-01–05 validadas localmente. Os três achados Astra receberam correção e regressão; **nova revisão independente continua pendente**, sem PR/push antes de APPROVED. CT-09/27/32 integrais continuam nas histórias indicadas na matriz acima, sem antecipação de escopo. Nenhuma conta pessoal, credencial externa ou produção usada; nenhuma intervenção manual necessária.

## Gate independente da Sprint 03 — APPROVED

GPT-6 Astra xhigh read-only aprovou **b499177c2077afad9eb3e8ec9e7898a9d0aa5b7f**, range completo desde **34f31e09f640052d61ba7d7fae016c9d6394b7c4**. Os três achados estão resolvidos, sem novos achados acionáveis. Revisor conferiu autorizações, conservação, versões, idempotência, snapshots e integração com saldo inicial; consulta adicional READ ONLY verificou **6.076 combinações monetárias sem divergências**. Não reexecutou suítes nem QA; distinguiu suas verificações das evidências locais registradas acima. Árvore limpa e diff check aprovados.

Este registro posterior altera somente documentação, sem código, testes, configuração ou migração. Entrega autorizada por PR após CI aprovado no head, merge com SHA esperado e conferência da árvore/CI pós-merge. Os resultados externos ficam na PR e nos checks do GitHub; o gate não presume sucesso futuro. A Sprint 04 aguarda novo pedido. Nenhum leitor de tela será usado sem nova solicitação explícita.

## US-04-01 — primeiro incremento de conexões e autorização

Continuidade das sprints restantes autorizada pelo proprietário em 09/11/2026. Base conferida em main e origin/main `e73aa5d`, árvore limpa; branch `codex/sprint-04-integracao-sintetica`. AGENTS/PRD/progresso atualizados para a continuidade, preservando GS/G1/G2, dados sintéticos e proibição de leitor de tela. Inspeção somente de presença confirmou modo mock e nenhuma credencial Pluggy A/B configurada; nenhum valor de segredo foi exibido.

**RED:** `pnpm exec vitest run tests/unit/connections.test.ts` falhou nos cinco contratos pela ausência do módulo; o lote inicial de quatro testes MSW do cliente também falhou antes da implementação. SQL 100 mostrou sete verificações ausentes e RPC inexistente antes da migração. **GREEN:** testes cobrem slot do titular ativo/aceite vigente, item desconhecido ou divergente, metadado sandbox obrigatório, conector real recusado, limite do uso familiar, credencial somente no servidor, mock sem fetch mesmo com resíduos de credenciais, autenticação reutilizada, renovação por expiração/401 limitada a uma vez e erros/redirects sem vazamento.

Migração 011 reconstruída por `pnpm db:reset:local` exclusivamente na stack sintética do projeto; `pnpm db:types` regenerou os tipos. Conexões têm identidade/modo imutáveis, item único e proprietário/slot; aliases têm FKs compostas por família e vigência. Estado familiar começa UNVERIFIED; segundo titular pessoal é recusado sem aprovação administrativa. Os cenários personal usam somente fixtures SQL e rollback, sem chamada externa nem autorização para dados reais.

`pnpm test:db` **exit 0: 449 pgTAP/14 arquivos**, incluindo **43 novos** de ingressos service-only, RLS, AAL1, outra família, ator, slot, tipo/modo, item reutilizado, versão, idempotência, aliases e elegibilidade. A view connection_context exige autorização financeira atual antes de permitir leitura externa. O ingresso service-only revalida identidade/allowlist/aceite/slot sob lock; não aceita uma prova forjada diretamente por JWT humano. As futuras Server Actions devem derivar ator/AAL da sessão validada e conferir esse contexto antes de obter a prova na API.

`pnpm test:coverage` **exit 0: 97 Vitest/31 arquivos**, cobertura global **99,76% linhas / 97,89% branches**, dinheiro/datas 100%; cliente Pluggy incluído na cobertura. Esta prova não conclui a história: ações, mapeamento de contas na interface, E2E/QA e verify completo ainda não executados. PRE-25–27/smoke e webhook externos continuam NOT_RUN; nenhum push/PR da Sprint 04.

Fontes oficiais consultadas nesta implementação: [autenticação](https://docs.pluggy.ai/en/docs/authentication), [sandbox](https://docs.pluggy.ai/en/docs/guides/sandbox), [ambientes](https://docs.pluggy.ai/en/docs/connect-widget/environments) e [OpenAPI atual](https://docs.pluggy.ai/openapi/pluggy-api.json), endpoints POST /auth, GET /items/{id}, GET /connectors/{id} e GET /accounts. Confirmados base HTTPS única e chave de servidor com validade de duas horas; resposta de autenticação contém apiKey, sem expiresAt obrigatório. MCP Pluggy ausente; consulta oficial via web/JSON, sem instalação adicional.

## US-04-01 — conclusão local da configuração

Server Actions derivam ator/AAL da sessão validada e verificam contexto JWT/RLS antes da API. Cadastro verifica item/conector/modo; vínculo consulta novamente o produto disponível e a conta correspondente antes do ingresso service-only. Nenhuma credencial chega aos props/formulários. Interface mostra titular, modo imutável, situação e datas conhecidas; só o próprio titular altera sua conexão. Alias exige conta interna elegível, prévia e motivo; histórico registra conexão e correspondência sem gerar consumo ou pagamento.

REDs adicionais observados: consulta de contas ausente, produto sem estado verificável tratado como disponível, filtro de auditoria desconhecido e jornada sem página de conexões. GREEN cobre contas sem paginação inventada, respostas incompletas ou de outro item recusadas, consentimento vencido e PARTIAL_SUCCESS por produto. E2E verifica erro sem perder campos, titular B, consulta e vínculo, cancelamento/foco, idempotência e histórico; contagem de transações antes/depois é numérica e não muda. Metadados financeiros adicionais do provedor são descartados neste contrato de escolha de conta, sem presumir saldo zero.

O filtro novo de histórico revelou overflow real em 360 px: largura mínima intrínseca do select levava o documento a 367 px. Corrigido na origem com min-width: 0, preservando textos e verificações. Rodapé de conexões/configurações ganhou espaçamento e quebra de linha após inspeção visual. A falha posterior de typecheck era matcher Vitest usado no teste Playwright; substituído por asserção typeof equivalente antes do verify final.

`pnpm verify` final **exit 0** (sessão 25999): **6 bootstrap, 101 Vitest/31 arquivos, 449 pgTAP/14 arquivos, três probes e 29 E2E Chromium**, lint/formato/tipos/build e inspeção de **33 bundles** aprovados. Cobertura global **99,77% linhas / 97,3% branches**, dinheiro/datas **100%**. Audit mantém uma moderada dev-only conhecida, nenhuma alta/crítica.

QA do build otimizado em **1440×900 e 360×800**, com dados sintéticos: consulta, seleção e prévia por teclado, título focado/visível, cancelamento conserva campos e restaura foco. Conteúdo de confirmação 510/326 px e documento 1440/360 px; sem overflow ou sobreposição. Links finais separados por 16 px, com quebra no mobile; filtro longo do histórico também legível. Conexão/alias e versão ficaram estáveis na conferência visual; zero erros JavaScript. Capturas temporárias em test-results/connections-*.png, não versionadas; sessões próprias do navegador/servidor encerradas e MFA de teste limpa. Narrador confirmado fora de execução, RunningState 0 e configuração de inicialização automática vazia; nenhum leitor usado.

CT-20/38/40/57/58/60 comprovados no escopo local com mocks, RLS e fixtures SQL. Teste real de sandbox/segundo titular pessoal e PRE-25–27 continuam **NOT_RUN**, sem credenciais externas disponíveis e sem autorização para dados pessoais. Guia operacional contém placeholders e passos para essa prova posterior. US-04-01 concluída localmente; próxima US-04-02. Sprint 04 ainda requer US-04-02–06 e aprovação Astra antes de PR/CI/merge.
