export const MAX_INSTALLMENTS = 1200;
export function assertInstallmentCount(count: number) {
  if (!Number.isInteger(count) || count < 1 || count > MAX_INSTALLMENTS)
    throw new RangeError(`Informe entre 1 e ${MAX_INSTALLMENTS} parcelas.`);
}
