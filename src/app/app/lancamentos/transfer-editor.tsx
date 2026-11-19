'use client';
import { Icon } from '@/components/ui/icon';
import { Button } from '@/components/ui/button';
import { useContext, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useForm, useWatch, type FieldPath } from 'react-hook-form';
import type { ManualCatalog } from '@/server/manual-catalog';
import {
  transferPayloadSchema,
  transferSearchSchema,
  type TransferLeg,
  type TransferRecord,
  type TransferPayload,
  type TransferPreview,
  type TransferReversalPreview,
  type TransferSearch,
} from '@/domain/transfers';
import { HiddenValues } from '@/components/privacy';
import { useHydrated } from '@/components/use-hydrated';
import { MoneyValue } from '@/components/financial-fields';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { visibilityHref } from '@/domain/navigation';
import { formatCivil } from '@/domain/dates/civil';
import { sourceLabels } from './review-labels';
import { TransferLegSummary, TransferSummary, transferKindLabels } from './transfer-summary';
import {
  previewTransfer,
  saveTransfer,
  searchTransferCandidates,
  reloadTransfer,
  previewTransferReversal,
  reverseTransfer,
} from './transfer-actions';

type Fields = {
  kind: string;
  fromMemberId: string;
  toMemberId: string;
  counterpartPending: boolean;
  reason: string;
};
export function TransferEditor({
  source: initialSource,
  record: initialRecord,
  catalog,
  query,
  canCompleteClosedReimbursement = false,
}: {
  source: TransferLeg;
  record: TransferRecord | null;
  catalog: ManualCatalog;
  query: string;
  canCompleteClosedReimbursement?: boolean;
}) {
  const router = useRouter(),
    hidden = useContext(HiddenValues),
    sending = useRef(false),
    keys = useRef(new Map<string, string>()),
    undoField = useRef<HTMLInputElement>(null);
  const hydrated = useHydrated();
  const [source, setSource] = useState(initialSource),
    [record, setRecord] = useState(initialRecord),
    [selected, setSelected] = useState<TransferLeg | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [conflict, setConflict] = useState(false),
    [epoch, setEpoch] = useState(0),
    [saved, setSaved] = useState(false);
  const [previous, setPrevious] = useState<TransferLeg[] | null>(null),
    [undoReason, setUndoReason] = useState('');
  const [review, setReview] = useState<{
      payload: TransferPayload;
      preview: TransferPreview;
      reason: string;
    } | null>(null),
    [reversal, setReversal] = useState<TransferReversalPreview | null>(null);
  const [filters, setFilters] = useState({ search: '', accountId: '', period: '' });
  const [results, setResults] = useState<{
    rows: TransferLeg[];
    count: number;
    lastPage: number;
    query: TransferSearch;
  } | null>(null);
  const active = record && record.state !== 'REVERSED' ? record : null;
  const form = useForm<Fields>({
    defaultValues: {
      kind: active?.kind ?? '',
      fromMemberId: active?.fromMemberId ?? '',
      toMemberId: active?.toMemberId ?? '',
      counterpartPending: false,
      reason: '',
    },
  });
  const kind = useWatch({ control: form.control, name: 'kind' });
  const pending = useWatch({ control: form.control, name: 'counterpartPending' });
  const unavailableAmount = source.cents === null || source.cents === '0';
  const completingClosedReimbursement =
    source.periodClosed &&
    canCompleteClosedReimbursement &&
    active?.kind === 'COUPLE_SETTLEMENT' &&
    active.state === 'PENDING_COUNTERPART' &&
    active.outgoing?.id === source.id;
  const blocked =
    unavailableAmount ||
    source.importUndoneAt !== null ||
    source.hasObligation ||
    source.hasPayment ||
    (source.periodClosed && !completingClosedReimbursement) ||
    source.needsReview ||
    !!(source.activeTransferId && source.activeTransferId !== active?.id);
  const linked = active?.state === 'LINKED';
  const disabled = !hydrated || busy || saved || blocked || conflict;
  const fieldError = (name: FieldPath<Fields>) =>
    form.getFieldState(name, form.formState).error?.message;
  const register = (name: FieldPath<Fields>) => ({
    ...form.register(name),
    'aria-invalid': !!fieldError(name),
    'aria-describedby': fieldError(name) ? `transfer-error-${name}` : undefined,
  });
  const inline = (name: FieldPath<Fields>) =>
    fieldError(name) && (
      <p role="alert" id={`transfer-error-${name}`}>
        {fieldError(name)}
      </p>
    );
  function invalid(name: FieldPath<Fields>, message: string) {
    form.setError(name, { message });
    form.setFocus(name);
    return false;
  }
  function changed() {
    setReview(null);
    setReversal(null);
    setEpoch((value) => value + 1);
    keys.current.clear();
  }
  async function search(page = 1) {
    if (sending.current || hidden) return;
    form.clearErrors();
    setError('');
    if (!kind) {
      invalid('kind', 'Escolha a finalidade da operação.');
      return;
    }
    const parsed = transferSearchSchema.safeParse(
      page === 1
        ? {
            sourceId: source.id,
            kind,
            search: filters.search,
            accountId: filters.accountId || null,
            period: filters.period ? `${filters.period}-01` : null,
            page,
          }
        : results && { ...results.query, page },
    );
    if (!parsed.success) {
      setError('Confira a busca, a conta e o mês da contraparte.');
      return;
    }
    sending.current = true;
    setBusy(true);
    try {
      const result = await searchTransferCandidates(parsed.data);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      if (result.data.source.version !== source.version) {
        setConflict(true);
        setError('Os dados da origem mudaram. Recarregue mantendo sua edição antes de revisar.');
      }
      setResults({ ...result.data, query: parsed.data });
    } catch {
      setError('Não foi possível consultar contrapartes. Seus campos e seleção foram preservados.');
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  async function preview() {
    if (sending.current || disabled || hidden) return false;
    form.clearErrors();
    setError('');
    const values = form.getValues();
    if (!values.kind) return invalid('kind', 'Escolha a finalidade da operação.');
    if (values.kind === 'COUPLE_SETTLEMENT') {
      if (!values.fromMemberId) return invalid('fromMemberId', 'Informe quem financia o acerto.');
      if (!values.toMemberId) return invalid('toMemberId', 'Informe quem recebe o acerto.');
      if (values.fromMemberId === values.toMemberId)
        return invalid(
          'toMemberId',
          'Escolha integrantes distintos para financiar e receber o acerto.',
        );
    }
    if (!selected && !values.counterpartPending) {
      setError('Selecione uma contraparte ou informe que ainda não a localizou.');
      return false;
    }
    if (values.reason.trim().length < 3)
      return invalid('reason', 'Informe o motivo com pelo menos três caracteres.');
    const legs = [source, selected].filter((leg): leg is TransferLeg => leg !== null);
    const pointer = (direction: 'OUT' | 'IN') => {
      const leg = legs.find((leg) => leg.direction === direction);
      return leg ? { id: leg.id, version: leg.version } : null;
    };
    const payload = transferPayloadSchema.safeParse({
      id: active?.id ?? null,
      kind: values.kind,
      outgoing: pointer('OUT'),
      incoming: pointer('IN'),
      fromMemberId: values.kind === 'COUPLE_SETTLEMENT' ? values.fromMemberId : null,
      toMemberId: values.kind === 'COUPLE_SETTLEMENT' ? values.toMemberId : null,
    });
    if (!payload.success) {
      setError('Confira as pontas e a finalidade escolhidas. Seus campos foram preservados.');
      return false;
    }
    sending.current = true;
    setBusy(true);
    try {
      const result = await previewTransfer(payload.data);
      if (!result.ok) {
        setError(result.message);
        if (result.code === 'VERSION_CONFLICT') setConflict(true);
        return false;
      }
      setReview({ payload: payload.data, preview: result.data, reason: values.reason.trim() });
      return true;
    } catch {
      setError('Não foi possível preparar a prévia. Seus campos e a seleção foram preservados.');
      return false;
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  async function confirm() {
    if (sending.current || !review || disabled || hidden)
      return { ok: false as const, message: 'Revise o vínculo antes de confirmar.' };
    sending.current = true;
    setBusy(true);
    const identity = JSON.stringify(review),
      key = keys.current.get(identity) ?? crypto.randomUUID();
    keys.current.set(identity, key);
    try {
      const result = await saveTransfer({ ...review, version: active?.version ?? 0, key });
      if (!result.ok && result.code === 'VERSION_CONFLICT') setConflict(true);
      if (result.ok) {
        setSaved(true);
        router.push(visibilityHref(`/app/lancamentos/${source.id}?${query}`, hidden));
      }
      return result;
    } catch {
      return {
        ok: false as const,
        message:
          'Resultado não confirmado. Seus campos foram preservados; confira o histórico antes de repetir.',
      };
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  async function reload() {
    if (sending.current || hidden) return;
    sending.current = true;
    setBusy(true);
    setError('');
    changed();
    const legs = [source, selected, active?.outgoing, active?.incoming].filter(
      (leg): leg is TransferLeg => !!leg,
    );
    const ids = [...new Set(legs.map((leg) => leg.id))];
    try {
      const result = await reloadTransfer({ id: active?.id ?? null, transactionIds: ids });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      const nextSource = result.data.legs.find((leg) => leg.id === source.id),
        nextSelected = selected ? result.data.legs.find((leg) => leg.id === selected.id) : null;
      if (!nextSource || (selected && !nextSelected)) {
        setError('Não foi possível recarregar todas as pontas. A seleção anterior foi preservada.');
        return;
      }
      setPrevious(
        legs.filter((leg, index) => legs.findIndex((item) => item.id === leg.id) === index),
      );
      setSource(nextSource);
      if (selected) setSelected(nextSelected ?? null);
      setRecord(result.data.record);
      setConflict(false);
    } catch {
      setError('Não foi possível recarregar. Seus campos e a seleção anterior foram preservados.');
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  async function previewUndo() {
    if (sending.current || !active || hidden) return false;
    setError('');
    if (undoReason.trim().length < 3) {
      setError('Informe motivo com pelo menos três caracteres.');
      undoField.current?.focus();
      return false;
    }
    sending.current = true;
    setBusy(true);
    try {
      const result = await previewTransferReversal({ id: active.id, version: active.version });
      if (!result.ok) {
        setError(result.message);
        if (result.code === 'VERSION_CONFLICT') setConflict(true);
        return false;
      }
      setReversal(result.data);
      return true;
    } catch {
      setError('Não foi possível conferir o desfazimento. Seus campos foram preservados.');
      return false;
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  async function undo() {
    if (sending.current || !active || !reversal || hidden)
      return { ok: false as const, message: 'Revise o desfazimento antes de confirmar.' };
    sending.current = true;
    setBusy(true);
    const identity = JSON.stringify({ reversal, reason: undoReason.trim() }),
      key = keys.current.get(identity) ?? crypto.randomUUID();
    keys.current.set(identity, key);
    try {
      const result = await reverseTransfer({
        id: active.id,
        preview: reversal,
        version: active.version,
        key,
        reason: undoReason.trim(),
      });
      if (!result.ok && result.code === 'VERSION_CONFLICT') setConflict(true);
      if (result.ok) {
        setSaved(true);
        router.push(visibilityHref(`/app/lancamentos/${source.id}?${query}`, hidden));
      }
      return result;
    } catch {
      return {
        ok: false as const,
        message: 'Resultado não confirmado. Confira o histórico antes de repetir o desfazimento.',
      };
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return (
    <section className="section-group stack">
      <h3>{active ? 'Operação já identificada' : 'Identificar operação'}</h3>
      {active && <TransferSummary value={active} catalog={catalog} shell={query} />}
      {hidden && (
        <p role="status">
          Mostre os valores para revisar o vínculo. Seus campos permanecem preservados.
        </p>
      )}
      {blocked && (
        <p role="status">
          {unavailableAmount
            ? 'Vincular requer valor positivo em BRL. O original e a base aprovada permanecem preservados.'
            : 'Esta origem exige revisão, está em período fechado ou tem compra, pagamento ou vínculo incompatível. Novos vínculos estão indisponíveis; o original permanece legível.'}
        </p>
      )}
      {completingClosedReimbursement && !blocked && (
        <p role="status">Vincule a entrada em competência aberta para completar o comprovante.</p>
      )}
      {previous && !hidden && (
        <section className="section-group stack" aria-label="Dados atuais após recarregar">
          <h4>Dados atuais após recarregar</h4>
          <p>Confira a base atual. Finalidade, seleção e motivos digitados foram preservados.</p>
          {[source, selected]
            .filter((leg): leg is TransferLeg => !!leg)
            .map((leg) => (
              <section className="section-group stack" key={leg.id}>
                <p>
                  Versão anterior {previous.find((item) => item.id === leg.id)?.version} · versão
                  atual {leg.version}
                </p>
                <TransferLegSummary
                  leg={leg}
                  catalog={catalog}
                  side={leg.direction === 'OUT' ? 'saída' : 'entrada'}
                  shell={query}
                />
              </section>
            ))}
        </section>
      )}
      {conflict && !hidden && (
        <Button
          variant="outline"
          type="button"
          disabled={busy}
          onClick={reload}
          size="icon"
          aria-label="Recarregar dados mantendo edição"
          title="Recarregar dados mantendo edição"
        >
          <Icon name="refresh" />
        </Button>
      )}
      {error && !hidden && <p role="alert">{error}</p>}
      {!linked && (
        <div hidden={hidden} inert={hidden}>
          <form className="form-panel" noValidate onSubmit={(event) => event.preventDefault()}>
            <fieldset className="form-fields" disabled={disabled}>
              <label>
                Finalidade da operação
                <select
                  {...register('kind')}
                  disabled={!!active || disabled}
                  onChange={(event) => {
                    form.setValue('kind', event.target.value);
                    setSelected(null);
                    setResults(null);
                    changed();
                  }}
                >
                  <option value="">Escolha a finalidade</option>
                  {Object.entries(transferKindLabels).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              {inline('kind')}
              {kind === 'COUPLE_SETTLEMENT' && (
                <>
                  <label>
                    Quem financia o acerto
                    <select {...register('fromMemberId')} disabled={completingClosedReimbursement}>
                      <option value="">Escolha o integrante</option>
                      {catalog.members.map((member) => (
                        <option key={member.id} value={member.id}>
                          {member.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  {inline('fromMemberId')}
                  <label>
                    Quem recebe o acerto
                    <select {...register('toMemberId')} disabled={completingClosedReimbursement}>
                      <option value="">Escolha o integrante</option>
                      {catalog.members.map((member) => (
                        <option key={member.id} value={member.id}>
                          {member.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  {inline('toMemberId')}
                  <p>
                    A titularidade da conta não substitui a declaração de quem financia. Não há
                    divisão presumida.
                  </p>
                </>
              )}
              {!active && (
                <label>
                  <input
                    type="checkbox"
                    {...register('counterpartPending')}
                    onChange={(event) => {
                      form.setValue('counterpartPending', event.target.checked);
                      if (event.target.checked) setSelected(null);
                      changed();
                    }}
                  />
                  Ainda não localizei a contraparte
                </label>
              )}
              {selected && (
                <section className="section-group stack">
                  <h4>Contraparte selecionada</h4>
                  <TransferLegSummary
                    leg={selected}
                    catalog={catalog}
                    side={selected.direction === 'OUT' ? 'saída' : 'entrada'}
                    shell={query}
                  />
                  <Button
                    variant="outline"
                    type="button"
                    onClick={() => {
                      setSelected(null);
                      changed();
                    }}
                  >
                    Limpar seleção da contraparte
                  </Button>
                </section>
              )}
              <label>
                Motivo do vínculo
                <input maxLength={500} {...register('reason')} />
              </label>
              {inline('reason')}
              <FinancialConfirmation
                key={`save:${epoch}`}
                triggerLabel="Revisar vínculo"
                title="Confirmar vínculo entre movimentos"
                beforeOpen={preview}
                onConfirm={confirm}
              >
                {review && (
                  <>
                    <p>
                      Antes:{' '}
                      {active
                        ? 'operação com contraparte pendente'
                        : 'movimentos sem vínculo bilateral'}
                      . Após:
                    </p>
                    <TransferSummary value={review.preview} catalog={catalog} shell={query} />
                    <p>
                      Classificação após confirmar: {transferKindLabels[review.preview.kind]} ·
                      revisão confirmada.
                    </p>
                  </>
                )}
              </FinancialConfirmation>
            </fieldset>
          </form>
          {!pending && (
            <section className="section-group stack">
              <h4>Localizar contraparte manualmente</h4>
              <p>
                Nenhum registro é selecionado automaticamente. A busca considera todos os meses,
                salvo o filtro abaixo.
              </p>
              <form
                className="form-panel"
                aria-label="Buscar contraparte"
                noValidate
                onSubmit={(event) => {
                  event.preventDefault();
                  void search();
                }}
              >
                <fieldset className="form-fields" disabled={disabled}>
                  <label>
                    Buscar descrição da contraparte
                    <input
                      maxLength={100}
                      value={filters.search}
                      onChange={(event) => setFilters({ ...filters, search: event.target.value })}
                    />
                  </label>
                  <label>
                    Conta da contraparte
                    <select
                      value={filters.accountId}
                      onChange={(event) =>
                        setFilters({ ...filters, accountId: event.target.value })
                      }
                    >
                      <option value="">Todas as contas</option>
                      {catalog.accounts.map((account) => (
                        <option key={account.id} value={account.id}>
                          {account.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Mês da contraparte (opcional)
                    <input
                      type="month"
                      value={filters.period}
                      onChange={(event) => setFilters({ ...filters, period: event.target.value })}
                    />
                  </label>
                  <Button type="submit">Buscar contraparte</Button>
                </fieldset>
              </form>
              {results && (
                <>
                  <p>
                    {results.count} contrapartes encontradas · Página {results.query.page} de{' '}
                    {results.lastPage}.
                  </p>
                  {results.rows.length === 0 ? (
                    <p role="status">
                      Nenhuma contraparte nesta página. A seleção anterior permanece preservada.
                    </p>
                  ) : (
                    <ul className="purchase-list">
                      {results.rows.map((leg) => (
                        <li key={leg.id}>
                          <label className="flex min-h-12 items-center gap-2">
                            <input
                              type="radio"
                              name="transfer-counterpart"
                              aria-label={`Vincular ${leg.description}`}
                              checked={selected?.id === leg.id}
                              disabled={disabled}
                              onChange={() => {
                                setSelected(leg);
                                form.setValue('counterpartPending', false);
                                changed();
                              }}
                            />
                            Selecionar contraparte
                          </label>
                          <h4>{leg.description}</h4>
                          <p>
                            {formatCivil(leg.date)} ·{' '}
                            {leg.direction === 'OUT' ? 'Saída' : 'Entrada'} · {leg.accountName}
                          </p>
                          <MoneyValue cents={leg.cents} />
                          <p>
                            {sourceLabels[leg.source]} · Estado bancário:{' '}
                            {leg.status === 'POSTED' ? 'Processado' : 'Pendente'}
                          </p>
                        </li>
                      ))}
                    </ul>
                  )}
                  <nav aria-label="Páginas de contrapartes">
                    <Button
                      variant="outline"
                      type="button"
                      disabled={disabled || results.query.page <= 1}
                      onClick={() => search(results.query.page - 1)}
                    >
                      Página anterior de contrapartes
                    </Button>
                    <Button
                      variant="outline"
                      type="button"
                      disabled={disabled || results.query.page >= results.lastPage}
                      onClick={() => search(results.query.page + 1)}
                    >
                      Próxima página de contrapartes
                    </Button>
                  </nav>
                </>
              )}
            </section>
          )}
        </div>
      )}
      {active && (
        <form
          className="form-panel"
          hidden={hidden}
          inert={hidden}
          noValidate
          onSubmit={(event) => event.preventDefault()}
        >
          <fieldset className="form-fields" disabled={!hydrated || busy || saved || conflict}>
            <h4>Desfazer vínculo entre movimentos</h4>
            <p>Desfazer preserva os movimentos, a classificação e a operação no histórico.</p>
            <label>
              Motivo para desfazer o vínculo
              <input
                ref={undoField}
                value={undoReason}
                maxLength={500}
                onChange={(event) => setUndoReason(event.target.value)}
              />
            </label>
            <FinancialConfirmation
              key={`undo:${epoch}`}
              triggerLabel="Revisar desfazimento do vínculo"
              title="Confirmar desfazimento do vínculo"
              beforeOpen={previewUndo}
              onConfirm={undo}
            >
              {reversal && (
                <>
                  <p>
                    Antes:{' '}
                    {active.state === 'LINKED' ? 'duas pontas vinculadas' : 'contraparte pendente'}.
                    Após:
                  </p>
                  <TransferSummary value={reversal} catalog={catalog} shell={query} />
                </>
              )}
            </FinancialConfirmation>
          </fieldset>
        </form>
      )}
    </section>
  );
}
