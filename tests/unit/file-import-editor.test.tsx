// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ImportEditor } from '@/app/app/importacoes/import-editor';
import { HiddenValues } from '@/components/privacy';
import type { ComponentProps } from 'react';
import { statementOptionsSchema } from '@/domain/statement-import';

const mocks = vi.hoisted(() => ({ preview: vi.fn(), commit: vi.fn(), push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mocks.push, refresh: vi.fn() }) }));
vi.mock('@/app/app/importacoes/actions', () => ({
  previewFileImport: mocks.preview,
  confirmFileImport: mocks.commit,
}));
const id = '11111111-1111-4111-8111-111111111111';
const accounts: ComponentProps<typeof ImportEditor>['accounts'] = [
  { id, name: 'Conta sintética', type: 'BANK', version: 1 },
];
const options = {
  format: 'CSV',
  encoding: 'utf-8',
  delimiter: ';',
  hasHeader: true,
  dateFormat: 'BR',
  numberFormat: 'PT_BR',
  currency: 'BRL',
  columns: { date: 0, description: 1, amount: 2 },
  direction: { mode: 'SIGNED' },
};
const manifest = {
  accountId: id,
  accountVersion: 1,
  format: 'CSV',
  fileHash: 'a'.repeat(64),
  mappingHash: 'b'.repeat(64),
  fileBytes: 100,
  totalRows: 201,
  sourceAccountReference: null,
  sourceAccountType: null,
  currency: 'BRL',
  options,
};
const rows = Array.from({ length: 201 }, (_, index) => ({
  ordinal: index + 1,
  externalId: null,
  sourceDateRaw: '2026-11-10',
  dateSemantic: 'CIVIL',
  civilDate: '2026-11-10',
  instant: null,
  description: `Movimento sintético ${index + 1}`,
  originalCents: '-12095',
  originalCurrency: 'BRL',
  cents: '12095',
  currencyPending: false,
  direction: 'OUT',
  status: 'POSTED',
}));
const preview = {
  manifest,
  rows,
  approvals: [
    { ...manifest, startOrdinal: 1, rows: rows.slice(0, 200) },
    { ...manifest, startOrdinal: 201, rows: rows.slice(200) },
  ],
  batch: null,
  counts: { inserted: 201, unchanged: 0, review: 0, candidates: 1 },
  candidates: [
    {
      ordinal: 1,
      transactionId: id,
      description: 'Possível coincidência sintética',
      civilDate: '2026-11-10',
      cents: '12095',
      direction: 'OUT',
      source: 'MANUAL',
    },
  ],
};
const result = (data: unknown, version = 1) => ({ ok: true, data, version, correlationId: id });
beforeEach(() => {
  vi.resetAllMocks();
  mocks.preview.mockResolvedValue(result(preview));
  mocks.commit
    .mockResolvedValueOnce(
      result({
        batchId: id,
        state: 'APPLYING',
        nextOrdinal: 201,
        totalRows: 201,
        inserted: 200,
        unchanged: 0,
        review: 0,
        candidates: 1,
      }),
    )
    .mockResolvedValue(
      result(
        {
          batchId: id,
          state: 'COMPLETE',
          nextOrdinal: 202,
          totalRows: 201,
          inserted: 201,
          unchanged: 0,
          review: 0,
          candidates: 1,
        },
        2,
      ),
    );
});
afterEach(cleanup);
async function prepare() {
  fireEvent.change(screen.getByLabelText('Conta do extrato'), { target: { value: id } });
  fireEvent.change(screen.getByLabelText('Arquivo sintético'), {
    target: {
      files: [
        new File(['data;descricao;valor\n10/11/2026;Teste;-120,95'], 'sintetico.csv', {
          type: 'text/csv',
        }),
      ],
    },
  });
  fireEvent.click(screen.getByRole('button', { name: /^Gerar prévia$/ }));
  await screen.findByText('Movimento sintético 1');
}
test('US-04-06: arquivo ausente ou acima de 2 MiB não chega ao servidor', async () => {
  render(<ImportEditor accounts={accounts} resume={null} />);
  fireEvent.click(screen.getByRole('button', { name: /^Gerar prévia$/ }));
  expect(await screen.findByRole('alert')).toHaveTextContent('arquivo');
  fireEvent.change(screen.getByLabelText('Arquivo sintético'), {
    target: { files: [new File([new Uint8Array(2 * 1024 * 1024 + 1)], 'grande.csv')] },
  });
  fireEvent.click(screen.getByRole('button', { name: /^Gerar prévia$/ }));
  expect(await screen.findByRole('alert')).toHaveTextContent('2 MiB');
  expect(mocks.preview).not.toHaveBeenCalled();
});
test('US-04-06: prévia pagina vinte linhas e informa coincidências sem eliminar linhas', async () => {
  render(<ImportEditor accounts={accounts} resume={null} />);
  await prepare();
  expect(screen.getByText('Movimento sintético 20')).toBeVisible();
  expect(screen.queryByText('Movimento sintético 21')).not.toBeInTheDocument();
  expect(screen.getByText(/todas as linhas legítimas/)).toBeVisible();
  expect(screen.getByText('Possível coincidência sintética')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: /^Próxima página$/ }));
  expect(screen.getByText('Movimento sintético 21')).toBeVisible();
  expect(mocks.commit).not.toHaveBeenCalled();
});
test('US-04-06: cancelar preserva prévia; confirmar envia original em dois blocos de 200 sem confirmar pagamentos', async () => {
  render(<ImportEditor accounts={accounts} resume={null} />);
  await prepare();
  fireEvent.change(screen.getByLabelText('Motivo da importação'), {
    target: { value: 'Importar arquivo sintético' },
  });
  fireEvent.click(screen.getByRole('button', { name: /^Revisar importação$/ }));
  const dialog = await screen.findByRole('dialog');
  expect(dialog).toHaveTextContent('não confirma pagamentos');
  fireEvent.click(screen.getByRole('button', { name: /^Cancelar$/ }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(mocks.commit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /^Revisar importação$/ }));
  fireEvent.click(await screen.findByRole('button', { name: /^Confirmar$/ }));
  await waitFor(() => expect(mocks.commit).toHaveBeenCalledTimes(2));
  const first = mocks.commit.mock.calls[0][0];
  const second = mocks.commit.mock.calls[1][0];
  expect(first.get('file')).toBeInstanceOf(File);
  expect(JSON.parse(first.get('approved')).rows).toHaveLength(200);
  expect(JSON.parse(second.get('approved')).rows).toHaveLength(1);
  expect(first.get('version')).toBe('0');
  expect(second.get('version')).toBe('1');
  expect(second.get('startOrdinal')).toBe('201');
  await waitFor(() => expect(mocks.push).toHaveBeenCalledWith(`/app/importacoes/${id}`));
  expect(await screen.findByText(/^Alteração registrada\.$/)).toBeVisible();
});
test('US-04-06: ocultar valores remove prévia e confirmação da tela, preservando o arquivo em memória', async () => {
  const { rerender } = render(
    <HiddenValues value={false}>
      <ImportEditor accounts={accounts} resume={null} />
    </HiddenValues>,
  );
  await prepare();
  rerender(
    <HiddenValues value>
      <ImportEditor accounts={accounts} resume={null} />
    </HiddenValues>,
  );
  expect(screen.queryByText('Movimento sintético 1')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Arquivo sintético')).not.toBeInTheDocument();
  expect(screen.getByText(/Mostre os valores/)).toBeVisible();
  rerender(
    <HiddenValues value={false}>
      <ImportEditor accounts={accounts} resume={null} />
    </HiddenValues>,
  );
  expect(screen.getByText('Movimento sintético 1')).toBeVisible();
  expect(mocks.preview).toHaveBeenCalledTimes(1);
});

test('US-04-06: resposta perdida no segundo bloco retoma com a mesma chave e versão', async () => {
  mocks.commit
    .mockReset()
    .mockResolvedValueOnce(
      result({
        batchId: id,
        state: 'APPLYING',
        nextOrdinal: 201,
        totalRows: 201,
        inserted: 200,
        unchanged: 0,
        review: 0,
        candidates: 1,
      }),
    )
    .mockRejectedValueOnce(new Error('rede'))
    .mockResolvedValueOnce(
      result(
        {
          batchId: id,
          state: 'COMPLETE',
          nextOrdinal: 202,
          totalRows: 201,
          inserted: 201,
          unchanged: 0,
          review: 0,
          candidates: 1,
        },
        2,
      ),
    );
  render(<ImportEditor accounts={accounts} resume={null} />);
  await prepare();
  fireEvent.change(screen.getByLabelText('Motivo da importação'), {
    target: { value: 'Importar arquivo sintético' },
  });
  fireEvent.click(screen.getByRole('button', { name: /^Revisar importação$/ }));
  fireEvent.click(await screen.findByRole('button', { name: /^Confirmar$/ }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Resultado não confirmado');
  fireEvent.click(screen.getByRole('button', { name: /^Confirmar$/ }));
  await waitFor(() => expect(mocks.commit).toHaveBeenCalledTimes(3));
  expect(mocks.commit.mock.calls[2][0].get('key')).toBe(mocks.commit.mock.calls[1][0].get('key'));
  expect(mocks.commit.mock.calls[2][0].get('version')).toBe('1');
  expect(mocks.commit.mock.calls[2][0].get('startOrdinal')).toBe('201');
});
test('US-04-06: falha inesperada da prévia não expõe detalhes externos', async () => {
  mocks.preview.mockRejectedValueOnce(new Error('segredo-resposta-externa'));
  render(<ImportEditor accounts={accounts} resume={null} />);
  fireEvent.change(screen.getByLabelText('Conta do extrato'), { target: { value: id } });
  fireEvent.change(screen.getByLabelText('Arquivo sintético'), {
    target: { files: [new File(['sintético'], 'sintetico.csv')] },
  });
  fireEvent.click(screen.getByRole('button', { name: /^Gerar prévia$/ }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível conferir');
  expect(screen.queryByText(/segredo-resposta-externa/)).not.toBeInTheDocument();
});

test('US-04-06: depois de recarregar, o mesmo arquivo retoma o checkpoint sem repetir o primeiro bloco', async () => {
  const resume: NonNullable<ComponentProps<typeof ImportEditor>['resume']> = {
    id,
    household_id: id,
    account_id: id,
    format: 'CSV',
    file_hash: manifest.fileHash,
    mapping_hash: manifest.mappingHash,
    file_bytes: 100,
    total_rows: 201,
    next_ordinal: 201,
    source_account_reference: null,
    source_account_type: null,
    currency: 'BRL',
    options: statementOptionsSchema.parse(options),
    state: 'APPLYING',
    inserted: 200,
    unchanged: 0,
    review: 0,
    candidates: 1,
    version: 1,
    created_by: id,
    created_at: '2026-11-10T00:00:00Z',
    updated_at: '2026-11-10T00:00:00Z',
    undone_at: null,
  };
  mocks.preview.mockResolvedValueOnce(
    result({ ...preview, batch: { id, state: 'APPLYING', nextOrdinal: 201, version: 1 } }),
  );
  mocks.commit.mockReset().mockResolvedValueOnce(
    result(
      {
        batchId: id,
        state: 'COMPLETE',
        nextOrdinal: 202,
        totalRows: 201,
        inserted: 201,
        unchanged: 0,
        review: 0,
        candidates: 1,
      },
      2,
    ),
  );
  render(<ImportEditor accounts={accounts} resume={resume} />);
  fireEvent.change(screen.getByLabelText('Arquivo sintético'), {
    target: { files: [new File(['arquivo sintético original'], 'sintetico.csv')] },
  });
  fireEvent.click(screen.getByRole('button', { name: /^Gerar prévia$/ }));
  await screen.findByText('Movimento sintético 1');
  expect(screen.getByLabelText('Conta do extrato')).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Motivo da importação'), {
    target: { value: 'Continuar importação sintética' },
  });
  fireEvent.click(screen.getByRole('button', { name: /^Continuar importação$/ }));
  fireEvent.click(await screen.findByRole('button', { name: /^Confirmar$/ }));
  await waitFor(() => expect(mocks.commit).toHaveBeenCalledTimes(1));
  expect(mocks.commit.mock.calls[0][0].get('startOrdinal')).toBe('201');
  expect(mocks.commit.mock.calls[0][0].get('version')).toBe('1');
});

test('US-04-06: conflito permite revisar novamente com o mesmo arquivo e aprovar a versão atual', async () => {
  const fresh = {
    ...preview,
    manifest: { ...manifest, accountVersion: 2 },
    approvals: preview.approvals.map((approval) => ({ ...approval, accountVersion: 2 })),
  };
  mocks.preview.mockResolvedValueOnce(result(preview)).mockResolvedValueOnce(result(fresh));
  mocks.commit
    .mockReset()
    .mockResolvedValueOnce({
      ok: false,
      code: 'VERSION_CONFLICT',
      message: 'A conta mudou. Gere uma nova prévia.',
      correlationId: id,
    })
    .mockResolvedValueOnce(
      result({
        batchId: id,
        state: 'APPLYING',
        nextOrdinal: 201,
        totalRows: 201,
        inserted: 200,
        unchanged: 0,
        review: 0,
        candidates: 1,
      }),
    )
    .mockResolvedValueOnce(
      result(
        {
          batchId: id,
          state: 'COMPLETE',
          nextOrdinal: 202,
          totalRows: 201,
          inserted: 201,
          unchanged: 0,
          review: 0,
          candidates: 1,
        },
        2,
      ),
    );
  render(<ImportEditor accounts={accounts} resume={null} />);
  await prepare();
  fireEvent.change(screen.getByLabelText('Motivo da importação'), {
    target: { value: 'Importar arquivo sintético' },
  });
  fireEvent.click(screen.getByRole('button', { name: /^Revisar importação$/ }));
  fireEvent.click(await screen.findByRole('button', { name: /^Confirmar$/ }));
  expect(await screen.findByRole('alert')).toHaveTextContent('nova prévia');
  fireEvent.click(screen.getByRole('button', { name: /^Cancelar$/ }));
  fireEvent.click(await screen.findByRole('button', { name: /^Revisar novamente$/ }));
  await waitFor(() => expect(mocks.preview).toHaveBeenCalledTimes(2));
  expect(mocks.preview.mock.calls[1][0].get('file')).toBeInstanceOf(File);
  expect(JSON.parse(mocks.preview.mock.calls[1][0].get('options'))).toEqual(options);
  fireEvent.click(screen.getByRole('button', { name: /^Continuar importação$/ }));
  fireEvent.click(await screen.findByRole('button', { name: /^Confirmar$/ }));
  await waitFor(() => expect(mocks.commit).toHaveBeenCalledTimes(3));
  expect(JSON.parse(mocks.commit.mock.calls[1][0].get('approved')).accountVersion).toBe(2);
  expect(mocks.commit.mock.calls[1][0].get('key')).not.toBe(
    mocks.commit.mock.calls[0][0].get('key'),
  );
});

test('US-04-06: nova prévia após resposta perdida encontra o bloco salvo sem reenviá-lo', async () => {
  mocks.preview
    .mockResolvedValueOnce(result(preview))
    .mockResolvedValueOnce(
      result({ ...preview, batch: { id, state: 'APPLYING', nextOrdinal: 201, version: 1 } }),
    );
  mocks.commit
    .mockReset()
    .mockRejectedValueOnce(new Error('resposta perdida'))
    .mockResolvedValueOnce(
      result(
        {
          batchId: id,
          state: 'COMPLETE',
          nextOrdinal: 202,
          totalRows: 201,
          inserted: 201,
          unchanged: 0,
          review: 0,
          candidates: 1,
        },
        2,
      ),
    );
  render(<ImportEditor accounts={accounts} resume={null} />);
  await prepare();
  fireEvent.change(screen.getByLabelText('Motivo da importação'), {
    target: { value: 'Importar arquivo sintético' },
  });
  fireEvent.click(screen.getByRole('button', { name: /^Revisar importação$/ }));
  fireEvent.click(await screen.findByRole('button', { name: /^Confirmar$/ }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Resultado não confirmado');
  fireEvent.click(screen.getByRole('button', { name: /^Cancelar$/ }));
  fireEvent.click(screen.getByRole('button', { name: /^Revisar novamente$/ }));
  await waitFor(() => expect(mocks.preview).toHaveBeenCalledTimes(2));
  expect(await screen.findByRole('status')).toHaveTextContent('200 de 201');
  fireEvent.click(screen.getByRole('button', { name: /^Continuar importação$/ }));
  fireEvent.click(await screen.findByRole('button', { name: /^Confirmar$/ }));
  await waitFor(() => expect(mocks.commit).toHaveBeenCalledTimes(2));
  expect(mocks.commit.mock.calls[0][0].get('startOrdinal')).toBe('1');
  expect(mocks.commit.mock.calls[1][0].get('startOrdinal')).toBe('201');
  expect(mocks.commit.mock.calls[1][0].get('version')).toBe('1');
});
