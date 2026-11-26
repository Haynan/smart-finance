# Design System — Finanças do Casal (Android / Jetpack Compose)

## Direção Visual Vigente

Frontend Android moderno e atual para controle financeiro pessoal, construído em **Jetpack Compose + Material 3**, preservando integralmente a identidade **preto e azul** aprovada pelo proprietário (`finance-ai`, com azul substituindo o verde) e a tipografia **Mulish** empacotada localmente.

- **Referência de cores:** tema escuro quase preto (`#0C0A09`) com camadas discretas de elevação (`#121216`, `#18181E`, `#202028`), texto quase branco (`#F2F2F2`) e azul primário (`#2563EB`) / destaque (`#60A5FA`).
- **Ergonomia nativa Android:** navegação e interações pensadas para smartphone (não uma adaptação reduzida de tela desktop), usando `Scaffold`, `NavigationBar` inferior enxuta, `TopAppBar` compacta, `ModalBottomSheet` para prévias/confirmações e formulários rápidos, `FilterChip`, `FloatingActionButton` contextual e `WindowInsets` seguros (barra de status, navegação gestual e teclado IME).
- **Interface intuitiva e enxuta:** reduzir textos repetitivos ou educativos permanentes; ações reconhecíveis usam ícones com `contentDescription` acessível; decisões financeiras mantêm rótulos claros, efeitos visíveis antes de confirmar e estados bloqueantes explícitos.

---

## Tokens de Cor (`ui/theme/Color.kt`)

| Papel | Hex | Token Compose (`FinancasColors`) | Uso |
|---|---|---|---|
| Canvas | `#0C0A09` | `Canvas` / `background` | Fundo principal de todas as telas |
| Superfície 1 | `#121216` | `Surface1` / `surface` | Cards principais, painéis Bento, `TopAppBar`, `NavigationBar` |
| Superfície 2 | `#18181E` | `Surface2` / `surfaceVariant` | Itens de lista elevados, barras de filtro, campos preenchidos |
| Superfície 3 | `#202028` | `Surface3` | Estados pressionados, chips selecionados neutros |
| Sobreposição | `#171717` | `OverlaySurface` | `ModalBottomSheet`, diálogos e menus opacos (sem vazamento visual) |
| Texto principal | `#F2F2F2` | `TextPrimary` / `onBackground` | Títulos, valores monetários, labels principais (contraste ~17,6:1) |
| Texto secundário | `#A1A1AA` | `TextSecondary` / `onSurfaceVariant` | Metadados, subtítulos, datas auxiliares (contraste ~7,7:1) |
| Borda decorativa | `#27272A` | `BorderSubtle` / `outlineVariant` | Divisórias e contornos de cards |
| Borda de controle | `#71717A` | `BorderControl` / `outline` | Inputs, checkboxes, botões secundários (contraste ≥ 3:1) |
| Primária | `#2563EB` | `Primary` / `primary` | CTA principal, indicador ativo, botões de confirmação (texto `#FFFFFF`, contraste ~5,17:1) |
| Destaque / Links | `#60A5FA` | `Accent` / `secondary` | Links, foco, realces de seleção e ícones ativos (contraste ~7,77:1) |
| Seleção fundo | `#172554` | `SelectionContainer` | Fundo de item selecionado (sempre com ícone/marcador adicional) |
| Sucesso | `#22C55E` | `Success` | Confirmado / quitado (sempre com rótulo textual; nunca só cor) |
| Atenção | `#F59E0B` | `Warning` | Pendente de revisão / provisório / cobertura incompleta |
| Erro / Alerta | `#EF4444` | `Danger` | Erro de validação, bloqueio, conflito CAS, encargo evitável |

---

## Tipografia (`ui/theme/Type.kt`)

