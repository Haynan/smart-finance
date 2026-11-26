# Skills do desenvolvimento — Finanças do Casal (Android Kotlin)

Reutilizadas diretamente dos plugins/skills instalados no ambiente (sem copiar skills para o repositório):

| Skill / Plugin | Papel neste projeto Android |
|---|---|
| `ponytail:ponytail` (`full`) | Menor solução completa sem *overengineering*: módulo único Gradle, DI manual (`AppContainer`), sem abstrações especulativas. |
| `superpowers:brainstorming` | Alinhamento de arquitetura e especificação (`docs/superpowers/specs/`). |
| `superpowers:writing-plans` | Plano executável por tarefas com interfaces e Review Focus (`docs/superpowers/plans/`). |
| `superpowers:executing-plans` | Execução sequencial na sessão com ledger e revisão independente final da branch. |
| `superpowers:test-driven-development` | Ciclo obrigatório RED → GREEN → REFACTOR em todas as camadas Kotlin/Compose. |
| `superpowers:systematic-debugging` | Diagnóstico de causa raiz em falhas de build, Gradle, Ktor ou testes. |
| `superpowers:verification-before-completion` | Exigir saída real dos comandos (`./gradlew testDebugUnitTest lintDebug assembleDebug assembleRelease`) antes de qualquer afirmação de pronto. |
| `android-cli` | Gestão do Android SDK (`android-cli sdk install/list`), informações de ambiente, emuladores e inspeção de APK/dispositivo. |

> Skills antigas de Web/Next.js/Vercel/Playwright não se aplicam mais após a refatoração para Android Kotlin (26/11/2026).
