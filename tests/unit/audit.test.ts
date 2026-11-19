import { expect, it } from 'vitest';
import { existsSync } from 'node:fs';
it('US-05-04: histórico reconhece distinção, mesclagem e desfazimento de identidades', async () => {
  const { auditQuery, auditLabel } = await import('@/domain/audit');
  for (const action of [
    'transaction.merge',
    'transaction.duplicate_distinct',
    'transaction.merge_reverse',
  ]) {
    expect(auditQuery({ tipo: action }).action).toBe(action);
    expect(auditLabel(action)).not.toBe('Alteração registrada');
  }
});
it('US-05-03: histórico reconhece identificar e desfazer vínculo bilateral', async () => {
  const { auditQuery, auditLabel } = await import('@/domain/audit');
  for (const action of ['transfer.save', 'transfer.reverse']) {
    expect(auditQuery({ tipo: action }).action).toBe(action);
    expect(auditLabel(action)).not.toBe('Alteração registrada');
  }
});
it('US-05-02: histórico reconhece salvar, ativar, aplicar e desfazer regras', async () => {
  const { auditQuery, auditLabel } = await import('@/domain/audit');
  for (const action of [
    'classification_rule.save',
    'classification_rule.active',
    'classification_rule.apply',
    'classification_rule.undo',
  ]) {
    expect(auditQuery({ tipo: action }).action).toBe(action);
    expect(auditLabel(action)).not.toBe('Alteração registrada');
  }
});
it('US-05-01: rótulo de auditoria compartilhado resolve ações conhecidas e protege fallback', async () => {
  const { auditLabel } = await import('@/domain/audit');
  expect(auditLabel('transaction.classify')).toBe('Lançamento classificado');
  for (const action of ['ação desconhecida', '__proto__', 'constructor'])
    expect(auditLabel(action)).toBe('Alteração registrada');
});

it('US-05-01: histórico reconhece classificação e preserva filtros', async () => {
  const { auditQuery, auditHref, auditActions } = await import('@/domain/audit');
  expect(auditQuery({ tipo: 'transaction.classify' }).action).toBe('transaction.classify');
  expect(auditActions['transaction.classify']).toBe('Lançamento classificado');
  expect(auditHref(auditQuery({ tipo: 'transaction.classify', ocultar: '1' }), 2)).toContain(
    'ocultar=1&tipo=transaction.classify',
  );
});

it('US-03-05: histórico filtra proposta, aceite e reversão do saldo inicial', async () => {
  const { auditQuery } = await import('@/domain/audit');
  for (const action of ['opening.propose', 'opening.accept', 'opening.reverse'])
    expect(auditQuery({ tipo: action }).action).toBe(action);
});

it('US-03-05: histórico filtra pagamentos e suas reversões', async () => {
  const { auditQuery } = await import('@/domain/audit');
  for (const action of ['payment.record', 'payment.reverse'])
    expect(auditQuery({ tipo: action }).action).toBe(action);
});

it('US-03-04: histórico reconhece cadastros, arquivamento e lançamento manual', async () => {
  const { auditQuery } = await import('@/domain/audit');
  for (const action of [
    'account.create',
    'category.create',
    'category.archive',
    'transaction.manual',
  ])
    expect(auditQuery({ tipo: action }).action).toBe(action);
  expect(auditQuery({ tipo: '__proto__' }).action).toBe('');
});

it('US-02-03: query é limitada; links preservam filtros e rejeitam retorno externo', async () => {
  expect(existsSync('src/domain/audit.ts')).toBe(true);
  const { auditQuery, auditHref, auditReturn } = await import('@/domain/audit');
  const query = auditQuery({
    pagina: '2',
    tipo: 'household.rename',
    ordem: 'asc',
    periodo: '2026-11',
    perspectiva: 'b',
    ocultar: '1',
    segredo: 'ignorar',
  });
  expect(query.page).toBe(2);
  expect(query.action).toBe('household.rename');
  expect(query.ascending).toBe(true);
  expect(auditHref(query, 3)).toBe(
    '/app/configuracoes?periodo=2026-11&perspectiva=b&ocultar=1&tipo=household.rename&ordem=asc&pagina=3',
  );
  expect(auditReturn(auditHref(query, 2))).toBe(auditHref(query, 2));
  for (const value of ['https://evil.test', '//evil.test', '/login', '/app/configuracoes/../login'])
    expect(auditReturn(value)).toBe('/app/configuracoes');
  expect(
    auditQuery({
      pagina: '-1',
      tipo: ['household.rename'],
      ordem: 'DROP',
      periodo: '2026-99',
      perspectiva: 'x',
      ocultar: '0',
    }),
  ).toMatchObject({ page: 1, action: '', ascending: false, shell: '' });
  expect(auditQuery({ pagina: '1000001' }).page).toBe(1);
  expect(auditQuery({}).page).toBe(1);
});

