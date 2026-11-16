'use client';
import { Button } from '@/components/ui/button';
import { CollectionState } from '@/components/collection-state';
import { PageHeader } from '@/components/page-layout';
export default function ErrorBoundary({ retry }: { retry: () => void }) {
  return (
    <section className="section-group stack">
      <PageHeader title="Não foi possível abrir esta página" />
      <CollectionState state="error" />
      <Button variant="outline" type="button" onClick={retry}>
        Tentar novamente
      </Button>
    </section>
  );
}
