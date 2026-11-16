'use client';
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { CivilDateField } from '@/components/financial-fields';
import { Button } from '@/components/ui/button';
import { formatCivil, parseCivil } from '@/domain/dates/civil';
import { importBatch } from './actions';

export function ImportForm({
  connectionId,
  version,
  accounts,
  from,
  to,
}: {
  connectionId: string;
  version: number;
  accounts: { id: string; name: string; type: string }[];
  from: string;
  to: string;
}) {
  const router = useRouter();
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [page, setPage] = useState(1);
  const [after, setAfter] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [success, setSuccess] = useState(false);
  return (
    <form
      className="form-panel"
      aria-label="Importar dados disponíveis"
      method="post"
      noValidate
      onChange={() => {
        setPage(1);
        setAfter(null);
        setKey(crypto.randomUUID());
        setMessage('');
      }}
      onSubmit={async (event) => {
        event.preventDefault();
        if (sending.current) return;
        const fields = new FormData(event.currentTarget);
        sending.current = true;
        setBusy(true);
        setSuccess(false);
        setMessage('');
        try {
          const result = await importBatch({
            connectionId,
            version,
            key,
            page,
            after,
            aliasId: String(fields.get('aliasId') ?? ''),
            product: String(fields.get('product') ?? ''),
            from: parseCivil(String(fields.get('from') ?? '')),
            to: parseCivil(String(fields.get('to') ?? '')),
            reason: String(fields.get('reason') ?? ''),
          });
          setSuccess(result.ok);
          if (result.ok) {
            const data = result.data;
            setMessage(
              `Página ${data.page}: ${data.inserted} novos, ${data.unchanged} já conhecidos, ${data.review} em revisão, ${data.bills} faturas. ${data.nextPage === null ? 'Última página deste produto e intervalo.' : 'Há mais dados; importe o próximo lote.'}`,
            );
            setPage(data.nextPage ?? 1);
            setAfter(data.nextAfter);
            setKey(crypto.randomUUID());
            router.refresh();
          } else setMessage(result.message);
        } catch {
          setMessage(
            'Resultado não confirmado. Revise as datas e confira o histórico antes de repetir o lote. Seus campos foram preservados.',
          );
        } finally {
          sending.current = false;
          setBusy(false);
        }
      }}
    >
      <h3>Importar dados disponíveis</h3>
      <p>
        Esta leitura guarda dados da integração. Não força atualização no banco nem confirma
        pagamentos. Cada lote traz até 500 registros.
      </p>
      {message && <p role={success ? 'status' : 'alert'}>{message}</p>}
      <fieldset disabled={busy || accounts.length === 0} className="form-fields">
        <div className="field">
          <label htmlFor="import-account">Conta para importar</label>
          <select id="import-account" name="aliasId" defaultValue="">
            <option value="">Selecione a correspondência</option>
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name} · {account.type === 'BANK' ? 'Conta bancária' : 'Cartão'}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="import-product">Dados para importar</label>
          <select id="import-product" name="product">
            <option value="TRANSACTIONS">Movimentações</option>
            <option value="BILLS">Faturas de cartão</option>
          </select>
        </div>
        <CivilDateField
          id="import-from"
          name="from"
          label="Início do intervalo"
          defaultValue={formatCivil(from)}
        />
        <CivilDateField
          id="import-to"
          name="to"
          label="Fim do intervalo"
          defaultValue={formatCivil(to)}
        />
        <p>O intervalo filtra movimentações; faturas são lidas conforme a cobertura disponível.</p>
        <div className="field">
          <label htmlFor="import-reason">Motivo da importação</label>
          <input id="import-reason" name="reason" minLength={3} maxLength={500} />
        </div>
        <Button type="submit">
          {busy ? 'Importando…' : page > 1 ? 'Importar próximo lote' : 'Importar lote'}
        </Button>
      </fieldset>
      {accounts.length === 0 && <p>Confirme uma correspondência de conta antes de importar.</p>}
    </form>
  );
}
