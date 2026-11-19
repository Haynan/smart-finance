# Operação local

## Iniciar e conferir

Com Docker Desktop em execução, usar os comandos do README. `pnpm db:start` inicia/reutiliza somente a stack `smart-finance`, sem apagar dados, e cria `.env.local` caso ausente. Não é necessário fazer login na plataforma Supabase. Aplicação em 127.0.0.1:3000 e Studio em 127.0.0.1:54323.

Node é selecionado por projeto; `pnpm node --version` deve mostrar 24.22.2. Usar sempre comandos pnpm aqui. O Node global pode continuar em outra versão.

## Banco e segurança

- `pnpm db:reset:local` apaga/recria apenas o banco sintético desta stack. Confirmar o contexto antes de executar. Guards recusam preview/produção, DATABASE_URL remota, porta/banco diferentes, referência remota e argumentos extras.
- `pnpm db:types` gera tipos locais; `pnpm test:db` executa pgTAP e reverte suas alterações. A Sprint 01 contém identidade, auditoria e comandos iniciais com RLS; tabelas financeiras são incrementais.
- Não executar prune global, `down -v`, scripts de outros projetos ou CLI com --remote. Não conectar este diretório a projeto remoto nesta fase.
- Para parar a stack sem apagar volumes: `pnpm exec supabase stop` neste diretório. Não passar --no-backup. Fechar o dev server com Ctrl+C.
- `.env.local` não é versionado nem incluído em artefatos. Seu conteúdo nesta sprint é exclusivamente local; não reutilizar essas chaves em produção. Guardar futuros segredos sandbox localmente, sem enviar na conversa.
- Cadastro filtrado pelo hook `private.before_user_created`: somente Google e e-mail exato habilitado; demais entradas falham fechadas. Google real ainda não está configurado. TOTP local habilitado; sem OpenAI, Analytics, Edge Runtime, Realtime ou vector.

## Validação e problemas

Executar `pnpm verify` com a stack ativa. Falha interrompe as etapas seguintes. Em erro, preservar saída sem segredos, corrigir a causa e repetir os checks afetados. Uma falha CI gera somente relatórios sintéticos com retenção de três dias.

Scripts recusam remote antes de executar a CLI. Se `.env.local` já existir com configuração incompatível, corrigir seus nomes/ambiente local sem imprimir valores. Não sobrescrever um arquivo existente automaticamente.

Alterações em `supabase/config.toml` exigem `pnpm exec supabase stop --project-id smart-finance` seguido de `pnpm db:start`, sem `--no-backup`. Um reset do banco não aplica sozinho configurações do container Auth. Usar o mesmo origin `http://127.0.0.1:3000` no navegador e APP_BASE_URL; o logout recusa Origin diferente.

## Identidade e recuperação

Inicialização administrativa idempotente: executar `private.initialize_household(id, nome, emailA, emailB)` como administrador do banco, fora da API pública. IDs/e-mails vêm da preparação administrativa; os fixtures locais usam somente example.test. Repetir com a mesma dupla não duplica; trocar a dupla exige operação administrativa revisada, nunca formulário de usuário. O trigger usa essa allowlist, não household_id do perfil. Aceite de visibilidade grava versão, ator e evento; despesa pessoal continua compartilhada.

Para habilitar Google fora dos testes, concluir PRE-11–13: configurar cliente OAuth de desenvolvimento no Google e provedor Supabase, callback exato do Supabase, origins/redirects da aplicação, allowlist das duas identidades e consentimento de teste. Não colocar segredo Google em NEXT_PUBLIC. Validar ambos os usuários e rejeição do terceiro, mantendo dados financeiros sintéticos. Essa prova externa permanece NOT_RUN.

TOTP usa as APIs oficiais de enrolamento/challenge/verify. AAL1 só permite configuração mínima; finanças/comandos e arquivos exigem AAL2 também no banco. Para trocar autenticador, confirmar o atual, cadastrar e confirmar o substituto e só então remover o antigo. Cancelar o cadastro remove o fator pendente. A aplicação não oferece remoção do único fator confirmado.

