# Operação local

## Iniciar e conferir

Com Docker Desktop em execução, usar os comandos do README. `pnpm db:start` inicia/reutiliza somente a stack `smart-finance`, sem apagar dados, e cria `.env.local` caso ausente. Não é necessário fazer login na plataforma Supabase. Aplicação em 127.0.0.1:3000 e Studio em 127.0.0.1:54323.

Node é selecionado por projeto; `pnpm node --version` deve mostrar 24.22.2. Usar sempre comandos pnpm aqui. O Node global pode continuar em outra versão.

## Banco e segurança

- `pnpm db:reset:local` apaga/recria apenas o banco sintético desta stack. Confirmar o contexto antes de executar. Guards recusam preview/produção, DATABASE_URL remota, porta/banco diferentes, referência remota e argumentos extras.
- `pnpm db:types` gera tipos locais; `pnpm test:db` executa pgTAP e reverte as alterações dos testes. O schema público permanece vazio até a Sprint 01.
- Não executar prune global, `down -v`, scripts de outros projetos ou CLI com --remote. Não conectar este diretório a projeto remoto nesta fase.
- Para parar a stack sem apagar volumes: `pnpm exec supabase stop` neste diretório. Não passar --no-backup. Fechar o dev server com Ctrl+C.
- `.env.local` não é versionado nem incluído em artefatos. Seu conteúdo nesta sprint é exclusivamente local; não reutilizar essas chaves em produção. Guardar futuros segredos sandbox localmente, sem enviar na conversa.
- Configuração local sem signup público, Google real, OpenAI, Analytics, Edge Runtime, Realtime ou vector. Identidades A/B/externa são fictícias; não há login financeiro no app ainda.

## Validação e problemas

Executar `pnpm verify` com a stack ativa. Falha interrompe as etapas seguintes. Em erro, preservar saída sem segredos, corrigir a causa e repetir os checks afetados. Uma falha CI gera somente relatórios sintéticos com retenção de três dias.

Scripts recusam remote antes de executar a CLI. Se `.env.local` já existir com configuração incompatível, corrigir seus nomes/ambiente local sem imprimir valores. Não sobrescrever um arquivo existente automaticamente.

## Etapas futuras

GS depende de aplicação de desenvolvimento Pluggy e smoke externo; essa falta não bloqueia a fundação. G1/G2 e produção não foram autorizados. Backup cifrado, restauração, OAuth e webhooks externos serão implementados nas histórias próprias; não declarar operação de produção pronta.
