# Finanças do Casal

Aplicação privada de orçamento doméstico, conforme [PRD_FINANCAS_DO_CASAL.md](PRD_FINANCAS_DO_CASAL.md). Fundação local e identidade em desenvolvimento, com dados exclusivamente sintéticos.

## Iniciar localmente

Requisitos: pnpm 10, Git e Docker Desktop com containers Linux. O projeto seleciona automaticamente Node 24.22.2 e pnpm 10.34.9; a primeira instalação precisa de rede. Não é necessário mudar o Node global nem cadastrar serviços cloud.

```powershell
pnpm install --frozen-lockfile
pnpm node --version
pnpm db:start
pnpm dev
```

Aplicação: http://127.0.0.1:3000. Supabase Studio: http://127.0.0.1:54323. `db:start` cria `.env.local` somente se ausente, usando chaves da stack local; não imprime valores. Dados sintéticos e Pluggy `mock` são o padrão. Nenhuma conta pessoal é conectada.

## Validar

```powershell
pnpm exec playwright install chromium
pnpm verify
```

`verify` interrompe na primeira falha e executa ambiente, lint, formato, tipos, bootstrap, cobertura de unidade/integração, pgTAP, build, prova de privacidade dos artefatos de autenticação, E2E/axe em Chromium e inspeção dos bundles/auditoria de dependências. A prova `test:artifacts` provoca uma falha controlada esperada com canário sintético e só aprova se nenhum segredo/JWT/mídia for retido. Requer Docker/stack local ativos. Não faz deploy, migração remota nem consulta à Pluggy. No CI Linux, instalar Chromium com `--with-deps`. Firefox e WebKit ficam fora da matriz obrigatória; reavaliar somente diante de necessidade concreta de compatibilidade.

Playwright inicia a build otimizada com `pnpm start` e dados sintéticos; não reaproveita um servidor da porta 3000. Encerrar o dev deste projeto antes de `verify`. Para executar `test:e2e`, `test:a11y` ou `test:artifacts` avulsos, rodar `pnpm build` primeiro. `pnpm dev` permanece para desenvolvimento interativo. Os limites e cenários de teste são os mesmos no ambiente local e no CI.

Nesta fase, o gate é local. No GitHub, **Actions → Qualidade → Run workflow** executa a mesma suíte sob demanda. Os gatilhos automáticos ficam reservados para a etapa final.

Também disponíveis: `test:unit`, `test:integration`, `test:coverage`, `test:db`, `test:e2e`, `test:a11y`, `test:security`, `test:bootstrap`, `env:check`, `lint`, `format:check`, `typecheck`, `build`, `db:types` e `db:reset:local`. O reset apaga exclusivamente dados sintéticos da stack local e os recria; os guards rejeitam argumentos/referências/hosts remotos. Não usar diretamente a CLI para contornar os guards.

Fixtures E01–E06 e famílias de teste estão em `tests/fixtures`. O seed contém três identidades fictícias, duas famílias e uma allowlist privada. O aplicativo oferece Google OAuth e TOTP; o runner autentica fixtures locais sem depender do Google real. Preparação administrativa, limites e recuperação estão em [operação](docs/OPERACAO.md). Não há formulário público de senha nem bypass de MFA na aplicação. Pluggy continua em mock.

## Continuidade

[Progresso](docs/PROGRESSO.md), [validações](docs/VALIDACAO.md), [operação](docs/OPERACAO.md), [decisões e limitações](docs/DECISOES.md). Commits seguem tipo convencional, descrição em português e ID da história; branches usam `codex/`.
