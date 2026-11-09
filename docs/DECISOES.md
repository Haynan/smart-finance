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

## Sprint 01 — identidade e comando mínimo

- Supabase Auth/SSR oficiais, sem implementar criptografia de sessão/TOTP ou fluxo de senha no produto. `getClaims` valida o JWT; membership, allowlist ativa e AAL são rechecados no banco. AAL1 só lê os dados mínimos de onboarding; finanças e Storage exigem AAL2. APP_BASE_URL e navegador usam 127.0.0.1 para manter Origin do logout exato.
- `private` não está exposto no PostgREST. Seu USAGE e EXECUTE seletivos permitem helpers de RLS; tabelas administrativas continuam sem GRANT ao usuário. Funções definer têm search_path vazio, objetos qualificados e autorização explícita. Inicialização é operação administrativa fora da API pública.
- Um comando concreto (alterar nome da família) prova versão, idempotência, audit e reversão sem criar tabelas financeiras futuras ou framework genérico. Dados de auditoria são privados e append-only. operation_keys retém resultado/hash/expiração de 30 dias; nenhuma rotina remove histórico de negócio nesta sprint.
- Recuperação permanece administrativa, com validação humana e registro protegido; a aplicação não oferece códigos de recuperação nem bypass de MFA. O runner local pode administrar somente os fatores da fixture B para repetibilidade. Isso não é endpoint do aplicativo.
- Fontes verificadas: [SSR](https://supabase.com/docs/guides/auth/server-side/creating-a-client?queryGroups=framework&framework=nextjs), [hook antes do cadastro](https://supabase.com/docs/guides/auth/auth-hooks/before-user-created-hook), [TOTP](https://supabase.com/docs/guides/auth/auth-mfa/totp), [RLS](https://supabase.com/docs/guides/database/postgres/row-level-security), [configuração local e reinício](https://supabase.com/docs/guides/local-development/cli/config), guias auth/proxy embarcados no Next 16.4.5. React Best Practices e Full-Story Verification aplicadas às fronteiras implementadas; nenhuma infraestrutura Vercel foi provisionada.

## Sprint 02 — base visual e entrada exata

- shadcn new-york: Button/Dialog necessários copiados com CLI oficial 4.23.0 e adaptados para português, alvos mínimos, tokens e movimento reduzido. Imports diretos @radix-ui/react-dialog 1.3.1 e react-slot 1.5.0 substituem o agregador radix-ui, removendo 49 pacotes. Sem biblioteca de ícones para um único X de fechar. cn 0.5.2/cva 0.7.1 fixados; tema permanece claro mesmo com SO escuro.
- Limite por valor informado: **999.999.999.999.999 centavos (R$ 9.999.999.999.999,99)**, constante MAX_CENTS. Rejeitar acima disso e entrada maior que 32 caracteres. Limite conservador abaixo de bigint PostgreSQL; totais usam bigint/string e não são truncados por formatter. Parsing usa decimal.js 10.6.0; não arredonda frações de centavo, que são rejeitadas na entrada.
- RHF 7.91.0/resolvers 7.0.3 e Zod compartilham validação. Campos do formulário aguardam isReady e usam POST; não enviar dados de formulário como query antes da hidratação. Erro de servidor preserva valores e não atualiza automaticamente a versão confirmada por quem edita. [API formState](https://react-hook-form.com/docs/useform/formstate).
- Datas civis/competências permanecem strings validadas, sem parsing de instante; operações de calendário com date-fns/tz ficam para a história correspondente. Não instalar libs de calendário sem operação que as use.
- E2E usa um worker porque os cenários autenticados compartilham fixtures. Concorrência real continua testada dentro dos cenários, por requisições simultâneas. Não iniciar dois runners contra a mesma stack ao mesmo tempo.
- Desfazer alteração trivial de nome não abre confirmação adicional (UX-23). Resolve o valor anterior no audit, limitado ao próprio ator/família e à versão salva; novo evento preserva o original. O diálogo de efeitos financeiros permanece separado para ações críticas. Cada tentativa da mesma reversão conserva sua chave de idempotência.
- US-02-03 usa o histórico append-only já existente para validar a tabela com uma consulta real, sem antecipar entidades financeiras. TanStack 9.3.1 fixado; API v9 `useTable`/`tableFeatures`/`table.FlexRender` conforme [quick start oficial](https://tanstack.com/table/latest/docs/framework/react/quick-start). Paginação/filtros/ordem são resolvidos no servidor; a seleção serve à conferência da página, sem comando destrutivo. O histórico deixa explícito que abrange todos os períodos e integrantes. Estados comuns de atraso/ausência não simulam uma sincronização bancária concluída.
- US-02-04 persiste preparação em `onboarding_progress`, separada de `income_periods` e do corte efetivo da família. O passo é pessoal; a auditoria da família conserva as alterações como rascunho, conforme a política compartilhada aceita. A view retorna centavos como texto. AAL1 vê somente perfil/política/proteção, sem formulário financeiro; RLS e RPC exigem AAL2, e o comando exige aceite vigente. Preparação salva não significa renda confirmada nem integração verificada. Nenhuma credencial bancária é solicitada ou armazenada.
- US-02-05 usa worker nativo com allowlist de três recursos públicos, sem pacote de cache genérico. Tudo que contém dados permanece na rede com no-store; sem fila de gravação offline. Clear-Site-Data cache/storage complementa o signOut; não limpar todos os cookies do host local, que pode servir outros projetos. Fontes: guia PWA embarcado do Next 16.4.5, [Cache API/SW](https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API/Using_Service_Workers), [Clear-Site-Data](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Clear-Site-Data), [instalabilidade Chromium](https://developer.chrome.com/docs/lighthouse/pwa/installable-manifest). A prova usa instalabilidade CDP e offline/logout reais; não declara instalação física no SO nem compatibilidade Safari validada.

## US-03-01 — dinheiro e calendário

- `decimalToCents` usa construtor [Decimal.clone](https://mikemcl.github.io/decimal.js/#Dclone) privado com precisão 40, independente da configuração global. O parser BRL existente delega a ele; decimal externo aceita apenas notação decimal com ponto e até dois centavos, sem agrupamento/expoente. Parser de entrada mantém limite MAX_CENTS; cálculos/totais internos usam bigint e DTOs string, sem truncar totais. Sinal de origem pode ser preservado no parser externo; isso não determina a direção econômica de uma conta/cartão.
- Parcelas dividem o quociente inteiro e dão um centavo adicional a cada uma das últimas parcelas que recebem resíduo. Rateio parcial distribui o acumulado e subtrai a distribuição anterior; reversão nega o snapshot original, sem consultar renda atual. Funções matemáticas não gravam pagamentos nem aprovam rateios financeiros.
- Limite técnico de geração por chamada: **1.200 parcelas**, compartilhado por valores e datas para limitar alocação de memória. Não define prazo ou quantidade de um contrato; quantidades informadas fora do limite são rejeitadas antes da geração. Calendário também rejeita datas fora dos anos 0001–9999.
- date-fns **4.4.0** e @date-fns/tz **1.5.0** fixados para as operações agora existentes. Conferidos os arquivos `parseISO.d.ts`, `addMonths.js` e a documentação de tokens `uuuu` da versão instalada, além da [referência oficial de timezone](https://github.com/date-fns/tz). Operações civis usam contexto explícito America/Fortaleza e retornam strings; cada deslocamento parte da data original para preservar a âncora. Data de origem exige semântica explícita: ISO/date-only compacto preservado; instante ISO com offset convertido para a data de Fortaleza e UTC canônico, mantendo o texto bruto.

## US-03-02 — renda mensal e exposição de centavos

- Renda confirmada pertence à competência/integrante e guarda versão. Pesos são strings exatas de centavos; percentuais são apenas apresentação. Projeção usa o último par completo confirmado; um par zero bloqueia, sem regressar a pesos positivos mais antigos. O editor confirma explicitamente e conserva texto quando recebe conflito; recarga escolhida pelo usuário atualiza versão/chave e exige nova prévia.
- `income_periods` fica em `private`, fora do schema REST; `public.income_periods_read` é `security_invoker` e converte centavos em texto. RLS exige AAL2 e aceite vigente. O histórico financeiro também exige esse aceite; eventos anteriores de nome/aceite mantêm seu contrato. Referências: [schemas expostos](https://supabase.com/docs/guides/api/using-custom-schemas), [segurança das views](https://supabase.com/docs/guides/database/views). O teste REST provou a exposição direta antes da correção e agora exige sua recusa.
- Comando bloqueia a família, verifica versão, idempotência e marcador de fechamento, grava renda/auditoria/chave na mesma transação. `period_closures` contém somente o marcador/snapshot mínimo protegido; comando/checklist/reabertura de fechamento pertencem à US-10-03. Snapshot de obrigações/parcelas será persistido na US-03-03; a base atual não declara essas jornadas completas (§11.1).
- O refinamento Zod de pesos só chama BigInt após validar as duas strings; um DTO malformado retorna falha em vez de lançar exceção. Referência: [refinamentos condicionais](https://zod.dev/api?id=refinements).

## QA proporcional ao uso pessoal

Em 06/11/2026, o proprietário retirou testes com leitor de tela e certificação formal do escopo e proibiu novo uso do Narrador. Não substituir por NVDA ou outro leitor. Validar a usabilidade básica nas telas alteradas com os testes Chromium existentes; Computador, zoom e outros tamanhos somente quando úteis. Manter exatidão monetária, autenticação/isolamento, segredos e TDD, além do gate Astra por sprint já autorizado. Evidências históricas continuam preservadas; NOT_RUN não significa aprovado.

## US-03-03 — componentes e responsabilidade

- Modelo mínimo de compra ONE_OFF: commitments, obligations, obligation_components e component_shares no schema private, com FKs compostas por família e RLS/aceite/AAL2. A view pública security_invoker serializa centavos como texto; não expõe as tabelas monetárias brutas.
- Componentes recebem magnitude positiva e tipo BASE/FEE/DISCOUNT; desconto gera componentes/shares assinados. Cada integrante deve ter responsabilidade líquida não negativa; crédito excedente exige fluxo próprio. Seis modos explícitos, sem fallback 50/50: personalizado por percentual soma 10.000 pontos-base; personalizado por valor fecha exatamente o componente. Limite técnico de 100 componentes por compra, validado em TS/SQL/UI e identificado por shortcut; ampliar apenas se surgir divisão em lote.
- TypeScript calcula a prévia com BigInt; SQL usa numeric para produtos e div para quocientes inteiros, preservando a regra dos maiores restos e a ordem estável dos integrantes. floor de uma divisão numeric arredondada falhou no limite bigint; a regressão verifica o quociente inteiro exato.
- Prévia consulta renda atual e inclui IDs/versões/origem quando usados. Na confirmação, o banco compartilha o lock da família com renda/fechamento, recalcula e compara o snapshot inteiro. Mudança de renda ou prévia adulterada exige revisão. A chave do editor permanece estável após falha incerta; repetição concorrente com a mesma chave/payload devolve um resultado/evento.
- Constraints adiadas conferem soma dos componentes/shares, líquidos não negativos e correspondência dos snapshots com as linhas persistidas. Alterar a renda não altera obrigações aprovadas. Aprovar consumo não cria pagamento, contribuição nem acerto; esses comandos pertencem à US-03-05. Outros tipos/calendários serão acrescentados nas histórias próprias.
- Listagem com 20 registros por página no servidor; filtros globais passam por shellQuery, compartilhada com histórico. Mesmo resumo monetário na confirmação/detalhe/auditoria. Diálogo financeiro começa com foco no título, para não focar um botão fora da área visível em prévias longas no mobile.

## US-03-04 — contas e movimentos manuais

- Contas BANK/CASH/CREDIT_CARD sem saldo inicial presumido. Titular individual, pagador e responsável operacional são referências distintas; nenhuma saída elegível usa titularidade como confirmação ou fallback de pagador. Cartão não aceita pagador de caixa e compra de cartão não registra desembolso.
- Categorias têm identidade/nome preservados e arquivamento versionado/reversível, sem excluir referências antigas. Categoria arquivada não entra em novo movimento; o banco revalida depois da prévia sob o mesmo lock da família. Grupo de categoria e tipo econômico são explícitos, sem inferir amortização/juros, renda ou acerto pela descrição.
- Movimento manual começa PENDING, com data civil, centavos textuais na view e relato do ator. Um vínculo opcional associa o valor à compra já aprovada, sem criar outra obrigação nem alterar shares. O detalhe da compra oferece esse caminho; nova despesa/responsabilidade é registrada no editor de compras. Sem vínculo, a entrada permanece evidência de movimento pendente, sem acrescentar consumo gerencial.
- Confirmação em espécie depende dos pagamentos/contribuições da US-03-05. Este incremento não atesta esse critério nem conclui a US-03-04. Não substituir pagamento confirmado por status otimista, nem implementar uma segunda trilha de quitação temporária.
- Consultas de movimentos paginam 20 linhas por data de caixa no servidor. O catálogo doméstico usa consulta com contagem exata; se exceder o limite REST, falha visivelmente em vez de apresentar lista truncada. Introduzir busca/paginação do catálogo somente se esse limite for alcançado. Nenhuma dependência nova.

## US-03-05 — matemática de contribuição (primeiro incremento)

- Crédito é contribuição própria menos responsabilidade financiada. A alocação usa o líquido aprovado por integrante, conservando encargos/descontos e o resíduo cumulativo. Não consulta renda atual para reescrever pagamentos.
- Uma reversão futura deve negar o snapshot original. Os rateios posteriores ficam preservados; uma nova alocação limita o delta cumulativo ao saldo ainda aberto de cada integrante. Isso evita responsabilidade negativa após reversões intermediárias e converge exatamente aos shares aprovados na quitação.
- Elegibilidade distingue aquisição em cartão, recebimento de empréstimo, desembolso próprio e devolução. A aquisição integralmente financiada não antecipa outro crédito; financiamento parcial exige fração explícita. A função matemática não resolve origem a partir de descrição, conta ou titular e não substitui as futuras referências/deduplicação transacionais.
- Linhas de dinheiro continuam bigint; saldos agregados de acerto podem ultrapassar bigint e usam numeric inteiro na função SQL, com DTO textual na futura leitura. Reembolso não pode exceder o saldo bilateral confirmado nem inverter a direção de quem deve pagar. Funções matemáticas privadas não possuem grant a usuários ou anônimos.
- Paridade exercita TypeScript e PostgreSQL reais nas mesmas 1.000 entradas de seed fixa, sem mock nem endpoint de cálculo exposto. Este incremento não cria pagamentos/postings persistidos nem conclui CTs de integração que dependem deles.

## US-03-05 — pagamentos persistidos

Atualização em 09/11/2026: formulários, detalhe, painel e histórico conectados aos comandos descritos abaixo. A confirmação em espécie conclui também a US-03-04. Valores provisórios ficam separados do confirmado; painel informa que soma todos os períodos e não soma só a página. Resumos históricos usam a responsabilidade gravada, sem refazer o rateio cumulativo a partir do estado atual. Saldo inicial bilateral requer proposta e aceite separados, descritos abaixo; não presumir acordo de zero. Reembolso com conciliação bancária pertence à Sprint 10 (§11.1).

- Um pagamento por movimento de origem, com versões. Contribuições, alocações e postings são append-only; nova aplicação registra outra geração, e somente a geração confirmada vigente financia a obrigação. Postings de reversão negam exatamente os originais. O movimento de caixa permanece preservado ao desfazer a conciliação.
- Prévia é recalculada sob lock da família e comparada inteira na confirmação. Chave idempotente é vinculada a ator/operação/payload; versão e saldo impedem confirmações concorrentes duplicadas. A confirmação manual exige conta CASH e justificativa; relato BANK fica PROVISIONAL, com efeito separado e sem postings confirmados. As contribuições são explícitas, independentes de titular, ator e pagador inicialmente relatado.
- Constraints adiadas conservam pagamento/contribuições/alocações, soma zero e limites por obrigação/integrante. A ordem dos integrantes deve coincidir com o snapshot aprovado. Nenhum campo monetário é gravado a partir de derivado enviado pelo navegador. Consultas agregadas incluem família para usar os índices existentes.
- As quatro tabelas ficam em private com SELECT condicionado a AAL2/aceite vigente. Views security_invoker convertem dinheiro para texto; saldos somam postings, incluindo inversos, e apresentam provisório separadamente. O saldo anterior bilateral usa o comando/formulário descritos na seção seguinte.
- O comando atual resolve pagamento direto de compra ONE_OFF, com até 100 vínculos já explícitos no movimento. Adaptação de faturas e dívidas permanece nas histórias próprias; as funções matemáticas de elegibilidade definem os contratos dessas bases. Nenhuma compra de cartão ou recebimento de empréstimo é usado como desembolso próprio por este comando.

## US-03-05 — saldo inicial bilateral e encerramento local

- Um saldo inicial ativo por família. Proposta informa data e créditos de soma zero; zero também exige escolha explícita. Proponente não aceita por ambos. O outro integrante confirma a versão imutável, com justificativa; antes disso, o painel identifica a proposta pendente e não altera o confirmado. Cadastrar somente valores anteriores ainda não representados pelos pagamentos do aplicativo.
- Saldo inicial usa o mesmo settlement_postings dos pagamentos, com exatamente uma origem por linha (payment ou opening), FKs compostas e par bilateral verificado por constraint adiada. Aceite gera dois postings; reversão gera os inversos exatos referenciando os originais. Proposta cancelada antes do aceite não gera posting. Nenhum desses comandos cria caixa, renda ou consumo.
- Créditos/data/integrantes originais são imutáveis. Proposta, aceite e reversão compartilham lock da família, versão, idempotência e auditoria; fechamento bloqueia nova escrita naquela competência. Reversão pode ser lançada no aberto sem reescrever o acordo. Tabela private, view security_invoker com dinheiro textual e RLS/AAL2/aceite vigente.
- A interface permite propor, aceitar pelo outro integrante e cancelar/reverter com prévia; histórico conserva os snapshots. Os saldos agregados incluem os postings iniciais confirmados e continuam separados do provisório. Elegibilidade de cartão/empréstimo é contrato matemático desta fundação; integrações completas e reembolso bancário continuam nas histórias próprias (§11.1).
- QA mobile encontrou descrição sob o botão fechar e rótulo longo cortado. O cabeçalho inteiro reserva espaço para fechar; o Button padrão permite quebra de linha e altura automática, mantendo as dimensões mínimas existentes. Correções compartilhadas comprovadas em RED/GREEN, sem dependência adicional.
