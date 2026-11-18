import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { CollectionState } from '@/components/collection-state';
import { ContentPanel } from '@/components/page-layout';
import { PrivateLink } from '@/components/private-link';
import { MAX_EVIDENCE_FILE_BYTES } from '@/domain/evidence-files';
import { parseResult } from '@/server/commands/result';
import type { Database } from '@/server/db/database.types';
import { FinancialEvidencePanel, type FinancialEvidenceTarget } from './financial-evidence-panel';

const pageSize = 20;
const listing = z.object({
  page: z.number().int().positive(),
  pageSize: z.literal(pageSize),
  total: z.number().int().nonnegative(),
  allowUpload: z.boolean(),
  rows: z
    .array(
      z.object({
        id: z.uuid(),
        version: z.number().int().positive(),
        fileName: z.string().min(1).max(255),
        mimeType: z.enum(['application/pdf', 'image/jpeg', 'image/png']),
        sizeBytes: z.number().int().min(1).max(MAX_EVIDENCE_FILE_BYTES),
        state: z.enum(['ACTIVE', 'DELETE_PENDING']),
        createdAt: z.iso.datetime({ offset: true }),
      }),
    )
    .max(pageSize),
});

export function financialEvidencePage(value: string | string[] | undefined) {
  return typeof value === 'string' && /^[1-9][0-9]{0,4}$/.test(value) ? Number(value) : 1;
}

export async function FinancialEvidenceSection({
  client,
  target,
  pathname,
  query,
  page,
  allowUpload = true,
}: {
  client: SupabaseClient<Database>;
  target: FinancialEvidenceTarget;
  pathname: string;
  query: string;
  page: number;
  allowUpload?: boolean;
}) {
  const { data, error } = await client.rpc('list_financial_evidence', {
    p_target_kind: target.kind,
    p_target_id: target.id,
    p_page: page,
  });
  const result = parseResult(error ? null : data, listing);
  if (!result.ok || result.data.page !== page)
    return (
      <ContentPanel title="Comprovantes">
        <CollectionState state="error" />
      </ContentPanel>
    );
  const last = Math.max(1, Math.ceil(result.data.total / pageSize));
  function href(next: number) {
    const params = new URLSearchParams(query);
    if (next > 1) params.set('comprovantesPagina', String(next));
    else params.delete('comprovantesPagina');
    return pathname + '?' + params;
  }
  return (
    <>
      <FinancialEvidencePanel
        target={target}
        attachments={result.data.rows}
        allowUpload={allowUpload && result.data.allowUpload}
      />
      {(page > 1 || page < last) && (
        <nav className="pagination" aria-label="Paginação · Comprovantes">
          {page > 1 && (
            <PrivateLink className="action-link" href={href(Math.min(page - 1, last))}>
              Página anterior
            </PrivateLink>
          )}
          <span>{page <= last ? `Página ${page} de ${last}` : 'Página sem comprovantes'}</span>
          {page < last && (
            <PrivateLink className="action-link" href={href(page + 1)}>
              Próxima página
            </PrivateLink>
          )}
        </nav>
      )}
    </>
  );
}
