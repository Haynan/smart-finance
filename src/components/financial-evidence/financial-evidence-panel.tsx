'use client';

import { useContext, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ContentPanel } from '@/components/page-layout';
import { HiddenValues } from '@/components/privacy';
import { EvidenceRow } from './evidence-row';
import { EvidenceUpload } from './evidence-upload';

export type FinancialEvidenceTarget = {
  kind: 'OBLIGATION' | 'PAYMENT' | 'JUSTIFICATION';
  id: string;
};
export type FinancialEvidenceAttachment = {
  id: string;
  version: number;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  state: 'ACTIVE' | 'DELETE_PENDING';
  createdAt: string;
};
type Props = {
  target: FinancialEvidenceTarget;
  attachments: FinancialEvidenceAttachment[];
  allowUpload?: boolean;
};

export function FinancialEvidencePanel(props: Props) {
  return <EvidenceWorkspace key={props.target.kind + ':' + props.target.id} {...props} />;
}

function EvidenceWorkspace({ target, attachments, allowUpload = true }: Props) {
  const router = useRouter();
  const hidden = useContext(HiddenValues);
  const [notice, setNotice] = useState<{ message: string } | null>(null);
  const status = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!notice || hidden) return;
    const frame = requestAnimationFrame(() => status.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [notice, hidden]);

  function done(message: string) {
    setNotice({ message });
    router.refresh();
  }

  return (
    <ContentPanel title="Comprovantes">
      <div className="stack">
        {hidden ? (
          <p>Mostre os valores para ver os comprovantes.</p>
        ) : (
          <>
            {notice && (
              <p role="status" tabIndex={-1} ref={status}>
                {notice.message}
              </p>
            )}
            {!allowUpload && (
              <p>
                {target.kind === 'OBLIGATION'
                  ? 'Os comprovantes deste compromisso inativo ficam no histórico.'
                  : 'Os comprovantes já anexados ficam disponíveis no histórico.'}
              </p>
            )}
            {!attachments.length && <p>Nenhum comprovante anexado.</p>}
          </>
        )}
        {allowUpload && (
          <EvidenceUpload
            target={target}
            hidden={hidden}
            onAttached={() => done('Comprovante anexado.')}
          />
        )}
        {attachments.length > 0 && (
          <ul aria-label="Arquivos anexados" hidden={hidden}>
            {attachments.map((attachment) => (
              <EvidenceRow
                key={attachment.id}
                attachment={attachment}
                hidden={hidden}
                onRemoved={(state) =>
                  done(state === 'DELETE_PENDING' ? 'Remoção solicitada.' : 'Comprovante removido.')
                }
              />
            ))}
          </ul>
        )}
      </div>
    </ContentPanel>
  );
}
