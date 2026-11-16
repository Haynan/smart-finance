'use client';
import { Button } from '@/components/ui/button';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { createAuthBrowser } from '@/lib/auth/browser';

type Factor = { id: string; friendly_name?: string };
type Enrollment = { id: string; qr: string; secret: string };

export function Mfa() {
  const router = useRouter();
  const [client] = useState(createAuthBrowser);
  const [factors, setFactors] = useState<Factor[]>([]);
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [aal2, setAal2] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [code, setCode] = useState('');
  const [selected, setSelected] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    async function load() {
      const [listed, assurance] = await Promise.all([
        client.auth.mfa.listFactors(),
        client.auth.mfa.getAuthenticatorAssuranceLevel(),
      ]);
      if (!active) return;
      if (listed.error || assurance.error)
        setError('Não foi possível carregar a segurança. Entre novamente.');
      else {
        setFactors(listed.data.totp);
        setSelected(listed.data.totp[0]?.id ?? '');
        setAal2(assurance.data.currentLevel === 'aal2');
      }
      setLoading(false);
    }
    void load().catch(() => {
      if (active) {
        setError('Serviço indisponível. Tente novamente.');
        setLoading(false);
      }
    });
    return () => {
      active = false;
    };
  }, [client]);

  async function operate(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch {
      setError('Não foi possível concluir. Confira o código e tente novamente.');
    } finally {
      setBusy(false);
    }
  }
  async function enroll() {
    await operate(async () => {
      const result = await client.auth.mfa.enroll({
        factorType: 'totp',
        friendlyName: `Autenticador ${new Date().toISOString()}`,
        issuer: 'Finanças do Casal',
      });
      if (result.error) throw result.error;
      setEnrollment({
        id: result.data.id,
        qr: result.data.totp.qr_code.trimEnd(),
        secret: result.data.totp.secret,
      });
      setCode('');
      setCopied(false);
    });
  }
  async function cancel() {
    if (!enrollment) return;
    await operate(async () => {
      const { error } = await client.auth.mfa.unenroll({ factorId: enrollment.id });
      if (error) throw error;
      setEnrollment(null);
      setCode('');
    });
  }
  async function copySecret() {
    if (!enrollment) return;
    try {
      await navigator.clipboard.writeText(enrollment.secret);
      setCopied(true);
    } catch {
      setError('Não foi possível copiar a chave. Use o QR ou acesse em HTTPS.');
    }
  }
  async function verify(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!/^\d{6}$/.test(code)) {
      setError('Informe os seis dígitos do autenticador.');
      return;
    }
    await operate(async () => {
      const { error } = await client.auth.mfa.challengeAndVerify({
        factorId: enrollment?.id ?? selected,
        code,
      });
      if (error) throw error;
      setEnrollment(null);
      setCode('');
      router.replace('/app');
      router.refresh();
    });
  }
  async function remove(id: string) {
    if (!aal2 || factors.length < 2) return;
    await operate(async () => {
      const { error } = await client.auth.mfa.unenroll({ factorId: id });
      if (error) throw error;
      const remaining = factors.filter((f) => f.id !== id);
      setFactors(remaining);
      if (selected === id) setSelected(remaining[0]?.id ?? '');
    });
  }
  if (loading) return <p role="status">Carregando segurança…</p>;
  return (
    <section className="section-group stack" aria-labelledby="totp-title">
      <h2 id="totp-title">Autenticador TOTP</h2>
      {error && <p role="alert">{error}</p>}
      <p>
        {aal2
          ? 'Segundo fator confirmado nesta sessão.'
          : 'Confirme o segundo fator para acessar os dados financeiros.'}
      </p>
      {enrollment && (
        <>
          <p>
            Escaneie o QR com seu autenticador ou copie a chave para cadastro manual. A chave fica
            disponível somente durante este cadastro.
          </p>
          <Image
            unoptimized
            src={enrollment.qr}
            alt="QR para cadastrar o autenticador TOTP"
            width={240}
            height={240}
          />
          <Button
            variant="outline"
            type="button"
            data-testid="totp-copy"
            onClick={copySecret}
            disabled={busy}
          >
            Copiar chave para cadastro manual
          </Button>
          {copied && <p role="status">Chave copiada. Cole no seu autenticador.</p>}
          <Button variant="outline" type="button" onClick={cancel} disabled={busy}>
            Cancelar cadastro
          </Button>
        </>
      )}
      {(enrollment || factors.length > 0) && (
        <form className="form-panel" onSubmit={verify}>
          {!enrollment && (
            <>
              <label htmlFor="factor">Autenticador</label>
              <select id="factor" value={selected} onChange={(e) => setSelected(e.target.value)}>
                {factors.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.friendly_name ?? 'Autenticador cadastrado'}
                  </option>
                ))}
              </select>
            </>
          )}
          <label htmlFor="totp-code">Código de seis dígitos</label>
          <input
            id="totp-code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            maxLength={6}
            required
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
          <Button disabled={busy}>Confirmar segundo fator</Button>
        </form>
      )}
      {!enrollment && (factors.length === 0 || aal2) && (
        <Button disabled={busy} onClick={enroll}>
          {factors.length ? 'Cadastrar substituto' : 'Cadastrar autenticador'}
        </Button>
      )}
      {aal2 && factors.length > 1 && (
        <>
          <p>Remova o autenticador antigo somente depois de confirmar o substituto.</p>
          {factors.map((f) => (
            <Button disabled={busy} key={f.id} onClick={() => remove(f.id)}>
              Remover {f.friendly_name ?? 'autenticador'}
            </Button>
          ))}
        </>
      )}
      {aal2 && (
        <p>
          <Link href="/app">Continuar</Link>
        </p>
      )}
    </section>
  );
}