- **Fonte:** **Mulish** (licença OFL) empacotada em `app/src/main/res/font/mulish_variable.ttf` via `FontFamily` com eixos de peso `400` (Regular), `500` (Medium), `600` (SemiBold) e `700` (Bold) — zero download de fonte em runtime.
- **Escala:**
  - `headlineSmall` (Título de tela): `24.sp` / `32.sp`, Bold (`700`)
  - `titleMedium` (Seções / Cards): `18.sp` / `26.sp`, SemiBold (`600`)
  - `bodyLarge` (Corpo): `16.sp` / `24.sp`, Regular (`400`)
  - `bodyMedium` / `labelLarge` (Auxiliares, chips, botões): mínimo `14.sp` / `20.sp`
  - **Valores monetários (`MoneyText`):** `fontFeatureSettings = "tnum"` (dígitos tabulares), até `28.sp` em cards Bento de resumo, valores integrais em BRL (`R$ 1.234,56`), nunca abreviar centavos nem animar números.

---

## Espaçamento, Alvos e Gramática de Componentes

- **Grid:** múltiplos de `4.dp` (`4 / 8 / 12 / 16 / 24 / 32`). Margem lateral padrão `16.dp`; espaçamento entre seções `16.dp`–`24.dp`.
- **Raios:** cards e sheets `12.dp`–`16.dp`; inputs e chips `8.dp`; CTA principal em pílula (`24.dp`) ou `12.dp`.
- **Alvos de toque:** mínimo `48.dp × 48.dp` em ações interativas (padrão Android Material 3).
- **Navegação em 5 destinos (`NavigationBar`):**
  1. **Início** — 4 indicadores Bento do mês, pendências prioritárias, até 2 gráficos `Canvas` + tabela equivalente com drill-down, FAB `+`.
  2. **Lançamentos** — fila de revisão, chips de filtro, lote com prévia, detalhe, manual, regras, transferências, duplicados e importação OFX/CSV.
  3. **Contas** — contas `BANK`/`CASH`/`CREDIT_CARD`, faturas (composição, quitação, estornos/encargos/saldo carregado) e parcelamentos.
  4. **Compromissos** — Lista/Calendário unificados (default Lista), recorrências, orçamento/projeção, conciliação + diferenças + comprovantes e terceiros (empréstimos/cartões de terceiros/`funding_links`).
  5. **Acerto** — painel bilateral (`E01`), reembolsos, fechamento/reabertura, relatórios completos e exportação CSV.
- **Top Bar global:** seletor compacto de competência (`MMM/AAAA`), botão de **Privacidade** (olho — mascara todo valor como `R$ •••••` sem expor número de dígitos), chip de perspectiva (`Casal / A / B`) e ícone de **Configurações** (rendas, categorias, operação/conexões somente leitura, auditoria, MFA/Biometria/`FLAG_SECURE`, logout).
- **Componentes financeiros obrigatórios (`ui/components/`):**
  - `MoneyText`: formatação BRL integral com `tnum`, `"Não informado"` para `null` (nunca `R$ 0,00`), `"R$ •••••"` no modo privacidade.
  - `MoneyInputField`: teclado numérico que edita diretamente centavos inteiros (`Long`) sem `Double`/`Float`.
  - `AllocationEditor`: suporta os 6 modos (`PERSONAL_A`, `PERSONAL_B`, `INCOME_RATIO`, `HALF`, `CUSTOM_PERCENT`, `CUSTOM_AMOUNT`), impedindo confirmação se a soma diferir em 1 centavo.
  - `ConfirmFinancialSheet`: `ModalBottomSheet` único (nunca modal sobre modal) exibindo resumo do efeito financeiro, campo de justificativa quando exigido, estado `isSubmitting` que previne duplo clique e tratamento de `VERSION_CONFLICT` preservando rascunho.
  - `CategoryBreakdownChart` & `PlannedVsPaidChart`: gráficos nativos em Compose `Canvas` com unidade, período, cores legíveis sobre fundo escuro, tabela equivalente obrigatória logo abaixo e drill-down ao tocar.
  - `StatusChip`: separa visual e textualmente estado bancário (`POSTED`/`PENDING`), revisão, conciliação e pagamento (`REPORTED`/`CONFIRMED`/`REVERSED`).
  - `StateViews`: estados distintos para Carregando, Vazio, Erro, Offline (sem gravação falsa) e Conflito de Versão.
