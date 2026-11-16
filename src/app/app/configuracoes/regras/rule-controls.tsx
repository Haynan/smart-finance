'use client';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { useContext, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type {
  RuleApplication,
  RuleRecord,
  RuleApplicationPreview,
  RuleUndoPreview,
} from '@/domain/classification-rules';
import type { ReviewTransaction } from '@/domain/transaction-review';
import type { ManualCatalog } from '@/server/manual-catalog';
import { FinancialConfirmation } from '@/components/financial-confirmation';
import { HiddenValues } from '@/components/privacy';
import { MoneyValue } from '@/components/financial-fields';
import { PurchaseSummary } from '@/components/purchase-summary';
import { economicLabels } from '@/components/manual-summary';
import { reviewLabels } from '../../lancamentos/review-labels';
import {
  setRuleActive,
  previewRuleApplication,
  applyRule,
  previewRuleUndo,
  undoRuleApplication,
} from './actions';

export function RuleActiveControl({ rule }: { rule: RuleRecord }) {
  const router = useRouter(),
    sending = useRef(false),
    field = useRef<HTMLInputElement>(null),
    keys = useRef(new Map<string, string>());
  const [reason, setReason] = useState(''),
    [base, setBase] = useState({ id: rule.id, active: rule.active, version: rule.version }),
    [conflict, setConflict] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [message, setMessage] = useState(''),
    [refreshing, startTransition] = useTransition();
  return (
    <form
      className="form-panel"
      method="post"
      noValidate
      onSubmit={(event) => event.preventDefault()}
      aria-label="Ativação da regra"
    >
      <label>
        Motivo da ativação ou pausa
        <input
          ref={field}
          value={reason}
          maxLength={500}
          disabled={busy || refreshing}
          onChange={(event) => setReason(event.target.value)}
        />
      </label>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {(conflict || rule.version > base.version) && (
        <div className="stack">
          <p role="status">
            A regra mudou em outra sessão. Seu motivo e a ação escolhida foram preservados.
          </p>
          <Button
            variant="outline"
            type="button"
            size="icon"
            aria-label="Recarregar base sem perder edição"
            title="Recarregar base sem perder edição"
            disabled={busy || refreshing}
            onClick={() => {
              if (rule.version <= base.version) {
                startTransition(() => router.refresh());
                return;
              }
              setBase({ id: rule.id, active: rule.active, version: rule.version });
              setConflict(false);
              setError('');
              setMessage(
                'Base atualizada. Motivo preservado; confira se deseja ativar ou desligar.',
              );
              field.current?.focus();
            }}
          >
            <Icon name="refresh" />
          </Button>
        </div>
      )}
      <Button
        variant="outline"
        type="button"
        disabled={busy || refreshing || conflict}
        onClick={async () => {
          if (sending.current) return;
          if (reason.trim().length < 3) {
            setError('Informe motivo com pelo menos três caracteres.');
            field.current?.focus();
            return;
          }
          sending.current = true;
          setBusy(true);
          setError('');
          const request = {
            id: base.id,
            active: !base.active,
            version: base.version,
            reason: reason.trim(),
          };
          const identity = JSON.stringify(request),
            key = keys.current.get(identity) ?? crypto.randomUUID();
          keys.current.set(identity, key);
          try {
            const result = await setRuleActive({
              ...request,
              key,
            });
            if (!result.ok) {
              setError(result.message);
              if (result.code === 'VERSION_CONFLICT') {
                setConflict(true);
                startTransition(() => router.refresh());
              }
            } else {
              setBase({ id: result.data.id, active: request.active, version: result.version });
              setConflict(false);
              setReason((current) => (current.trim() === request.reason ? '' : current));
              setMessage(
                request.active
                  ? 'Regra ativada somente para novos registros elegíveis. Nenhum histórico foi reaplicado.'
                  : 'Regra desligada. O histórico e as classificações anteriores permanecem preservados.',
              );
              startTransition(() => router.refresh());
            }
          } catch {
            setError(
              'Resultado não confirmado. Confira o estado da regra antes de tentar novamente.',
            );
          } finally {
            sending.current = false;
            setBusy(false);
          }
        }}
      >
        {base.active ? 'Desligar regra' : 'Ativar regra'}
      </Button>
    </form>
  );
}

export function RuleApplyForm({
  rule,
  rows: initialRows,
  catalog,
  onSaved,
}: {
  rule: Pick<RuleRecord, 'id' | 'name' | 'version'> & { active?: boolean };
  rows: ReviewTransaction[];
  catalog: ManualCatalog;
  onSaved?: () => void;
}) {
  const router = useRouter(),
    hidden = useContext(HiddenValues),
    sending = useRef(false),
    keys = useRef(new Map<string, string>()),
    field = useRef<HTMLInputElement>(null);
  const [rows] = useState(initialRows);
  const [reason, setReason] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [saved, setSaved] = useState(false),
    [preview, setPreview] = useState<RuleApplicationPreview | null>(null),
    [refreshing, startTransition] = useTransition();
  const blocked =
    rule.active === false ||
    rows.some(
      (row) =>
        row.reviewState === 'CONFIRMED' ||
        row.needsReview ||
        row.importUndoneAt !== null ||
        row.cents === null,
    ) ||
    rows.length === 0;
  const category = (id: string | null) =>
      catalog.categories.find((item) => item.id === id)?.name ?? 'Sem categoria',
    operator = (id: string | null) =>
      catalog.members.find((item) => item.id === id)?.name ?? 'Não informado';
  return (
    <section className="section-group stack">
      <h3>Aplicar regra: {rule.name}</h3>
      <p>{rows.length} selecionados nesta página.</p>
      <details className="disclosure">
        <summary>Como funciona</summary>
        <p>A prévia revalida critérios, prioridade e versão. Aplicar não confirma pagamento.</p>
      </details>
      {blocked && (
        <p role="status">
          A seleção contém classificação já confirmada ou registro indisponível, com divergência ou
          sem valor em BRL, ou a regra está desligada. Revise a seleção antes de aplicar.
        </p>
      )}
      {hidden && <p role="status">Mostre os valores para revisar a aplicação da regra.</p>}
      <form
        className="form-panel"
        method="post"
        noValidate
        hidden={hidden}
        inert={hidden}
        onSubmit={(event) => event.preventDefault()}
      >
        <fieldset className="form-fields" disabled={busy || refreshing || saved || blocked}>
          <label>
            Motivo da aplicação da regra
            <input
              ref={field}
              value={reason}
              maxLength={500}
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
          {error && <p role="alert">{error}</p>}
          <FinancialConfirmation
            triggerLabel="Revisar aplicação da regra"
            title="Confirmar aplicação explícita da regra"
            beforeOpen={async () => {
              if (sending.current || blocked || saved) return false;
              if (reason.trim().length < 3) {
                setError('Informe motivo com pelo menos três caracteres.');
                field.current?.focus();
                return false;
              }
              sending.current = true;
              setBusy(true);
              setError('');
              try {
                const result = await previewRuleApplication({
                  ruleId: rule.id,
                  records: rows.map((row) => ({ id: row.id, version: row.version })),
                });
                if (!result.ok) {
                  setError(result.message);
                  return false;
                }
                setPreview(result.data);
                return true;
              } catch {
                setError('Não foi possível gerar a prévia. Sua seleção foi preservada.');
                return false;
              } finally {
                sending.current = false;
                setBusy(false);
              }
            }}
            onConfirm={async () => {
              if (sending.current || !preview)
                return { ok: false, message: 'Revise a aplicação antes de confirmar.' };
              sending.current = true;
              setBusy(true);
              const identity = JSON.stringify({ preview, reason: reason.trim() }),
                key = keys.current.get(identity) ?? crypto.randomUUID();
              keys.current.set(identity, key);
              try {
                const result = await applyRule({
                  ruleId: rule.id,
                  records: preview.payload.records.map((row) => ({
                    id: row.id,
                    version: row.version,
                  })),
                  preview,
                  key,
                  reason: reason.trim(),
                });
                if (result.ok) {
                  setSaved(true);
                  onSaved?.();
                  startTransition(() => router.refresh());
                }
                return result;
              } catch {
                return {
                  ok: false,
                  message:
                    'Resultado não confirmado. Confira o histórico antes de tentar novamente com a mesma seleção.',
                };
              } finally {
                sending.current = false;
                setBusy(false);
              }
            }}
          >
            {preview && (
              <>
                <p>
                  Regra {preview.rule.name} · versão {preview.rule.version} ·{' '}
                  {preview.classification.count} registros. Nenhum pagamento será confirmado.
                </p>
                <ul className="purchase-list">
                  {preview.classification.records.map((row) => (
                    <li key={row.id}>
                      <h4>{row.description}</h4>
                      <MoneyValue cents={row.cents} />
                      <p>
                        Antes: {economicLabels[row.before.economicType]} ·{' '}
                        {reviewLabels[row.before.reviewState]}
                      </p>
                      <p>
                        Depois: {economicLabels[row.after.economicType]} ·{' '}
                        {reviewLabels[row.after.reviewState]}
                      </p>
                      <p>
                        Categoria anterior: {category(row.before.categoryId)} · Categoria após:{' '}
                        {category(row.after.categoryId)}
                      </p>
                      <p>
                        Responsável operacional anterior: {operator(row.before.operatorId)} ·
                        Responsável operacional após: {operator(row.after.operatorId)}
                      </p>
                      {row.purchase && (
                        <>
                          <PurchaseSummary
                            approval={row.purchase}
                            names={[catalog.members[0].name, catalog.members[1].name]}
                          />
                          <ul>
                            {row.purchase.components.map((component, index) => (
                              <li key={index}>
                                Categoria de {component.description}:{' '}
                                {category(component.categoryId ?? row.after.categoryId)}
                              </li>
                            ))}
                          </ul>
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </FinancialConfirmation>
        </fieldset>
        {saved && !onSaved && (
          <p role="status">Regra aplicada aos selecionados. Nenhum pagamento foi confirmado.</p>
        )}
      </form>
    </section>
  );
}

export function RuleUndoControl({
  application,
  catalog,
}: {
  application: RuleApplication;
  catalog: ManualCatalog;
}) {
  const router = useRouter(),
    hidden = useContext(HiddenValues),
    sending = useRef(false),
    keys = useRef(new Map<string, string>()),
    field = useRef<HTMLInputElement>(null);
  const [reason, setReason] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [saved, setSaved] = useState(false),
    [preview, setPreview] = useState<RuleUndoPreview | null>(null),
    [refreshing, startTransition] = useTransition();
  if (application.state !== 'APPLIED') return null;
  return (
    <section className="section-group stack">
      <h3>Desfazer classificação por regra</h3>
      <p>
        A prévia verifica se pagamentos, vínculos ou fechamento impedem desfazer. O histórico é
        preservado.
      </p>
      {hidden && <p role="status">Mostre os valores para revisar o desfazimento.</p>}
      <form
        className="form-panel"
        method="post"
        noValidate
        hidden={hidden}
        inert={hidden}
        onSubmit={(event) => event.preventDefault()}
      >
        <fieldset className="form-fields" disabled={busy || refreshing || saved}>
          <label>
            Motivo para desfazer a regra
            <input
              ref={field}
              value={reason}
              maxLength={500}
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
          {error && <p role="alert">{error}</p>}
          <FinancialConfirmation
            triggerLabel="Revisar desfazimento da regra"
            title="Confirmar desfazimento da regra"
            beforeOpen={async () => {
              if (sending.current) return false;
              if (reason.trim().length < 3) {
                setError('Informe motivo com pelo menos três caracteres.');
                field.current?.focus();
                return false;
              }
              sending.current = true;
              setBusy(true);
              setError('');
              try {
                const result = await previewRuleUndo(application.id);
                if (!result.ok) {
                  setError(result.message);
                  return false;
                }
                setPreview(result.data);
                return true;
              } catch {
                setError(
                  'Não foi possível conferir o desfazimento. O histórico permanece preservado.',
                );
                return false;
              } finally {
                sending.current = false;
                setBusy(false);
              }
            }}
            onConfirm={async () => {
              if (sending.current || !preview)
                return { ok: false, message: 'Revise o desfazimento antes de confirmar.' };
              sending.current = true;
              setBusy(true);
              const identity = JSON.stringify({ preview, reason: reason.trim() }),
                key = keys.current.get(identity) ?? crypto.randomUUID();
              keys.current.set(identity, key);
              try {
                const result = await undoRuleApplication({
                  id: application.id,
                  preview,
                  version: application.version,
                  key,
                  reason: reason.trim(),
                });
                if (result.ok) {
                  setSaved(true);
                  startTransition(() => router.refresh());
                }
                return result;
              } catch {
                return {
                  ok: false,
                  message:
                    'Resultado não confirmado. Confira o histórico antes de repetir o desfazimento.',
                };
              } finally {
                sending.current = false;
                setBusy(false);
              }
            }}
          >
            {preview && (
              <>
                <h4>{preview.description}</h4>
                <MoneyValue cents={preview.cents} />
                <p>
                  Antes: {economicLabels[preview.before.economicType]} ·{' '}
                  {reviewLabels[preview.before.reviewState]}
                </p>
                <p>
                  Depois: {economicLabels[preview.after.economicType]} ·{' '}
                  {reviewLabels[preview.after.reviewState]}
                </p>
                {preview.purchase && (
                  <PurchaseSummary
                    approval={preview.purchase}
                    names={[catalog.members[0].name, catalog.members[1].name]}
                  />
                )}
                <p>
                  A operação não confirma nem apaga pagamentos. O registro e a aplicação anterior
                  permanecem no histórico.
                </p>
                {preview.generatedObligationId && (
                  <p>
                    A compra criada pela regra ficará inativa e deixará de ser contabilizada. Sua
                    composição e seu histórico continuam disponíveis.
                  </p>
                )}
              </>
            )}
          </FinancialConfirmation>
        </fieldset>
        {saved && (
          <p role="status">Classificação por regra desfeita. O histórico foi preservado.</p>
        )}
      </form>
    </section>
  );
}
