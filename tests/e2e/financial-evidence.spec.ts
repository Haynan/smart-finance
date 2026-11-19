import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { MAX_EVIDENCE_FILE_BYTES } from '../../src/domain/evidence-files';
import { approvalSchema } from '../../src/domain/money/responsibility';
import { parseResult } from '../../src/server/commands/result';
import { clearFixtureMfa, privateSession } from './local-auth';

const app = 'http://127.0.0.1:3000';

function syntheticPdf(size: number) {
  const prefix = '%PDF-1.7\n';
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Count 1 /Kids [3 0 R] >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>\nendobj\n',
  ];
  let body = prefix;
  const entries = ['0000000000 65535 f \n'];
  for (const object of objects) {
    entries.push(String(body.length).padStart(10, '0') + ' 00000 n \n');
    body += object;
  }
  const trailer = (offset: number) =>
    'xref\n0 4\n' +
    entries.join('') +
    'trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n' +
    offset +
    '\n%%EOF\n';
  const xref = size - trailer(size).length;
  return Buffer.from(body + ' '.repeat(xref - body.length) + trailer(xref));
}

test('US-08-04 US-11-03 @a11y: baixa PDF privado de 5 MiB por POST e confirma remoção', async ({
  page,
  request,
  context,
}) => {
  const client = await privateSession(context);
  try {
    const description = 'Obrigação sintética com comprovante ' + crypto.randomUUID().slice(0, 8);
    const proposal = {
      description,
      period: '2058-02-01',
      dueDate: '2058-02-15',
      total: '8000',
      components: [{ kind: 'BASE', description, cents: '8000', policy: { mode: 'HALF' } }],
    };
    const preview = parseResult(
      (await client.rpc('preview_commitment', { p_payload: proposal })).data,
      approvalSchema,
    );
    if (!preview.ok) throw new Error('Prévia sintética do comprovante indisponível.');
    const saved = parseResult(
      (
        await client.rpc('create_commitment', {
          p_payload: proposal,
          p_preview: preview.data,
          p_version: 0,
          p_key: crypto.randomUUID(),
          p_reason: 'Preparar obrigação sintética de comprovantes',
        })
      ).data,
      z.object({ id: z.uuid() }),
    );
    if (!saved.ok) throw new Error('Obrigação sintética do comprovante indisponível.');

    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/app/compromissos/' + saved.data.id);
    const panel = page.getByRole('region', { name: 'Comprovantes', exact: true });
    const file = panel.getByLabel('Arquivo do comprovante', { exact: true });
    await file.setInputFiles({
      name: 'estrutura-invalida.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.7\nComprovante sintético incompleto\n%%EOF\n'),
    });
    await panel.getByRole('button', { name: 'Anexar comprovante', exact: true }).click();
    await expect(panel.getByRole('alert')).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Baixar estrutura-invalida.pdf' })).toHaveCount(
      0,
    );

    const pdf = syntheticPdf(MAX_EVIDENCE_FILE_BYTES);
    expect(pdf.byteLength).toBe(MAX_EVIDENCE_FILE_BYTES);
    const fileName = 'comprovante-sintetico.pdf';
    await file.setInputFiles({ name: fileName, mimeType: 'application/pdf', buffer: pdf });
    await panel.getByRole('button', { name: 'Anexar comprovante', exact: true }).click();
    await expect(panel.getByText('Comprovante anexado.', { exact: true })).toBeVisible();
    const downloadButton = panel.getByRole('button', { name: 'Baixar ' + fileName });
    await expect(downloadButton).toBeVisible();

    const listed = parseResult(
      (
        await client.rpc('list_financial_evidence', {
          p_target_kind: 'OBLIGATION',
          p_target_id: saved.data.id,
        })
      ).data,
      z.object({
        rows: z.array(z.object({ id: z.uuid(), sizeBytes: z.number(), fileName: z.string() })),
      }),
    );
    if (!listed.ok) throw new Error('Listagem privada indisponível.');
    expect(listed.data.rows).toHaveLength(1);
    expect(listed.data.rows[0]).toMatchObject({ fileName, sizeBytes: MAX_EVIDENCE_FILE_BYTES });
    const attachmentId = listed.data.rows[0].id;
    const accessPath = '/api/attachments/' + attachmentId + '/download';
    const membership = await client.from('my_membership').select('household_id').single();
    expect(membership.error).toBeNull();
    const path = z.uuid().parse(membership.data?.household_id) + '/' + attachmentId;
    expect((await client.storage.from('financial-evidence').download(path)).error).not.toBeNull();
    const publicFile = await request.get(
      'http://127.0.0.1:54321/storage/v1/object/public/financial-evidence/' + path,
    );
    expect(publicFile.ok()).toBe(false);

    expect((await page.request.get(accessPath)).status()).toBe(405);
    const guest = await request.post(accessPath, { headers: { Origin: app } });
    expect(guest.status()).toBe(401);

    const downloadEvent = page.waitForEvent('download');
    const downloadResponse = page.waitForResponse(
      (response) => response.url() === app + accessPath && response.request().method() === 'POST',
    );
    await downloadButton.focus();
    await page.keyboard.press('Enter');
    const streamed = await downloadResponse;
    expect(streamed.status()).toBe(200);
    expect(streamed.headers()).toMatchObject({
      'content-type': 'application/octet-stream',
      'content-disposition': "attachment; filename*=UTF-8''" + fileName,
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
    });
    expect(streamed.headers().location).toBeUndefined();
    const download = await downloadEvent;
    expect(download.suggestedFilename()).toBe(fileName);
    await expect(downloadButton).toBeFocused();
    const stream = await download.createReadStream();
    const hash = createHash('sha256');
    let size = 0;
    for await (const chunk of stream) {
      hash.update(chunk);
      size += chunk.length;
    }
    expect(size).toBe(MAX_EVIDENCE_FILE_BYTES);
    expect(hash.digest('hex')).toBe(createHash('sha256').update(pdf).digest('hex'));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);

    await page.getByRole('button', { name: 'Ocultar valores', exact: true }).click();
    await expect(downloadButton).toHaveCount(0);
    await expect(panel.getByText(fileName, { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Mostrar valores', exact: true }).click();
    await panel.getByRole('button', { name: 'Remover ' + fileName, exact: true }).click();
    await panel
      .getByLabel('Motivo da remoção', { exact: true })
      .fill('Remover comprovante sintético');
    await panel.getByRole('button', { name: 'Confirmar remoção', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Remover comprovante' });
    await expect(dialog.getByRole('heading')).toBeFocused();
    expect(
      (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze())
        .violations,
    ).toEqual([]);
    await dialog.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(panel.getByText('Remoção solicitada.', { exact: true })).toBeVisible();
    await expect(
      panel.getByText('Remoção pendente. Acesso suspenso.', { exact: true }),
    ).toBeVisible();
    const revoked = await page.request.post(accessPath, { headers: { Origin: app } });
    expect(revoked.status()).toBe(404);
    await expect(downloadButton).toHaveCount(0);
  } finally {
    await clearFixtureMfa();
  }
});
