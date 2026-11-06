export function safeDestination(value: string | null) {
  if (value === null) return '/app';
  if (!['/app', '/onboarding', '/settings/security'].includes(value)) {
    throw new Error('VALIDATION_ERROR');
  }
  return value;
}

export function assertAccess(
  claims: { sub?: string; aal?: string } | null,
  membership: { user_id: string; active: boolean } | null,
  requireMfa: boolean,
) {
  if (!claims?.sub) throw new Error('AUTH_REQUIRED');
  if (!membership?.active || membership.user_id !== claims.sub) throw new Error('FORBIDDEN');
  if (requireMfa && claims.aal !== 'aal2') throw new Error('MFA_REQUIRED');
}
