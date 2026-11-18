const conclusiveFailures = new Set([
  'VERSION_CONFLICT',
  'VALIDATION_ERROR',
  'PERIOD_CLOSED',
  'ALLOCATION_EXCEEDS_BALANCE',
  'IDEMPOTENCY_CONFLICT',
]);

// Estas escritas financeiras consultam a chave antes de revalidar a carga.
export function isConclusiveWriteFailure(code: string) {
  return conclusiveFailures.has(code);
}
