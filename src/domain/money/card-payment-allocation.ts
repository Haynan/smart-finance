import { allocate } from './allocate';
import { MAX_CENTS } from './amount';
import { contributionCredits, fundedResponsibility } from './contributions';

type Pair = readonly [bigint, bigint];

function isCents(value: unknown): value is bigint {
  return typeof value === 'bigint' && value >= 0n && value <= MAX_CENTS;
}

function isPair(value: unknown): value is Pair {
  return Array.isArray(value) && value.length === 2 && isCents(value[0]) && isCents(value[1]);
}

function cardPaymentShares(total: bigint, weights: readonly bigint[]): bigint[] {
  const sum = weights.reduce((acc, weight) => acc + weight, 0n);
  let remaining = total;
  const shares = weights.map((weight) => {
    const product = total * weight;
    const share = product / sum;
    remaining -= share;
    return { share, remainder: product % sum };
  });
  if (remaining > 0n) {
    // Stable sort keeps the snapshot order for equal remainders.
    const ranked = [...shares].sort((a, b) =>
      a.remainder > b.remainder ? -1 : a.remainder < b.remainder ? 1 : 0,
    );
    for (const entry of ranked) {
      if (remaining === 0n) break;
      entry.share += 1n;
      remaining -= 1n;
    }
  }
  return shares.map(({ share }) => share);
}

export function allocateCardPayment(
  amount: bigint,
  targets: readonly { capacity: bigint; used: bigint }[],
): bigint[] {
  if (typeof amount === 'bigint' && amount > MAX_CENTS)
    throw new RangeError('Informe o pagamento e a base da fatura.');
  return allocateCumulativeCardDeltas(amount, targets);
}

export function allocateCumulativeCardDeltas(
  amount: bigint,
  targets: readonly { capacity: bigint; used: bigint }[],
): bigint[] {
  if (
    typeof amount !== 'bigint' ||
    amount <= 0n ||
    !Array.isArray(targets as unknown) ||
    !targets.length
  )
    throw new RangeError('Informe o pagamento e a base da fatura.');

  let usedTotal = 0n;
  let available = 0n;
  for (const target of targets) {
    if (!isCents(target?.capacity) || !isCents(target.used) || target.used > target.capacity)
      throw new RangeError('A base de rateio deve respeitar o saldo de cada item da fatura.');
    usedTotal += target.used;
    available += target.capacity - target.used;
  }
  if (amount > available) throw new RangeError('O pagamento excede o saldo da fatura.');

  const cumulative = cardPaymentShares(
    usedTotal + amount,
    targets.map(({ capacity }) => capacity),
  );
  // Hamilton rounds up at most to each capacity because usedTotal + amount <= sum(capacity).
  const deltas = targets.map(({ used }, i) => (cumulative[i] > used ? cumulative[i] - used : 0n));
  const deltaTotal = deltas.reduce((sum, delta) => sum + delta, 0n);
  // Repartir apenas o novo dinheiro quando Hamilton reduz algum alvo acumulado.
  return deltaTotal === amount ? deltas : cardPaymentShares(amount, deltas);
}

export function cardPaymentContributions(
  contributions: Pair,
  responsibility: Pair,
  previouslyApplied?: Pair,
) {
  if (
    !isPair(contributions) ||
    !isPair(responsibility) ||
    (previouslyApplied !== undefined && !isPair(previouslyApplied))
  )
    throw new RangeError('Informe centavos válidos dos dois integrantes.');

  const paid = contributions[0] + contributions[1];
  const funded = responsibility[0] + responsibility[1];
  if (paid === 0n || paid > MAX_CENTS || funded > paid)
    throw new RangeError('A responsabilidade financiada deve respeitar o valor do pagamento.');

  let applied: [bigint, bigint];
  if (previouslyApplied === undefined) {
    applied = allocate(funded, contributions);
  } else {
    const added = fundedResponsibility(
      funded - previouslyApplied[0] - previouslyApplied[1],
      contributions,
      previouslyApplied,
    );
    applied = [previouslyApplied[0] + added[0], previouslyApplied[1] + added[1]];
  }

  const pending: [bigint, bigint] = [contributions[0] - applied[0], contributions[1] - applied[1]];
  return { applied, pending, credits: contributionCredits(applied, responsibility) };
}
