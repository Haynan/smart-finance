'use client';

import { useContext, useEffect, useRef } from 'react';
import { visibilityHref } from '@/domain/navigation';
import { CollectionState } from './collection-state';
import { HiddenValues } from './privacy';

export function CollectionReadError({ href, message }: { href: string; message: string }) {
  const hidden = useContext(HiddenValues);
  const alert = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    alert.current?.focus();
  }, [href, message]);

  return (
    <div className="stack">
      <CollectionState state="error" message={message} ref={alert} tabIndex={-1} />
      {/* A navegação completa repete a leitura da mesma URL. */}
      <a className="action-link justify-self-start" href={visibilityHref(href, hidden)}>
        Tentar novamente
      </a>
    </div>
  );
}