Recuperação de perda do autenticador é administrativa: validar a identidade por canal previamente combinado e conferência humana, abrir registro protegido com motivo, operador, usuário e referência de atendimento. Não aceitar apenas um e-mail recebido como autorização. No Dashboard Supabase, administrador com MFA remove o fator perdido e revoga sessões/refresh tokens; conferir registro administrativo do Auth e anotar referência e resultado no atendimento protegido. Não registrar segredo TOTP, QR ou tokens. O usuário faz novo Google login e cadastra/confirma novo TOTP; provar que AAL1 continua sem finanças. JWTs já emitidos podem durar até a expiração; em incidente, desabilitar a identidade na allowlist até completar a recuperação, pois membership/RLS consultam essa revogação a cada chamada. Reativação é outra operação registrada. Nunca gerar códigos de recuperação fictícios nem desabilitar RLS/AAL para recuperar acesso.

O E2E usa senha exclusivamente dos fixtures locais no runner e limpa fatores somente do UUID fixo da fixture B, com chave local e guard de host/projeto. Não há esse caminho de login no produto. Não usar o runner contra ambientes remotos. pgTAP testa em transações revertidas; E2E deixa alterações sintéticas auditadas e tolera reexecução.

Não habilitar traces, screenshots ou vídeos automáticos em jornadas autenticadas: podem capturar sessão/QR/TOTP. Playwright está fixado com essas capturas desligadas e PLAYWRIGHT_NO_COPY_PROMPT para evitar snapshot textual de falha. `pnpm test:artifacts` testa a proteção com falha controlada e canário sintético; retorna sucesso somente se a falha esperada ocorrer sem reter segredo/JWT/mídia. Não imprime a saída potencialmente sensível do subprocesso. CI só retém resumos explicitamente permitidos; capturas manuais são feitas antes de exibir segredos.

A flag cobre somente o snapshot de fallback: assertions de elementos/URL podem gerar seu próprio contexto. Por isso, a chave TOTP não entra no texto/atributos da página; permanece em memória e só é copiada por botão explícito, com confirmação acessível. O QR continua como imagem. O teste de artefatos cobre falhas booleanas, de elemento e de URL; o resumo seguro fica em coverage/auth-artifacts-check.json e sobrevive à limpeza do output E2E. Não adicionar chave textual à interface ou fazer assertions que imprimam seu valor.

Cookies usam Secure quando o origin é HTTPS, SameSite=Lax e path=/; HTTP somente no desenvolvimento local. CSP por nonce requer renderização dinâmica de todas as páginas. A build de produção local mantém CSP sem unsafe-eval; OAuth Google externo precisa da prova PRE-11–13 para atestar o provedor real.

Bucket financial-evidence é privado, leitura filtrada por família/AAL2 e limite 5 MiB com PDF/JPEG/PNG. Upload permanece negado até a história de anexos validar entidade, MIME e hash.

## Etapas futuras

QA para uso pessoal: validar os fluxos alterados em Chromium, com teclado, foco e layout mobile legíveis. Usar os testes existentes e Computador quando útil. Por decisão do proprietário em 06/11/2026, não iniciar nem usar Narrador, NVDA ou outro leitor de tela, salvo nova solicitação explícita; leitura assistiva, certificação WCAG e zoom nativo não são gates por história. Usar somente sessão sintética, sem conta pessoal, e não executar runners simultâneos contra a fixture B. Pedir intervenção somente para dependências reais de acesso, chaves, consentimentos ou configuração externa. Preservar os testes de dinheiro, segurança e privacidade e as evidências históricas sem alegar testes não executados.

