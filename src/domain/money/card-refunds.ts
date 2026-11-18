import { allocate } from './allocate';
import { MAX_CENTS } from './amount';
import { allocateCumulativeCardDeltas } from './card-payment-allocation';

type Pair = readonly [bigint, bigint];
type ShareTarget = { index: number; capacity: bigint; used: bigint };
const members = [0, 1] as const;

function isPair(value: unknown): value is Pair {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === 'bigint' &&
    typeof value[1] === 'bigint'
  );
}

export function allocateCardRefund(
  amount: bigint,
  components: readonly { original: Pair; reversed: Pair }[],
) {
  if (
    typeof amount !== 'bigint' ||
    amount <= 0n ||
    amount > MAX_CENTS ||
    !Array.isArray(components as unknown) ||
    components.length < 1 ||
    components.length > 100
  )
    throw new RangeError('Informe o estorno e os componentes originais aprovados.');

  const charges: [ShareTarget[], ShareTarget[]] = [[], []];
  const discounts: [ShareTarget[], ShareTarget[]] = [[], []];
  const net: [bigint, bigint] = [0n, 0n];
  const returned: [bigint, bigint] = [0n, 0n];
  for (const [index, component] of components.entries()) {
    if (!isPair(component?.original) || !isPair(component.reversed))
      throw new RangeError('O estorno exige os shares originais e os já devolvidos.');

    const { original, reversed } = component;
    const cents = original[0] + original[1];
    if (cents === 0n || cents > MAX_CENTS || cents < -MAX_CENTS)
      throw new RangeError('Valor original do componente inválido.');

    const sign = cents > 0n ? 1n : -1n;
    const groups = sign > 0n ? charges : discounts;
    for (const member of members) {
      const capacity = sign * original[member];
      const used = -sign * reversed[member];
      if (capacity < 0n || used < 0n || used > capacity)
        throw new RangeError('O estorno deve respeitar o sinal e o limite do share original.');
      groups[member].push({ index, capacity, used });
      net[member] += original[member];
      returned[member] -= reversed[member];
    }
  }

  const total = net[0] + net[1];
  const previous = returned[0] + returned[1];
  const cumulative = previous + amount;
  if (net[0] < 0n || net[1] < 0n || total > MAX_CENTS || previous < 0n || cumulative > total)
    throw new RangeError('O estorno excede o valor líquido aprovado ou o saldo disponível.');

  const netBefore = allocate(previous, net);
  const netAfter = allocate(cumulative, net);
  // Repor descontos em paralelo ao líquido deixa cada integrante convergir para seus shares exatos.
  const sharesByComponent = components.map((): [bigint, bigint] => [0n, 0n]);
  for (const member of members) {
    const discountCapacity = discounts[member].reduce((sum, target) => sum + target.capacity, 0n);
    const discountUsed = discounts[member].reduce((sum, target) => sum + target.used, 0n);
    if (
      netBefore[member] !== returned[member] ||
      discountUsed !== (previous * discountCapacity) / total
    )
      throw new RangeError('As devoluções anteriores divergem da base aprovada.');

    const discountDelta = (cumulative * discountCapacity) / total - discountUsed;
    const chargeDelta = netAfter[member] - netBefore[member] + discountDelta;
    for (const [targets, delta, sign] of [
      [charges[member], chargeDelta, -1n],
      [discounts[member], discountDelta, 1n],
    ] as const) {
      if (delta === 0n) continue;
      const distributed = allocateCumulativeCardDeltas(delta, targets);
      targets.forEach(({ index }, i) => {
        sharesByComponent[index][member] = sign * distributed[i];
      });
    }
  }

  return {
    shares: [netBefore[0] - netAfter[0], netBefore[1] - netAfter[1]] as [bigint, bigint],
    components: sharesByComponent.map((shares) => ({ cents: shares[0] + shares[1], shares })),
  };
}