it('US-03-03: compras e histórico compartilham somente filtros globais permitidos', async () => {
  const { shellQuery } = await import('@/domain/navigation');
  const { auditQuery } = await import('@/domain/audit');
  expect(
    shellQuery({
      periodo: '2039-01',
      perspectiva: 'b',
      ocultar: '1',
      pagina: '99',
      segredo: 'ignorar',
    }),
  ).toBe('periodo=2039-01&perspectiva=b&ocultar=1');
  expect(auditQuery({ tipo: 'commitment.create' }).action).toBe('commitment.create');
});

it('US-04-01: histórico filtra configuração de conexão e correspondência de conta', async () => {
  const { auditQuery } = await import('@/domain/audit');
  for (const action of ['connection.register', 'connection.alias', 'connection.import'])
    expect(auditQuery({ tipo: action }).action).toBe(action);
});

it('US-04-03: histórico filtra reconexão preservando paginação e privacidade', async () => {
  const { auditQuery, auditHref } = await import('@/domain/audit');
  const query = auditQuery({ tipo: 'connection.reconnect', ocultar: '1' });
  expect(query.action).toBe('connection.reconnect');
  expect(auditHref(query, 2)).toContain('ocultar=1&tipo=connection.reconnect');
});

it('US-04-05: histórico reconhece pausa, verificação e retomada sem perder privacidade', async () => {
  const { auditQuery, auditHref } = await import('@/domain/audit');
  for (const action of ['connection.pause', 'connection.verify', 'connection.resume']) {
    const query = auditQuery({ tipo: action, ocultar: '1' });
    expect(query.action).toBe(action);
    expect(auditHref(query, 2)).toContain(`ocultar=1&tipo=${action}`);
  }
});

it('US-04-06: histórico filtra importação e desfazimento de arquivo', async () => {
  const { auditQuery } = await import('@/domain/audit');
  for (const action of ['import.file', 'undo.file'])
    expect(auditQuery({ tipo: action }).action).toBe(action);
});
it('US-06-02: histórico de parcelas encontra o registro da contratação', async () => {
  const { auditHref, auditQuery, auditLabel } = await import('@/domain/audit');
  const query = auditQuery({ tipo: 'card_purchase.create', ocultar: '1' });
  expect(auditHref(query, 1)).toContain('ocultar=1&tipo=card_purchase.create');
  expect(auditLabel(query.action)).toBe('Parcelamento registrado');
});

it('US-07-01: histórico identifica cadastro e cobrança pontual', async () => {
  const { auditLabel, auditQuery } = await import('@/domain/audit');
  expect(auditQuery({ tipo: 'recurrence.create' }).action).toBe('recurrence.create');
  expect(auditQuery({ tipo: 'recurrence.charge' }).action).toBe('recurrence.charge');
  expect(auditLabel('recurrence.charge')).toBe('Cobrança recorrente registrada');
});

it('US-07-02: histórico permite filtrar revisões de vencimento, rateio e valor', async () => {
  const { auditLabel, auditQuery } = await import('@/domain/audit');
  expect(auditLabel(auditQuery({ tipo: 'recurrence.revise' }).action)).toBe('Recorrência revisada');
});

it('US-07-03: histórico identifica pagamento informado antes da conciliação', async () => {
  const { auditLabel, auditQuery } = await import('@/domain/audit');
  const query = auditQuery({ tipo: 'recurrence.payment_report' });
  expect(auditLabel(query.action)).toBe('Pagamento informado para conciliação');
});

it('US-07-04: histórico distingue limite mensal de receita prevista', async () => {
  const { auditLabel, auditQuery } = await import('@/domain/audit');
  expect(auditLabel(auditQuery({ tipo: 'monthly_plan.limit' }).action)).toBe(
    'Limite mensal registrado',
  );
  expect(auditLabel(auditQuery({ tipo: 'monthly_plan.expected_income' }).action)).toBe(
    'Receita prevista registrada',
  );
});

it('US-08-01: filtra a aprovação de evidência sem rotular como pagamento', async () => {
  const { auditLabel, auditQuery } = await import('@/domain/audit');
  const query = auditQuery({ tipo: 'reconciliation.evidence_approve' });
  expect(auditLabel(query.action)).toBe('Evidência de conciliação aprovada');
});

it('US-08-02: registra a confirmação da conciliação separada da evidência', async () => {
  const { auditLabel, auditQuery } = await import('@/domain/audit');
  expect(auditLabel(auditQuery({ tipo: 'reconciliation.record' }).action)).toBe(
    'Conciliação bancária registrada',
  );
});

it('US-08-03: histórico localiza revisão da diferença separadamente da baixa', async () => {
  const { auditLabel, auditQuery } = await import('@/domain/audit');
  const query = auditQuery({ tipo: 'reconciliation.explain', ocultar: '1' });
  expect(auditLabel(query.action)).toBe('Explicação de conciliação registrada');
  expect(query.shell).toBe('ocultar=1');
});

