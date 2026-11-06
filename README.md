# Finanças do Casal

Aplicação privada de orçamento doméstico, especificada em [PRD_FINANCAS_DO_CASAL.md](PRD_FINANCAS_DO_CASAL.md). Fase inicial com dados sintéticos, sem contas pessoais e sem publicação.

## Ambiente

Node 24.22.2 é selecionado pelo pnpm neste projeto; a versão global não precisa mudar. Windows/PowerShell e Docker Desktop com containers Linux são suportados. Não é necessário cadastrar Vercel, Supabase remoto, Google OAuth ou Pluggy para iniciar localmente.

```powershell
pnpm node --version
pnpm test:bootstrap
```

Os comandos de instalação, banco, aplicação e validação serão acrescentados conforme o bootstrap for validado. Não copiar credenciais reais para a fase de desenvolvimento.

Progresso: [docs/PROGRESSO.md](docs/PROGRESSO.md). Evidências: [docs/VALIDACAO.md](docs/VALIDACAO.md). Operação: [docs/OPERACAO.md](docs/OPERACAO.md).
