package com.financasdocasal.app.ui.screens.auth

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Login
import androidx.compose.material.icons.outlined.AccountBalanceWallet
import androidx.compose.material.icons.outlined.Fingerprint
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import com.financasdocasal.app.ui.components.StatusChip
import com.financasdocasal.app.ui.components.StatusTone
import com.financasdocasal.app.ui.theme.FinancasColors

@Composable
fun LoginScreen(
    isBackendConfigured: Boolean,
    isLoading: Boolean,
    errorMessage: String?,
    onGoogleSignIn: () -> Unit,
    onEmailSignIn: (String, String) -> Unit,
    onEnterDemoMode: () -> Unit,
) {
    var email by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(FinancasColors.Canvas)
            .systemBarsPadding()
            .imePadding()
            .verticalScroll(rememberScrollState())
            .padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(20.dp, Alignment.CenterVertically),
    ) {
        Spacer(Modifier.height(24.dp))
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(44.dp)
                    .background(FinancasColors.Primary, RoundedCornerShape(12.dp)),
                contentAlignment = Alignment.Center,
            ) {
                Icon(Icons.Outlined.AccountBalanceWallet, contentDescription = null, tint = FinancasColors.OnPrimary)
            }
            Column {
                Text("Finanças do Casal", style = MaterialTheme.typography.headlineSmall)
                Text("Orçamento privado compartilhado", style = MaterialTheme.typography.bodyMedium)
            }
        }

        Card(
            shape = RoundedCornerShape(16.dp),
            colors = CardDefaults.cardColors(containerColor = FinancasColors.Surface1),
            border = BorderStroke(1.dp, FinancasColors.BorderSubtle),
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(20.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                Text("Acesso restrito ao casal", style = MaterialTheme.typography.titleMedium)

                Button(
                    onClick = onGoogleSignIn,
                    enabled = isBackendConfigured && !isLoading,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = FinancasColors.Primary),
                ) {
                    Icon(Icons.AutoMirrored.Outlined.Login, contentDescription = null)
                    Spacer(Modifier.width(8.dp))
                    Text("Entrar com Google (PKCE)")
                }

                HorizontalDivider(color = FinancasColors.BorderSubtle)

                OutlinedTextField(
                    value = email,
                    onValueChange = { email = it },
                    modifier = Modifier.fillMaxWidth(),
                    label = { Text("E-mail autorizado") },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
                )
                OutlinedTextField(
                    value = password,
                    onValueChange = { password = it },
                    modifier = Modifier.fillMaxWidth(),
                    label = { Text("Senha") },
                    singleLine = true,
                    visualTransformation = PasswordVisualTransformation(),
                )

                if (!errorMessage.isNullOrBlank()) {
                    Text(errorMessage, color = FinancasColors.Danger, style = MaterialTheme.typography.bodyMedium)
                }

                OutlinedButton(
                    onClick = { onEmailSignIn(email, password) },
                    enabled = isBackendConfigured && !isLoading && email.isNotBlank() && password.isNotBlank(),
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp),
                ) {
                    Text(if (isLoading) "Entrando..." else "Entrar com e-mail")
                }

                if (!isBackendConfigured) {
                    StatusChip("Supabase não configurado em local.properties", StatusTone.WARNING)
                }
            }
        }

        Card(
            shape = RoundedCornerShape(14.dp),
            colors = CardDefaults.cardColors(containerColor = FinancasColors.Surface2),
            border = BorderStroke(1.dp, FinancasColors.BorderSubtle),
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text("Explorar sem servidor", style = MaterialTheme.typography.titleSmall)
                Text(
                    "Abre todas as telas, gráficos e exemplos normativos E01–E06 em modo somente leitura e prévia.",
                    style = MaterialTheme.typography.bodyMedium,
                )
                OutlinedButton(
                    onClick = onEnterDemoMode,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp),
                ) {
                    Text("Entrar no Modo Demo (E01–E06)")
                }
            }
        }
    }
}

@Composable
fun OnboardingScreen(
    initialHouseholdName: String,
    isLoading: Boolean,
    errorMessage: String?,
    onComplete: (String, Boolean) -> Unit,
    onSignOut: () -> Unit,
) {
    var householdName by remember { mutableStateOf(initialHouseholdName) }
    var accepted by remember { mutableStateOf(false) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(FinancasColors.Canvas)
            .systemBarsPadding()
            .imePadding()
            .verticalScroll(rememberScrollState())
            .padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically),
    ) {
        Text("Configuração inicial do casal", style = MaterialTheme.typography.headlineSmall)
        Text(
            "Ambos os integrantes visualizam os dados adicionados ao orçamento. \"Despesa pessoal\" define responsabilidade financeira, não confidencialidade.",
            style = MaterialTheme.typography.bodyMedium,
        )

        OutlinedTextField(
            value = householdName,
            onValueChange = { householdName = it },
            modifier = Modifier.fillMaxWidth(),
            label = { Text("Nome do espaço familiar") },
            singleLine = true,
        )

        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.fillMaxWidth(),
        ) {
            Checkbox(checked = accepted, onCheckedChange = { accepted = it })
            Text(
                "Aceito a política de visibilidade compartilhada do casal.",
                style = MaterialTheme.typography.bodyMedium,
                color = FinancasColors.TextPrimary,
            )
        }

        if (!errorMessage.isNullOrBlank()) {
            Text(errorMessage, color = FinancasColors.Danger, style = MaterialTheme.typography.bodyMedium)
        }

        Button(
            onClick = { onComplete(householdName, accepted) },
            enabled = !isLoading && accepted && householdName.isNotBlank(),
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 48.dp),
            colors = ButtonDefaults.buttonColors(containerColor = FinancasColors.Primary),
        ) {
            Text(if (isLoading) "Salvando..." else "Concluir onboarding")
        }

        TextButton(onClick = onSignOut, modifier = Modifier.align(Alignment.CenterHorizontally)) {
            Text("Sair", color = FinancasColors.TextSecondary)
        }
    }
}

@Composable
fun BiometricGateScreen(
    errorMessage: String? = null,
    onRequestUnlock: () -> Unit,
    onSignOut: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(FinancasColors.Canvas)
            .systemBarsPadding()
            .imePadding()
            .padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Icon(Icons.Outlined.Fingerprint, contentDescription = null, tint = FinancasColors.Accent, modifier = Modifier.size(56.dp))
        Text("Sessão protegida", style = MaterialTheme.typography.headlineSmall)
        Text("Confirme sua biometria ou PIN do aparelho para exibir os valores.", style = MaterialTheme.typography.bodyMedium)
        if (!errorMessage.isNullOrBlank()) {
            Text(errorMessage, color = FinancasColors.Danger, style = MaterialTheme.typography.bodyMedium)
        }
        Button(
            onClick = onRequestUnlock,
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 48.dp),
            colors = ButtonDefaults.buttonColors(containerColor = FinancasColors.Primary),
        ) {
            Text("Desbloquear")
        }
        TextButton(onClick = onSignOut) {
            Text("Encerrar sessão", color = FinancasColors.TextSecondary)
        }
    }
}
