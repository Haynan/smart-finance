'use client';
import { PrivateLink as Link } from '@/components/private-link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useState, useTransition } from 'react';
import { HiddenValues } from './privacy';
import { Button } from './ui/button';
import { Icon, type IconName } from './ui/icon';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from './ui/dialog';
import { navigation } from './navigation';
import { PeriodField } from './financial-fields';
import { formatPeriod, parsePeriod } from '@/domain/dates/civil';

import { shellQuery } from '@/domain/navigation';

const navIcons: Record<string, IconName> = {
  '': 'home',
  lancamentos: 'transactions',
  contas: 'wallet',
  importacoes: 'upload',
  compromissos: 'calendar',
  conciliacao: 'check',
  acerto: 'balance',
  relatorios: 'chart',
  configuracoes: 'settings',
};

export function AppShell({
  children,
  displayName,
  period,
  synthetic,
}: {
  children: React.ReactNode;
  displayName: string;
  period: string;
  synthetic: boolean;
}) {
  const path = usePathname();
  const router = useRouter();
  const query = useSearchParams();
  const hidden = query.get('ocultar') === '1';
  const privacyLabel = hidden ? 'Mostrar valores' : 'Ocultar valores';
  const [pending, startTransition] = useTransition();
  const [periodError, setPeriodError] = useState('');
  const rawPeriod = query.get('periodo') ?? period;
  let shownPeriod = rawPeriod;
  let invalidPeriod = false;
  try {
    shownPeriod = formatPeriod(rawPeriod);
  } catch {
    invalidPeriod = true;
  }
  const current = navigation.find(
    (n) => n.href === path || (n.href !== '/app' && path.startsWith(`${n.href}/`)),
  );
  function update(key: string, value: string) {
    // Ocultar muda o histórico antes de o Next atualizar useSearchParams.
    const params = new URLSearchParams(window.location.search);
    params.set(key, value);
    const url = `${path}?${params.toString()}`;
    if (key === 'ocultar') window.history.replaceState(null, '', url);
    else startTransition(() => router.replace(url, { scroll: false }));
  }
  const globalQuery = shellQuery({
    periodo: query.get('periodo') ?? undefined,
    perspectiva: query.get('perspectiva') ?? undefined,
    ocultar: hidden ? '1' : undefined,
  });
  const href = (url: string) => (globalQuery ? url + '?' + globalQuery : url);
  const navLink = (item: (typeof navigation)[number], mobile = false) => (
    <Link
      key={item.href}
      href={href(item.href)}
      aria-current={current?.href === item.href ? 'page' : undefined}
    >
      <Icon name={navIcons[item.slug] ?? 'home'} />
      <span>{mobile ? item.mobile : item.label}</span>
    </Link>
  );
  return (
    <HiddenValues value={hidden}>
      <div className="workspace">
        <a href="#conteudo" className="skip-link">
          Pular para o conteúdo
        </a>
        <aside className="desktop-sidebar">
          <p className="brand">
            Finanças
            <br />
            do Casal
          </p>
          <nav aria-label="Navegação principal">
            {navigation.filter((n) => n.slug !== 'configuracoes').map((n) => navLink(n))}
          </nav>
          <div className="desktop-footer">
            {navLink(navigation[navigation.length - 1])}
            <div className="desktop-account">
              <p className="workspace-user">{displayName}</p>
              <form action="/auth/logout" method="post">
                <Button variant="outline" size="icon" aria-label="Sair" title="Sair">
                  <Icon name="logout" />
                </Button>
              </form>
            </div>
          </div>
        </aside>
        <main id="conteudo" tabIndex={-1} className="workspace-main">
          <header className="page-header">
            <div className="page-heading">
              <div className="workspace-location">
                <p className="workspace-context" aria-label="Seção atual">
                  {current?.label ?? 'Seu espaço'}
                </p>
                {synthetic && (
                  <span
                    className="environment-note"
                    aria-label="Dados sintéticos · nenhuma conta pessoal conectada"
                  >
                    Sintético
                  </span>
                )}
              </div>
              <Button
                variant="outline"
                size="icon"
                aria-label={privacyLabel}
                title={privacyLabel}
                aria-pressed={hidden}
                onClick={() => update('ocultar', hidden ? '0' : '1')}
              >
                <Icon name={hidden ? 'eye' : 'eye-off'} />
              </Button>
            </div>
            <div className="page-filters">
              <PeriodField
                key={rawPeriod}
                id="page-period"
                label="Período"
                defaultValue={shownPeriod}
                error={periodError || (invalidPeriod ? 'Use MM/aaaa.' : undefined)}
                required
                onBlur={(e) => {
                  try {
                    const value = parsePeriod(e.target.value);
                    setPeriodError('');
                    update('periodo', value);
                  } catch {
                    setPeriodError('Use MM/aaaa com um mês válido.');
                  }
                }}
              />
              <label>
                Perspectiva
                <select
                  aria-label="Perspectiva"
                  value={query.get('perspectiva') ?? 'casal'}
                  onChange={(e) => update('perspectiva', e.target.value)}
                >
                  <option value="casal">Casal</option>
                  <option value="a">Integrante A</option>
                  <option value="b">Integrante B</option>
                </select>
              </label>
            </div>
            {pending && <p role="status">Atualizando visualização…</p>}
          </header>
          {children}
        </main>
        <nav aria-label="Navegação mobile" className="mobile-bar">
          {navigation.filter((n) => n.mobile).map((n) => navLink(n, true))}
          <Dialog>
            <DialogTrigger asChild>
              <Button
                variant="ghost"
                aria-current={current && !current.mobile ? 'page' : undefined}
              >
                <Icon name="more" />
                <span>Mais</span>
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Mais opções</DialogTitle>
                <DialogDescription>Outras funções do seu espaço compartilhado.</DialogDescription>
              </DialogHeader>
              <nav aria-label="Outras funções" className="more-links">
                {navigation
                  .filter((n) => !n.mobile)
                  .map((n) => (
                    <DialogClose key={n.href} asChild>
                      <Link
                        href={href(n.href)}
                        aria-current={current?.href === n.href ? 'page' : undefined}
                      >
                        <Icon name={navIcons[n.slug] ?? 'home'} />
                        <span>{n.label}</span>
                      </Link>
                    </DialogClose>
                  ))}
              </nav>
              <div className="more-account">
                <p className="workspace-user">{displayName}</p>
                <form action="/auth/logout" method="post">
                  <Button variant="outline" size="icon" aria-label="Sair" title="Sair">
                    <Icon name="logout" />
                  </Button>
                </form>
              </div>
            </DialogContent>
          </Dialog>
        </nav>
      </div>
    </HiddenValues>
  );
}
