'use client';
import { CollectionState } from '@/components/collection-state';
export default function ErrorBoundary({ retry }: { retry: () => void }) {
  return (
    <section>
      <h2>Não foi possível abrir esta página</h2>
      <CollectionState state="error" />
      <button type="button" onClick={retry}>
        Tentar novamente
      </button>
    </section>
  );
}
