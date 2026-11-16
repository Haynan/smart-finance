'use client';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { OfflineContext } from './connectivity';

function subscribe(change: () => void) {
  window.addEventListener('online', change);
  window.addEventListener('offline', change);
  return () => {
    window.removeEventListener('online', change);
    window.removeEventListener('offline', change);
  };
}
export function PwaRuntime({ children }: { children: React.ReactNode }) {
  const offline = useSyncExternalStore(
    subscribe,
    () => !navigator.onLine,
    () => false,
  );
  const [unavailable, setUnavailable] = useState(false);
  const supported = useSyncExternalStore(
    subscribe,
    () => 'serviceWorker' in navigator,
    () => true,
  );
  useEffect(() => {
    if ('serviceWorker' in navigator)
      void navigator.serviceWorker
        .register('/sw.js', { scope: '/', updateViaCache: 'none' })
        .catch(() => setUnavailable(true));
    // Impede mostrar uma página privada restaurada antes da revalidação da sessão.
    const hide = () => {
      document.documentElement.hidden = true;
    };
    const show = (event: PageTransitionEvent) => {
      if (event.persisted) window.location.reload();
      else document.documentElement.hidden = false;
    };
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', show);
    return () => {
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', show);
    };
  }, []);
  return (
    <OfflineContext value={offline}>
      <div hidden={offline} inert={offline}>
        {children}
      </div>
      {offline && (
        <main>
          <div role="alert" className="surface stack">
            <h1>Sem conexão</h1>
            <p>
              Nenhuma alteração pode ser salva. Seus campos serão preservados enquanto esta página
              estiver aberta; reconecte antes de continuar.
            </p>
          </div>
        </main>
      )}
      {(unavailable || !supported) && !offline && (
        <p role="status">
          Instalação offline indisponível neste navegador. O acesso online continua disponível.
        </p>
      )}
    </OfflineContext>
  );
}
