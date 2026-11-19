import type { SettlementBlock } from '@/domain/monthly-settlement';

export function settlementPageNumber(value: unknown) {
  return typeof value === 'string' && /^[1-9]\d{0,4}$/.test(value) ? Number(value) : 1;
}

export function settlementBlock(value: unknown): SettlementBlock {
  if (value === 'previstas') return 'FORECAST';
  if (value === 'provisorias') return 'PROVISIONAL';
  return 'CONFIRMED';
}

export function settlementBasesQuery(block: SettlementBlock, page: number) {
  const blockParam = {
    CONFIRMED: '',
    FORECAST: '&bases=previstas',
    PROVISIONAL: '&bases=provisorias',
  }[block];
  return `${blockParam}${page > 1 ? `&basesPagina=${page}` : ''}`;
}

export function settlementPaymentNavigation(shell: string, search: Record<string, unknown>) {
  const query = `${shell}&pagina=${settlementPageNumber(search.pagina)}`;
  const fromBases = search.origem === 'bases';
  const context = fromBases
    ? settlementBasesQuery(settlementBlock(search.bases), settlementPageNumber(search.basesPagina))
    : '';
  return {
    detailQuery: `${query}${fromBases ? `&origem=bases${context}` : ''}`,
    backHref: `/app/acerto?${query}${context}${fromBases ? '#bases-do-acerto' : ''}`,
  };
}
