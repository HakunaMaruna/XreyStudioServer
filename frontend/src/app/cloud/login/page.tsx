// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
'use client';
import { Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useLang } from '../../../lib/i18n';
import { APP_VERSION } from '../../../lib/version';
import { cloudApi, isCloudConfigured, installationId, setCloudToken } from '../../../lib/cloud-api';
import { Icon } from '../../../components/icons';
import { Alert, Button, Card, Field } from '../../../components/ui';

function CloudAuthClient() {
  const { t, lang, toggle: toggleLang } = useLang();
  const router = useRouter();
  const params = useSearchParams();
  const linkTarget = params.get('link') || '';

  const [mode, setMode] = useState<'login' | 'register'>(linkTarget ? 'register' : 'login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const configured = isCloudConfigured();

  useEffect(() => {
    if (!linkTarget) return;
    // When arriving from a panel, store the target installation id immediately.
    try { localStorage.setItem('xss_installation_id', linkTarget); } catch { /* ignore */ }
  }, [linkTarget]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const path = mode === 'login' ? '/api/cloud/auth/login' : '/api/cloud/auth/register';
      const payload = mode === 'login' ? { email, password } : { email, password, name: name || undefined };
      const data = await cloudApi.post(path, payload);
      setCloudToken(data.accessToken);
      if (linkTarget) {
        // Bind this installation to the fresh account, then return to the panel.
        const code = await cloudApi.post('/api/cloud/link/generate', { installationId: installationId() });
        sessionStorage.setItem('xss_link_code', code.code);
        router.push(`/account?cloudLink=${encodeURIComponent(code.code)}`);
      } else {
        router.push('/cloud/account');
      }
    } catch (err: any) {
      setError(err.message || t.cloudAuthError);
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="relative mx-auto flex min-h-screen max-w-md flex-col justify-center px-4 py-10">
      <div className="mb-6 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <img src="/logo.png" alt="XreyStudio" className="h-8 w-8 rounded-full object-contain" />
          <div>
            <p className="text-[13px] font-semibold text-fg">XreyStudio Cloud</p>
            <p className="text-[10px] font-medium uppercase tracking-[0.12em] text-subtle">{t.cloudTitle}</p>
          </div>
        </div>
        <button type="button" onClick={toggleLang} className="rounded-lg border border-line bg-surface-2 px-2.5 py-1.5 text-[11px] font-medium text-muted hover:text-fg">{lang.toUpperCase()}</button>
      </div>

      <Card className="space-y-4">
        {!configured && <Alert>{t.cloudNotConfigured}</Alert>}
        <div className="flex gap-2">
          {(['login', 'register'] as const).map((value) => (
            <button key={value} type="button" onClick={() => { setMode(value); setError(''); }}
              className={`flex-1 rounded-lg border px-3 py-2 text-xs font-medium transition ${mode === value ? 'border-brand/50 bg-brand/10 text-brand' : 'border-line bg-surface-2 text-muted hover:text-fg'}`}>
              {value === 'login' ? t.signIn : t.cloudRegister}
            </button>
          ))}
        </div>

        <form onSubmit={submit} className="space-y-3">
          {mode === 'register' && (
            <Field label={t.name}>
              <input className="field" value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
          )}
          <Field label={t.email}>
            <input type="email" className="field" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </Field>
          <Field label={t.password} hint={mode === 'register' ? t.cloudPasswordHint : undefined}>
            <input type="password" className="field" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={mode === 'register' ? 8 : 1} />
          </Field>
          {error && <Alert>{error}</Alert>}
          <Button type="submit" variant="primary" className="w-full" loading={loading} disabled={!configured}>
            {mode === 'login' ? t.signIn : t.cloudRegister}
          </Button>
        </form>
        <p className="text-center text-[11px] text-subtle">{t.cloudAuthHint}</p>
      </Card>
      <p className="mt-5 text-center text-[10px] text-subtle">© 2026 XreyStudio · v{APP_VERSION}</p>
    </main>
  );
}

export default function CloudAuthPage() {
  return (
    <Suspense fallback={<main className="grid min-h-screen place-items-center p-6 text-xs text-subtle">…</main>}>
      <CloudAuthClient />
    </Suspense>
  );
}
