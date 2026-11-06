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

Aceite manual da Sprint 02: usar a janela Chromium de teste já autenticada com a fixture B sintética. Ativar Narrador (Win+Ctrl+Enter) ou NVDA; navegar com Tab/Shift+Tab pelos links, filtros, seleção, paginação e detalhe em /app/configuracoes. Em /onboarding, revisar desde o perfil, conferir rótulos e erro com renda 12,345, corrigir o valor/competência e abrir Revisar preparação; verificar anúncio de título/resumo/botões e Escape retornando ao gatilho. Relatar leitor/versão, fluxo percorrido, resultado e qualquer rótulo/foco sem anúncio. Não clicar em Entrar com Google para usar uma conta pessoal se a sessão expirar: solicitar renovação da fixture. Não rodar E2E/verify nem limpar fatores durante o handoff. Depois do relato, registrar evidência e retomar a revisão Astra antes de PR/merge.

PWA: Chrome/Edge oferecem instalação pelo menu do navegador; Safari em iPhone/iPad usa Compartilhar → Adicionar à Tela de Início. No ambiente local, manter o servidor em 127.0.0.1:3000 disponível. A instalação não disponibiliza finanças sem rede. O worker guarda somente offline-v1.html e ícones finance-v1; trocar os nomes/versionamento ao alterar esses recursos e atualizar a allowlist. Nunca adicionar rotas /app, /auth, /api, RSC, anexos ou respostas autenticadas ao cache. Logout limpa storage/cache da origem, e o próximo acesso pode recriar somente o cache público. Se o navegador bloquear service worker, o acesso online continua disponível e a interface informa a indisponibilidade da instalação offline.

GS depende de aplicação de desenvolvimento Pluggy e smoke externo; essa falta não bloqueia a fundação. G1/G2 e produção não foram autorizados. Backup cifrado, restauração, OAuth e webhooks externos serão implementados nas histórias próprias; não declarar operação de produção pronta.
