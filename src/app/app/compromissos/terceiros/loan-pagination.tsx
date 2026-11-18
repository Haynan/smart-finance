import { PrivateLink } from '@/components/private-link';
import { Button } from '@/components/ui/button';

export const loanPageSize = 20;
export function readLoanPage(value: string | string[] | undefined) {
  return typeof value === 'string' && /^[1-9][0-9]{0,4}$/.test(value) ? Number(value) : 1;
}

export function LoanPagination({
  page,
  last,
  href,
  label,
}: {
  page: number;
  last: number;
  href: (page: number) => string;
  label: string;
}) {
  if (last <= 1) return null;
  return (
    <nav className="pagination" aria-label={label}>
      {page > 1 ? (
        <Button asChild variant="outline">
          <PrivateLink href={href(page - 1)}>Página anterior</PrivateLink>
        </Button>
      ) : (
        <Button disabled variant="outline">
          Página anterior
        </Button>
      )}
      <span>
        Página {page} de {last}
      </span>
      {page < last ? (
        <Button asChild variant="outline">
          <PrivateLink href={href(page + 1)}>Próxima página</PrivateLink>
        </Button>
      ) : (
        <Button disabled variant="outline">
          Próxima página
        </Button>
      )}
    </nav>
  );
}
