# Operação local

Somente a stack local `smart-finance`, dados sintéticos e modo Pluggy `mock`. Nenhuma conexão pessoal ou projeto remoto é necessário nesta sprint.

## Runtime

Usar `pnpm` no diretório do projeto: ele seleciona Node 24.22.2 automaticamente. Conferir com `pnpm node --version`. Não alterar o Node global para atender a este projeto.

## Proteção dos dados

- Não executar resets remotos, Docker prune global ou remover volumes de outros projetos.
- Gerar configuração local somente com chaves da stack local; nunca imprimir seus valores em evidências.
- Credenciais futuras do sandbox ficam fora do Git. `.env.example` conterá apenas placeholders.
- GS, login Google e webhooks externos aguardam as histórias correspondentes; produção permanece desativada.

Os procedimentos de inicialização, reset protegido e validação serão registrados após execução real na US-00-03. Exportação/restauração de backup será implementada na história própria, não simulada por um comando que retorna sucesso.