PWA: Chrome/Edge oferecem instalação pelo menu do navegador; Safari em iPhone/iPad usa Compartilhar → Adicionar à Tela de Início. No ambiente local, manter o servidor em 127.0.0.1:3000 disponível. A instalação não disponibiliza finanças sem rede. O worker guarda somente offline-v1.html e ícones finance-v1; trocar os nomes/versionamento ao alterar esses recursos e atualizar a allowlist. Nunca adicionar rotas /app, /auth, /api, RSC, anexos ou respostas autenticadas ao cache. Logout limpa storage/cache da origem, e o próximo acesso pode recriar somente o cache público. Se o navegador bloquear service worker, o acesso online continua disponível e a interface informa a indisponibilidade da instalação offline.

GS depende de aplicação de desenvolvimento Pluggy e smoke externo; essa falta não bloqueia a fundação. G1/G2 e produção não foram autorizados. O procedimento local de backup e restauração está na US-11-02 deste guia. OAuth e webhooks externos seguem os gates próprios.

## US-04-01 — configurar conexões sintéticas

O padrão permanece `PLUGGY_MODE=mock`. Em Configurações → Conexões bancárias, cada integrante vincula somente seu próprio espaço. A demonstração usa o identificador exibido na tela: A `11111111-1111-4111-8111-111111111111`, B `22222222-2222-4222-8222-222222222222`. São itens fictícios locais, sem consulta à Pluggy e sem credenciais. As sessões sintéticas de desenvolvimento/E2E mantêm o fluxo privado; não criar login de demonstração público.

Depois de vincular, Consultar contas disponíveis apresenta os metadados da conexão. Escolher a conta correspondente já cadastrada no aplicativo, conferir titularidade, tipo e moeda, informar motivo e revisar/confirmar. Conta individual pertence ao mesmo integrante; conta conjunta exige correspondência explícita. O vínculo prepara as próximas importações e não cria movimentação financeira. Conexões e correspondências têm histórico em Configurações. Conta sem correspondência permanece pendente; nome de usuário de teste não comprova titularidade.

Para **PRE-25–26/GS**, quando houver acesso autorizado ao Dashboard Pluggy:

1. Usar aplicação de desenvolvimento exclusiva para dados sintéticos e conferir acesso/franquia, sem contratar plano ou ativar cobrança. Selecionar Pluggy Bank Sandbox no Dashboard/Demo; não selecionar banco real nem MeuPluggy.
2. Criar dois itens distintos, identificados ficticiamente como A/B. O guia oficial fornece `user-ok` / `password-ok` e, quando solicitado, MFA de teste `123456`. Copiar cada identificador para seu titular; a mesma aplicação de desenvolvimento pode atender ambos, mediante configuração explícita dos dois espaços.
3. Guardar Client ID/Secret fora do repositório e configurar `.env.local` ignorado, somente no servidor. O formulário do aplicativo recebe o identificador, nunca Client Secret. Não colar credenciais em conversa, issue, log ou evidência.

```dotenv
APP_ENV=local
PLUGGY_MODE=sandbox
PLUGGY_A_CLIENT_ID=<client-id-da-aplicacao-de-desenvolvimento>
PLUGGY_A_CLIENT_SECRET=<client-secret-da-aplicacao-de-desenvolvimento>
PLUGGY_B_CLIENT_ID=<client-id-explicito-do-espaco-b>
PLUGGY_B_CLIENT_SECRET=<client-secret-explicito-do-espaco-b>
```

Executar `pnpm env:check` e reiniciar somente o servidor local deste projeto após mudar o ambiente. A configuração de um espaço não é copiada automaticamente para outro. O cadastro verifica item/conector na API oficial e exige `isSandbox=true`; falta dessa prova interrompe a operação. Conexões existentes mantêm seu modo, com origem visível; não promover itens/aliases/dados fictícios para produção pessoal. Em CI/testes, mock é obrigatório.

