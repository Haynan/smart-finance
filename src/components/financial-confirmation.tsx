'use client';
import { useRef, useState } from 'react';
import { Button } from './ui/button';
import { Icon } from './ui/icon';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from './ui/dialog';
type Result = { ok: true } | { ok: false; message: string };
export function FinancialConfirmation({
  triggerLabel,
  title,
  children,
  onConfirm,
  beforeOpen,
  focusAfterSuccess,
}: {
  triggerLabel: string;
  title: string;
  children: React.ReactNode;
  onConfirm: () => Promise<Result>;
  beforeOpen?: () => Promise<boolean>;
  focusAfterSuccess?: React.RefObject<HTMLElement | null>;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);
  const confirmed = useRef(false);
  const sending = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  async function confirm() {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError('');
    setSuccess(false);
    try {
      const result = await onConfirm();
      if (result.ok) {
        confirmed.current = true;
        setSuccess(true);
        setOpen(false);
      } else setError(result.message);
    } catch {
      setError('Não foi possível concluir. Tente novamente.');
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>
          <Button
            type="button"
            size="icon"
            aria-label={triggerLabel}
            title={triggerLabel}
            disabled={busy}
            onClick={async (event) => {
              confirmed.current = false;
              if (beforeOpen) {
                event.preventDefault();
                if (await beforeOpen()) setOpen(true);
              }
            }}
          >
            <Icon name="eye" />
          </Button>
        </DialogTrigger>
        <DialogContent
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            heading.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            if (confirmed.current && focusAfterSuccess?.current) {
              event.preventDefault();
              focusAfterSuccess.current.focus();
            }
          }}
        >
          <DialogHeader>
            <DialogTitle ref={heading} tabIndex={-1}>
              {title}
            </DialogTitle>
            <DialogDescription>Confira o efeito da alteração antes de confirmar.</DialogDescription>
          </DialogHeader>
          <div className="confirmation-body stack">{children}</div>
          {error && <p role="alert">{error}</p>}
          {busy && (
            <p role="status">Enviando a alteração. Fechar esta janela não cancela o envio.</p>
          )}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" disabled={busy}>
                Cancelar
              </Button>
            </DialogClose>
            <Button type="button" onClick={confirm} disabled={busy}>
              {busy ? 'Confirmando…' : 'Confirmar'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {error && !open && <p role="alert">{error}</p>}
      {success && <p role="status">Alteração registrada.</p>}
      {busy && !open && <p role="status">Enviando a alteração…</p>}
    </>
  );
}
