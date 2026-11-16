'use client';
import { Button } from '@/components/ui/button';
import { CollectionState } from '@/components/collection-state';
export default function ErrorBoundary({ retry }: { retry: () => void }) {
  return (
    <section className="section-group stack">
      <h2>Não foi possível abrir esta página</h2>
      <CollectionState state="error" />
      <Button variant="outline" type="button" onClick={retry}>
        Tentar novamente
      </Button>
    </section>
  );
}