O cadastro desta história comprova somente o vínculo e os metadados consultados. **PRE-27/GS continua pendente** até a prova externa separada de contas, transações/faturas, persistência/repetição e UI. Executar esse smoke com o adaptador da US-04-02, fora de `pnpm verify`, quando o acesso sandbox estiver configurado. Faturas não disponibilizadas permanecem explicitamente ausentes. Webhook externo exige HTTPS de homologação autorizado; handler local não comprova entrega externa.

Autorização expirada, item em erro/atualização ou produto não atualizado impedem buscar suas contas para correspondência. Corrigir a autorização na jornada oficial e consultar novamente; o histórico local permanece. Em sucesso parcial, somente o produto explicitamente atualizado pode ser lido. O estado de elegibilidade familiar pessoal começa não verificado e só pode ser alterado administrativamente após PRE-15; sandbox não concede elegibilidade, consentimento pessoal ou autorização de produção.

Fontes conferidas: [sandbox](https://docs.pluggy.ai/en/docs/guides/sandbox), [ambientes](https://docs.pluggy.ai/en/docs/connect-widget/environments), [autenticação](https://docs.pluggy.ai/en/docs/authentication), [ciclo de item e sucesso parcial](https://docs.pluggy.ai/en/docs/connections/item-lifecycle) e [OpenAPI](https://docs.pluggy.ai/openapi/pluggy-api.json). Base de API fixa `https://api.pluggy.ai`; não existe base de sandbox distinta. Chave da API fica no servidor por execução, com renovação limitada; redirects de autenticação/leitura não são seguidos.

## US-04-02 — importar no histórico local

Em Conexões bancárias, abrir Histórico importado. O próprio titular escolhe a correspondência já confirmada, movimentações ou faturas, intervalo civil e motivo. A consulta inicial sugere até 365 dias; o provedor pode ter cobertura menor. O intervalo filtra movimentações; faturas seguem a cobertura retornada. Importar lote busca até 500 registros. Se houver próxima página, continuar por Importar próximo lote até o aviso de última página. Esse aviso vale para o produto/conta/intervalo selecionados, não para toda a conexão.

O histórico exibido é local e não chama a Pluggy ao abrir/recarregar a página. Cada produto tem paginação de leitura. Repetir a busca usa identidades fortes e não duplica o mesmo ID. Se a função ou navegador parar, conferir os registros locais e repetir desde a primeira página; os jobs duráveis da US-04-04 acrescentarão a retomada automática. Datas e moedas originais ficam em Dados de origem; valores BRL desconhecidos permanecem pendentes. Não interpretar movimento POSTED ou pagamento informado na fatura como conciliação do casal.

Conta sem correspondência confirmada não é importada. Tipo e moeda devem corresponder à conta interna; não presumir titularidade nem converter moedas. Não selecionar Faturas para uma conta BANK. Histórico manual e importado têm acessos separados nesta história; a classificação unificada vem na Sprint 05. Pausa, orçamento de chamadas e tratamento guiado dos erros seguem na US-04-05.

Nesta fase usar somente mock ou sandbox sintético explicitamente configurado. **Smoke externo continua NOT_RUN enquanto PRE-25–26 não forem preparados.** Não copiar dados reais para testar a importação. Fontes do contrato: [contas/saldos](https://docs.pluggy.ai/en/docs/products/accounts), [transações/paginação e sinais](https://docs.pluggy.ai/en/docs/products/transactions), [faturas](https://docs.pluggy.ai/en/docs/products/credit-card-bills) e OpenAPI citada acima.

## US-05-01 — revisar lançamentos sintéticos

Lançamentos reúne movimentos manuais, de conexão mock e de arquivos CSV/OFX. Escolher período, busca, conta, origem, estado bancário, revisão e responsabilidade financeira; os filtros e a página permanecem na URL ao abrir o detalhe e voltar. Cada página contém até 50 registros. A seleção em lote vale somente para os registros marcados na página atual; mudar filtros ou página inicia outra seleção.

Para classificar uma despesa sem vínculo, informar a composição e o rateio ou, no detalhe, escolher uma compra existente. Cada componente pode ter categoria e responsabilidade próprias; a soma deve fechar exatamente. A responsabilidade financeira é distinta do titular, do pagador e do responsável operacional. O lote aplica a política escolhida separadamente ao valor de cada movimento e apresenta cada resultado na prévia. Conferir origens, valores, categorias, responsabilidades e motivo antes de confirmar. Classificar não confirma pagamento nem transforma receita em renda de rateio.

Se outro integrante tiver editado o registro, a gravação retorna conflito. Usar **Recarregar dados mantendo edição**, conferir as diferenças e gerar outra prévia; os campos digitados permanecem. Os componentes e rateios de compras já vinculadas são preservados. Origem desfeita, competência fechada e falta de valor BRL confirmado impedem nova classificação. Uma alteração financeira informada pelo provedor continua como pendência própria; confirmar metadados não resolve essa divergência.

O detalhe conserva dados de origem, moeda e datas recebidas, componentes, shares, vínculos, pagamentos e histórico. Ocultar valores também oculta o editor financeiro e conserva a preferência após recarga. A auditoria de classificações fica em Configurações; o histórico manual anterior permanece disponível.

## US-05-02 — regras locais

Em Configurações → Regras locais de classificação, criar uma regra por descrição, conta, contraparte identificada e/ou faixa de valor. Todos os critérios precisam corresponder. O maior número de prioridade tem preferência; empate pede revisão. Sugestão é o padrão. Criar ou editar uma regra não reaplica decisões ao histórico, nem substitui classificações confirmadas.

Automação é opt-in para novos registros elegíveis, somente de classificação. Para consumo, exige responsabilidade explícita e aceite da competência pelo mês do movimento e vencimento pela data do movimento; rateio proporcional exige rendas confirmadas. A regra nunca confirma pagamento. Ausência de informação suficiente ou divergência na origem deixa uma sugestão para revisão. Nome do destinatário não identifica a contraparte; o critério só é oferecido quando o ingresso dispõe de identidade adequada, sem exibir CPF/CNPJ.

Para aplicar a registros anteriores, abrir a regra, escolher a aplicação explícita, selecionar somente os lançamentos desejados e conferir a prévia. Desligar a regra afeta somente o futuro. No detalhe de uma aplicação, desfazer exige motivo e nova prévia; edições posteriores, fechamento ou pagamento ativo podem impedir a ação. A compra gerada fica inativa, conservando sua composição e os detalhes históricos, inclusive de pagamentos já revertidos. Para corrigir uma decisão posterior, revisar as dependências indicadas; não apagar evidências.

Identificação da contraparte usa HMAC com chave aleatória privada por família; documento bruto é transitório no servidor e não entra em auditoria, UI ou DTO de persistência. O pacote cifrado da US-11-02 preserva a chave privada para manter a continuidade dos critérios.

## US-05-03 — identificar operação e contraparte

No detalhe de um movimento, abrir Identificar operação e contraparte. Escolher a finalidade explicitamente: transferência própria/patrimonial da família, pagamento de fatura ou acerto entre integrantes. Banco, revisão e vínculo têm estados separados. Identificar a operação não confirma quitação, gera pagamento ou baixa o saldo do acerto; esses efeitos continuam nos fluxos financeiros próprios.

Localizar a outra ponta por busca/conta/mês, com 50 registros por página; o mês da contraparte é independente do filtro da fila. Somente contas distintas, direções opostas e mesmo valor positivo conhecido em BRL podem formar o par. Se a outra ponta ainda não apareceu, marcar a pendência; nenhum movimento é inventado. Quando localizada, completar a mesma operação existente, sem criar uma segunda.

Acerto exige declarar quem financia e quem recebe. Titularidade fica visível e eventual divergência tem aviso na prévia; uma conta conjunta não presume metade para cada integrante. Conferir a classificação e revisão após confirmar, as origens e o motivo. Conflito exige recarregar mantendo a edição e revisar novamente, sem sobrescrever o outro integrante.

Desfazer vínculo exige motivo e prévia; mantém classificação, originais e memória. Fechamento e dependências podem impedir a reversão. Desfazer regra ou arquivo usado requer antes liberar o vínculo. O histórico mostra a base aprovada separadamente dos dados atuais; valor atual desconhecido continua Não disponível, preservando a base positiva aprovada e a pendência de revisão.

## US-11-01 — operação e limites

Em **Configurações → Operação**, o proprietário acompanha a rotina diária, os jobs, as conexões, a capacidade e a conferência dos planos. O painel usa a sessão com TOTP e o aceite vigente. As contagens de jobs incluem toda a família e a lista mostra 20 por página. Os erros usam códigos conhecidos, sem mensagens brutas do provedor.

### Capacidade e conferência dos planos

- **Anexos:** limite interno de 900 MiB por família e 5 MiB por arquivo. Reservas pendentes e remoções sem confirmação de arquivo ocupam o teto do upload direto. Anexos verificados ocupam o tamanho confirmado até a exclusão física. O painel mostra separadamente o total verificado. Ao atingir o limite, confira o acervo, aguarde remoções pendentes e só remova um anexo vinculado por decisão explícita. O preparo recusa a operação excedente antes de emitir autorização de upload.
- **CSV e OFX:** até 2 MiB e 10.000 linhas por arquivo. O limite interno mensal de 50.000 linhas por família usa o mês de Fortaleza. O lote reserva suas linhas ao começar. Continuar ou repetir o mesmo lote usa a reserva original. Desfazer um lote conserva a cota consumida naquele mês e o histórico. Quando o limite é atingido, mantenha o arquivo e tente um novo lote no mês seguinte.
- **Alertas internos:** o painel informa 70%, 85% e 95% das capacidades internas cadastradas. O tamanho do banco é exibido quando o projeto contém uma única família. Confira banco, egress, invocações e cobranças nos painéis administrativos. A confirmação manual registra a data e o motivo da conferência do plano. Revise o registro quando mudar o plano ou a franquia. A confirmação no aplicativo não aciona nenhuma mudança no fornecedor.

As franquias publicadas do Supabase Free incluem 500 MB de banco, 1 GB de arquivos e 5 GB de egress. O projeto gratuito pode ser pausado depois de uma semana de inatividade. Se uma pausa interromper a rotina, restaure o projeto pelo painel administrativo e confira a última execução e os jobs pendentes. [Supabase Pricing](https://supabase.com/pricing)

O Cron do Vercel Hobby tem uma execução diária dentro da hora agendada. Funções têm limite de 4,5 MB no corpo da requisição ou resposta. Comprovantes usam upload direto ao Storage com autorização de caminho e byte máximo do bucket. Verifique duração, limites e consumo efetivos no painel do projeto. [Vercel Cron](https://vercel.com/docs/cron-jobs/usage-and-pricing) · [Limites de Functions](https://vercel.com/docs/functions/limitations)

Confira acesso e franquias da aplicação sintética nos controles da Pluggy, e o uso de CI na conta do GitHub. Use o workflow Qualidade manual já configurado. [Pluggy Sandbox](https://docs.pluggy.ai/en/docs/guides/sandbox) · [Cobrança do GitHub Actions](https://docs.github.com/en/billing/concepts/product-billing/github-actions)

### Rotina diária e recuperação

O cron único consulta às 09h UTC, na janela das 06h em Fortaleza. O painel conserva início, término e último sucesso observados. Um início sem término fica interrompido após dez minutos. Um sucesso mais antigo que 26 horas indica atraso quando não há falha mais recente. A resposta de sucesso registra o enfileiramento e as fases síncronas da rotina. A conclusão do provedor é registrada pelos próprios jobs.

- Em atraso ou falha parcial, confira a execução e as conexões. A rotina seguinte recupera trabalho persistido. O titular pode abrir a conexão e retomar um job elegível. Se o consentimento tiver vencido, use a jornada autorizada da conexão e revise a nova cobertura.
- O processamento se limita a lotes pequenos por família. Recibos que ainda servem à deduplicação conservam sua identidade. Jobs pendentes, bloqueados e falhas sem resolução continuam disponíveis. Lançamentos, acordos, rateios, pagamentos, auditoria e comprovantes vinculados permanecem no histórico.
- Registros seguros de erro usam evento e código fixos. Use o horário da execução e o estado no painel como evidência de diagnóstico. O agendamento opera dentro das franquias disponíveis e não oferece SLA.

## US-11-02 — backup criptografado e restauração local

Execute o backup no terminal com Docker, a stack local em mock e o [age v1.3.2 oficial](https://github.com/FiloSottile/age/releases/tag/v1.3.2). Confira o SHA-256 publicado da distribuição antes de instalar. Deixe o executável no PATH ou informe seu caminho em BACKUP_AGE_BIN. A senha é digitada no prompt protegido do age e deve ser guardada separadamente do arquivo.

```powershell
pnpm backup:export <uuid-da-familia-sintetica> 'C:\Backups\financas.jsonl.gz.age'
```

Confira a origem e a família que aparecem no terminal. A captura começa depois da confirmação da senha. Use um diretório privado, fora do repositório, em um sistema de arquivos que permita publicação atômica por hard link. Escolha um nome livre e mantenha uma cópia cifrada fora do serviço que hospeda o banco. Faça backup ao concluir um fechamento mensal e antes de aplicar migrações que alterem dados.

A captura mantém o domínio e os metadados do Storage estáveis por uma transação de até cinco minutos. As mutações retomam quando a transação termina. Se houver sincronização em andamento ou o banco estiver ocupado, espere a execução terminar e tente novamente. Eventos novos continuam enfileirados durante a captura. [Travas do PostgreSQL 17](https://www.postgresql.org/docs/17/explicit-locking.html)

O manifesto reúne versão, migração, contagens, totais em centavos, relações de integrantes e SHA-256. O pacote inclui origens financeiras, histórico, fechamentos e bytes dos comprovantes ativos. Metadados de anexos pendentes ou com remoção registrada são preservados. A chave de identificação de contrapartes permanece dentro do pacote cifrado. Sessões, senhas, fatores, Client Secrets, chaves de download e leases da sincronização ficam fora do pacote.

### Preparar o destino isolado

1. Em outro diretório local, copie apenas supabase/config.toml e supabase/migrations do mesmo commit. Use project_id iniciado por smart-finance-restore-, sem vínculo remoto. Em db.seed, defina enabled como false. Não copie supabase/seed.sql ou .env.local.
2. Configure API 55321, banco 55322, shadow 55320, Studio 55323 e SMTP local 55324. Use um origin de teste distinto se for abrir um aplicativo contra esse banco. Inicie com pnpm exec supabase start --workdir <diretório-do-destino>. Evite registrar a saída de credenciais locais.
3. Execute o comando abaixo em terminal interativo. Confira projeto, família e versão antes de confirmar. O comando exige o destino Supabase isolado com a migração do arquivo e as tabelas de domínio vazias.

```powershell
pnpm backup:restore:local 'C:\Backups\financas.jsonl.gz.age' 'C:\Backups\ct43-local'
```

A restauração decifra todo o arquivo e verifica a integridade do manifesto, os centavos, o esquema e os hashes antes de gravar o domínio. Depois remapeia as identidades de teste, conserva IDs financeiros, verifica novamente cada comprovante no Storage e confirma a transação. Conexões restauradas ficam pausadas e o histórico continua disponível sem Pluggy. Para um novo teste, use outra stack vazia. Se a mesma tentativa for interrompida após um upload, o script reaproveita apenas o objeto cujo caminho e SHA-256 correspondam ao pacote.

O cancelamento normal encerra a captura ou restauração e remove os temporários. Em encerramento forçado ou queda do computador, confira o diretório privado de temporários antes de entregar ou compartilhar a máquina. Backups cifrados intactos já publicados permanecem utilizáveis. A rotina manual cobre somente alterações presentes no último arquivo verificado.

Para parar somente o destino e conservar seu estado, use pnpm exec supabase stop --project-id <projeto-do-destino> --workdir <diretório-do-destino>. Origem, contas pessoais e ambientes remotos ficam fora desse procedimento.

## US-11-03 — privacidade e limites da exportação

Cada integrante tem orçamento persistido no PostgreSQL por hora UTC para consultas do CSV. O limite por integrante é de 2.400 páginas e 24 verificações completas da seleção. Uma exportação paginada usa uma verificação no início e outra no fim. A cota é reservada antes da leitura e permanece debitada se a solicitação for cancelada. Quando o orçamento se esgota, a API retorna 429 e informa o prazo em Retry-After. O aplicativo mantém os filtros e só oferece o CSV depois de verificar todas as linhas e a assinatura da seleção. [RFC 6585](https://www.rfc-editor.org/rfc/rfc6585.html#section-4) · [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html#name-retry-after)

O download de comprovante usa uma solicitação POST de mesma origem, com MFA, aceite vigente e conferência da família e do objeto. A autorização de curta validade é assinada e conferida no servidor. O navegador recebe um arquivo privado sem credencial no endereço. Downloads são gravados somente quando iniciados pelo usuário. Mantenha seus arquivos e backups fora de pastas compartilhadas.

Para portabilidade, selecione os CSVs necessários em Relatórios e use o backup cifrado para preservar vínculos e comprovantes. Confira o pacote antes de excluir dados por decisão do casal. Para revogar acesso, siga o procedimento de identidade deste guia. A allowlist local controla consultas mesmo quando uma sessão emitida ainda aguarda expiração. O consentimento de cada conexão segue sua jornada no provedor.

A matriz da Sprint 11 usa os controles aplicáveis de identidade, autorização, armazenamento, cache e registro do ASVS em uma stack sintética. As provas externas de OAuth, TLS do ambiente publicado e fluxo de contas pessoais seguem as fases previstas no PRD. [OWASP ASVS 5.0.0](https://asvs.owasp.org/)

## US-11-04 — laboratório de desempenho

1. Copie `supabase/config.toml`, `supabase/migrations` e `supabase/seed.sql` para outro diretório local. Na cópia, use `project_id = "smart-finance-performance-rfc"` e portas 55320–55324 no lugar de 54320–54324. Inicie essa stack com `pnpm exec supabase start --workdir <diretório-do-laboratório>`.
2. Confira o nome do container e a API local em 127.0.0.1:55321. O comando abaixo gera dados sintéticos para março e abril de 2049. Execute exclusivamente nesse laboratório.

```powershell
Get-Content -Raw tests/fixtures/performance.sql | docker exec -i supabase_db_smart-finance-performance-rfc psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres
```

3. No mesmo terminal, configure a API e as chaves locais do laboratório, sem imprimir credenciais nem gravá-las no repositório. Use `APP_ENV=test`, `PLUGGY_MODE=mock` e `SMART_FINANCE_PERFORMANCE_LAB=1`. A porta 3000 deve estar livre.

```powershell
pnpm build
pnpm exec playwright test -c playwright.performance.config.ts
```

O Playwright inicia o servidor da build otimizada e verifica paginação, filtros, teclado, contraste automatizado e a resposta privada em mobile e desktop. Compare os resultados pré e pós-ajuste com a mesma massa e as mesmas condições. LCP, INP e CLS registrados aqui são amostras locais em Chromium. [Core Web Vitals](https://web.dev/articles/vitals)

Ao terminar, pare somente o laboratório com `pnpm exec supabase stop --project-id smart-finance-performance-rfc --workdir <diretório-do-laboratório>` para conservar os dados de teste.
