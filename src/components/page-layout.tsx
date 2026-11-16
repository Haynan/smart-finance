import { useId, type ReactNode } from 'react';
import { cn } from 'cn';

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="page-title">
      <div>
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </header>
  );
}

export function ContentPanel({
  title,
  description,
  actions,
  flush = false,
  children,
  className,
}: {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  flush?: boolean;
  children: ReactNode;
  className?: string;
}) {
  const titleId = useId();
  return (
    <section
      className={cn('content-panel', className)}
      data-flush={flush}
      aria-labelledby={title ? titleId : undefined}
    >
      {(title || description || actions) && (
        <header className="content-panel-header">
          <div>
            {title && <h2 id={titleId}>{title}</h2>}
            {description && <p>{description}</p>}
          </div>
          {actions && <div className="page-actions">{actions}</div>}
        </header>
      )}
      <div className="content-panel-body">{children}</div>
    </section>
  );
}
