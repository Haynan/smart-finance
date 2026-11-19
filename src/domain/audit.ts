import { shellQuery } from './navigation';
type Search = Record<string, string | string[] | undefined>;
export const auditActions: Readonly<Record<string, string>> = {
  'household.rename': 'Nome da família',
  'sharing.accept': 'Aceite de compartilhamento',
  'income.confirm': 'Renda confirmada',
  'commitment.create': 'Compra registrada',
  'cash_loan.create': 'Empréstimo registrado',
  'third_party_card.create': 'Compra em cartão de terceiro registrada',
  'debt.renegotiate': 'Acordo renegociado',
  'debt.forgive': 'Dívida perdoada',
  'debt.cancel': 'Dívida cancelada',
  'funding.link': 'Origem financiada vinculada',
  'funding.clear': 'Vínculo de financiamento retirado',
  'funding.own_funds': 'Recursos próprios confirmados',
  'recurrence.create': 'Recorrência cadastrada',
  'recurrence.charge': 'Cobrança recorrente registrada',
  'recurrence.revise': 'Recorrência revisada',
  'recurrence.payment_report': 'Pagamento informado para conciliação',
  'monthly_plan.limit': 'Limite mensal registrado',
  'monthly_plan.expected_income': 'Receita prevista registrada',
  'card_purchase.create': 'Parcelamento registrado',
  'card_purchase.match': 'Parcela vinculada',
  'card_purchase.release': 'Referência de parcela liberada',
  'card_bill_payment.record': 'Pagamento de fatura registrado',
  'card_bill_payment.review_pending': 'Pendência de pagamento revisada',
  'card_bill_adjustment.refund': 'Estorno do cartão registrado',
  'card_bill_adjustment.fee': 'Encargo da fatura registrado',
  'card_bill_adjustment.carry': 'Saldo anterior referenciado',
  'account.create': 'Conta manual criada',
  'category.create': 'Categoria criada',
  'category.archive': 'Categoria arquivada / reativada',
  'transaction.manual': 'Movimento manual registrado',
  'transaction.classify': 'Lançamento classificado',
  'transaction.merge': 'Identidades de movimentos mescladas',
  'transaction.duplicate_distinct': 'Movimentos confirmados como distintos',
  'transaction.merge_reverse': 'Mesclagem de identidades desfeita',
  'transfer.save': 'Vínculo entre movimentos identificado',
  'transfer.reverse': 'Vínculo entre movimentos desfeito',
  'reimbursement.record': 'Reembolso do casal confirmado',
  'reimbursement.reverse': 'Reembolso do casal revertido',
  'period.close': 'Competência fechada',
  'operation.plan': 'Conferência manual de plano',
  'period.reopen': 'Competência reaberta',
  'classification_rule.save': 'Regra de classificação salva',
  'classification_rule.active': 'Regra de classificação ativada / desligada',
  'classification_rule.apply': 'Regra aplicada a lançamentos selecionados',
  'classification_rule.undo': 'Classificação por regra desfeita',
  'payment.record': 'Pagamento registrado',
  'payment.reverse': 'Pagamento revertido',
  'reconciliation.evidence_approve': 'Evidência de conciliação aprovada',
  'reconciliation.record': 'Conciliação bancária registrada',
  'reconciliation.explain': 'Explicação de conciliação registrada',
  'reconciliation.reverse': 'Conciliação bancária revertida',
  'reconciliation.cash_record': 'Conciliação em espécie registrada',
  'reconciliation.cash_reverse': 'Conciliação em espécie revertida',
  'evidence.confirm': 'Comprovante anexado',
  'evidence.delete': 'Remoção de comprovante solicitada',
  'opening.propose': 'Saldo inicial proposto',
  'opening.accept': 'Saldo inicial aceito',
  'opening.reverse': 'Saldo inicial revertido',
  'connection.register': 'Conexão bancária vinculada',
  'connection.alias': 'Correspondência de conta configurada',
  'connection.reconnect': 'Conta bancária reconectada',
  'connection.import': 'Lote de dados importado',
  'connection.pause': 'Conexão pausada no aplicativo',
  'connection.verify': 'Autorização da conexão verificada',
  'connection.resume': 'Conexão retomada no aplicativo',
  'import.file': 'Extrato importado de arquivo',
  'undo.file': 'Importação de arquivo desfeita',
};
export function auditLabel(action: string) {
  return Object.hasOwn(auditActions, action) ? auditActions[action] : 'Alteração registrada';
}
export function auditQuery(input: Search) {
  const page =
    typeof input.pagina === 'string' && /^[1-9]\d{0,4}$/.test(input.pagina)
      ? Number(input.pagina)
      : 1;
  const action =
    typeof input.tipo === 'string' && Object.hasOwn(auditActions, input.tipo) ? input.tipo : '';
  return { page, action, ascending: input.ordem === 'asc', shell: shellQuery(input) };
}
export function auditHref(query: ReturnType<typeof auditQuery>, page: number) {
  const search = new URLSearchParams(query.shell);
  if (query.action) search.set('tipo', query.action);
  search.set('ordem', query.ascending ? 'asc' : 'desc');
  search.set('pagina', String(page));
  return `/app/configuracoes?${search}`;
}
export function auditReturn(value: string | string[] | undefined) {
  if (typeof value !== 'string') return '/app/configuracoes';
  const [path, raw] = value.split('?', 2);
  const search = Object.fromEntries(new URLSearchParams(raw));
  if (path === '/app/acerto/fechamento') {
    const query = shellQuery(search);
    return query ? `${path}?${query}` : path;
  }
  if (
    /^\/app\/compromissos\/terceiros\/acordos\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(
      path,
    )
  ) {
    const query = new URLSearchParams(shellQuery(search));
    if (/^[1-9]\d{0,4}$/.test(search.pagina ?? '') && search.pagina !== '1')
      query.set('pagina', search.pagina);
    return query.size ? path + '?' + query : path;
  }
  if (path !== '/app/configuracoes' || raw === undefined) return '/app/configuracoes';
  const query = auditQuery(search);
  return auditHref(query, query.page);
}