it('US-08-04: histórico diferencia o anexo confirmado da solicitação de remoção', async () => {
  const { auditLabel, auditQuery } = await import('@/domain/audit');
  expect(auditLabel(auditQuery({ tipo: 'evidence.confirm' }).action)).toBe('Comprovante anexado');
  expect(auditLabel(auditQuery({ tipo: 'evidence.delete' }).action)).toBe(
    'Remoção de comprovante solicitada',
  );
});

it('US-08-05: histórico filtra a reversão de conciliação e mantém valores ocultos', async () => {
  const { auditHref, auditLabel, auditQuery } = await import('@/domain/audit');
  const query = auditQuery({ tipo: 'reconciliation.reverse', ocultar: '1' });
  expect(auditLabel(query.action)).toBe('Conciliação bancária revertida');
  expect(auditHref(query, 1)).toContain('ocultar=1&tipo=reconciliation.reverse');
});

it('US-09-01: histórico distingue empréstimo registrado das rendas confirmadas', async () => {
  const { auditHref, auditLabel, auditQuery } = await import('@/domain/audit');
  const query = auditQuery({ tipo: 'cash_loan.create', ocultar: '1' });
  expect(auditLabel(query.action)).toBe('Empréstimo registrado');
  expect(auditHref(query, 1)).toContain('ocultar=1&tipo=cash_loan.create');
});

it('US-09-02: histórico distingue a compra no cartão de terceiro do empréstimo em dinheiro', async () => {
  const { auditHref, auditLabel, auditQuery } = await import('@/domain/audit');
  const query = auditQuery({ tipo: 'third_party_card.create', ocultar: '1' });
  expect(auditLabel(query.action)).toBe('Compra em cartão de terceiro registrada');
  expect(auditHref(query, 1)).toContain('ocultar=1&tipo=third_party_card.create');
});

it('US-09-03: histórico distingue confirmação e reversão em espécie', async () => {
  const { auditLabel, auditQuery } = await import('@/domain/audit');
  expect(auditLabel(auditQuery({ tipo: 'reconciliation.cash_record' }).action)).toBe(
    'Conciliação em espécie registrada',
  );
  expect(auditLabel(auditQuery({ tipo: 'reconciliation.cash_reverse' }).action)).toBe(
    'Conciliação em espécie revertida',
  );
});

it('US-09-04: distingue as decisões do acordo e só volta ao histórico autorizado', async () => {
  const { auditLabel, auditQuery, auditReturn } = await import('@/domain/audit');
  for (const [action, label] of [
    ['debt.renegotiate', 'Acordo renegociado'],
    ['debt.forgive', 'Dívida perdoada'],
    ['debt.cancel', 'Dívida cancelada'],
  ])
    expect(auditLabel(auditQuery({ tipo: action }).action)).toBe(label);
  const path = '/app/compromissos/terceiros/acordos/11111111-1111-4111-8111-111111111111';
  expect(auditReturn(path + '?periodo=2055-05&ocultar=1&pagina=3&destino=outro')).toBe(
    path + '?periodo=2055-05&ocultar=1&pagina=3',
  );
  expect(auditReturn(path + '/../../nova?periodo=2055-05')).toBe('/app/configuracoes');
});

it('US-09-05: histórico distingue vínculo, retirada e confirmação da origem própria', async () => {
  const { auditLabel, auditQuery } = await import('@/domain/audit');
  for (const [action, label] of [
    ['funding.link', 'Origem financiada vinculada'],
    ['funding.clear', 'Vínculo de financiamento retirado'],
    ['funding.own_funds', 'Recursos próprios confirmados'],
  ])
    expect(auditLabel(auditQuery({ tipo: action }).action)).toBe(label);
});

it('US-10-02: histórico permite filtrar confirmação e reversão de reembolso', async () => {
  const { auditLabel, auditQuery } = await import('@/domain/audit');
  for (const [action, label] of [
    ['reimbursement.record', 'Reembolso do casal confirmado'],
    ['reimbursement.reverse', 'Reembolso do casal revertido'],
  ])
    expect(auditLabel(auditQuery({ tipo: action }).action)).toBe(label);
});

it('US-10-03: histórico distingue fechamento e reabertura e volta ao mês selecionado', async () => {
  const { auditLabel, auditQuery, auditReturn } = await import('@/domain/audit');
  expect(auditLabel(auditQuery({ tipo: 'period.close' }).action)).toBe('Competência fechada');
  expect(auditLabel(auditQuery({ tipo: 'period.reopen' }).action)).toBe('Competência reaberta');
  const path = '/app/acerto/fechamento';
  expect(auditReturn(path + '?periodo=2055-05&ocultar=1&destino=outro')).toBe(
    path + '?periodo=2055-05&ocultar=1',
  );
  expect(auditReturn(path + '/../pagamentos')).toBe('/app/configuracoes');
});
