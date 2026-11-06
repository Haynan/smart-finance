export function allocate(total: bigint, weights: readonly [bigint, bigint]): [bigint, bigint] {
  const [a, b] = weights;
  const sum = a + b;
  if (total < 0n || a < 0n || b < 0n || sum === 0n) {
    throw new RangeError('Valor e pesos devem ser não negativos, com soma dos pesos positiva.');
  }
  const shares: [bigint, bigint] = [(total * a) / sum, (total * b) / sum];
  if (shares[0] + shares[1] < total) {
    const winner = (total * a) % sum >= (total * b) % sum ? 0 : 1;
    shares[winner] += 1n;
  }
  return shares;
}
