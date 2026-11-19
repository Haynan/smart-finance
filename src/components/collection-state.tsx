import type { ComponentProps } from 'react';

export function CollectionState({
  state,
  message,
  ...props
}: {
  state: 'loading' | 'empty' | 'error' | 'stale' | 'missing';
  message?: string;
} & Pick<ComponentProps<'p'>, 'ref' | 'tabIndex'>) {
  const messages = {
    loading: 'Carregando registros…',
    empty:
      'Nenhum registro corresponde aos filtros. Revise os filtros ou volte após registrar uma alteração.',
    error: 'Não foi possível consultar os registros. Tente novamente; nenhuma alteração foi feita.',
    stale:
      'Sincronização atrasada. Os dados podem estar desatualizados; confira a última atualização antes de decidir.',
    missing: 'Dado não disponível. Informe e confirme os dados antes de usar este resultado.',
  };
  return (
    <p
      {...props}
      className="collection-state"
      data-state={state}
      role={state === 'error' ? 'alert' : 'status'}
      aria-busy={state === 'loading' ? true : undefined}
    >
      {message ?? messages[state]}
    </p>
  );
}
