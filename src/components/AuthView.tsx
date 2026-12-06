import React, { useEffect, useState } from 'react';
import { ArrowRight, Check, Eye, EyeOff, Loader2 } from 'lucide-react';
import { getNovaRequestHeaders, getRememberedLogin, saveRememberedLogin } from '../lib/authClient';
import type { AuthUser } from '../types';
import { AmbientBackdrop } from './AmbientBackdrop';
import { ErrorNotice } from './ErrorNotice';

interface AuthViewProps {
  initialEmail?: string;
  sessionNotice?: string | null;
  onClearNotice?: () => void;
  onAuthenticated: (payload: { user: AuthUser; token: string; expiresAt: number }) => void;
}

interface PasswordCredentialConstructor {
  new (data: { id: string; password: string; name?: string }): Credential;
}

export const AuthView: React.FC<AuthViewProps> = ({
  initialEmail,
  sessionNotice,
  onClearNotice,
  onAuthenticated,
}) => {
  const initialRemembered = getRememberedLogin();
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [name, setName] = useState('');
  const [email, setEmail] = useState(initialEmail || initialRemembered.email);
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(initialRemembered.rememberMe);
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (initialEmail) {
      setEmail((prev) => prev || initialEmail);
    }
  }, [initialEmail]);

  // Silent browser Credential Management lookup (never blocks or shows intrusive UI)
  useEffect(() => {
    if (mode !== 'signin' || !rememberMe) return;
    if (typeof navigator === 'undefined' || !navigator.credentials?.get) return;
    let cancelled = false;
    (async () => {
      try {
        const cred = (await navigator.credentials.get({
          password: true,
          mediation: 'silent',
        } as CredentialRequestOptions)) as (Credential & { password?: string }) | null;
        if (!cancelled && cred && cred.id) {
          setEmail((prev) => prev || cred.id);
          if (cred.password) {
            setPassword((prev) => prev || cred.password!);
          }
        }
      } catch {
        // Ignore if browser does not support PasswordCredential or silent mediation
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [mode, rememberMe]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    setError(null);
    setLoading(true);

    try {
      const cleanEmail = email.trim();
      const endpoint = mode === 'signup' ? '/api/auth/signup' : '/api/auth/signin';
      const body =
        mode === 'signup'
          ? { name: name.trim(), email: cleanEmail, password, rememberMe }
          : { email: cleanEmail, password, rememberMe };

      const headers = getNovaRequestHeaders({ 'Content-Type': 'application/json' });
      const res = await fetch(endpoint, {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify(body),
      });

      const data = (await res.json()) as {
        user?: AuthUser;
        token?: string;
        expiresAt?: number;
        error?: string;
      };

      if (!res.ok || !data.user || !data.token) {
        throw new Error(data.error || 'Authentication failed.');
      }

      saveRememberedLogin(data.user.email, rememberMe, data.user.name);

      // Offer native browser password-manager storage when Remember me is checked
      if (rememberMe && typeof window !== 'undefined' && typeof navigator !== 'undefined') {
        const PassCred = (window as unknown as { PasswordCredential?: PasswordCredentialConstructor })
          .PasswordCredential;
        if (PassCred && navigator.credentials?.store) {
          try {
            const credential = new PassCred({
              id: data.user.email,
              password,
              name: data.user.name,
            });
            await navigator.credentials.store(credential);
          } catch {
            // Non-critical if browser restricts credential storage
          }
        }
      }

      onAuthenticated({
        user: data.user,
        token: data.token,
        expiresAt: data.expiresAt || Date.now() + 60 * 60 * 1000,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to complete request.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 w-full nova-atmosphere-dark text-white overflow-y-auto nova-scroll flex flex-col justify-center items-center pt-[max(28px,calc(env(safe-area-inset-top)+20px))] pb-[max(20px,env(safe-area-inset-bottom))] pl-[max(20px,env(safe-area-inset-left))] pr-[max(20px,env(safe-area-inset-right))]">
      <AmbientBackdrop variant="dark" />

      <div className="relative z-10 w-full max-w-sm space-y-7 my-auto">
        <div className="text-center space-y-2">
          <h1 className="font-display text-3xl sm:text-4xl font-semibold tracking-tight text-white">
            {mode === 'signin' ? 'Welcome back.' : 'Create your account.'}
          </h1>
          <p className="text-sm text-slate-300">
            {mode === 'signin'
              ? 'Sign in to access your conversations and personal memory.'
              : 'Sign up to keep your chats, files, and memory synced.'}
          </p>
        </div>

        {sessionNotice && !error && (
          <ErrorNotice
            variant="compact"
            tone="warning"
            title="Verify session on this device"
            message={sessionNotice}
            onDismiss={onClearNotice}
            isLight={false}
          />
        )}

        <div className="space-y-5">
          {/* Mode Switcher */}
          <div className="grid grid-cols-2 p-1 rounded-2xl bg-[#13161F]/80 border border-white/10 backdrop-blur-md">
            <button
              type="button"
              onClick={() => {
                setMode('signin');
                setError(null);
              }}
              className={`min-h-[42px] rounded-xl text-sm font-medium transition-all cursor-pointer ${
                mode === 'signin'
                  ? 'bg-blue-600 text-white shadow-[0_4px_14px_rgba(37,99,235,0.4),inset_0_1px_0_rgba(255,255,255,0.22)] border border-blue-400/35'
                  : 'text-white/65 hover:text-white hover:bg-white/[0.04]'
              }`}
            >
              Sign in
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('signup');
                setError(null);
              }}
              className={`min-h-[42px] rounded-xl text-sm font-medium transition-all cursor-pointer ${
                mode === 'signup'
                  ? 'bg-blue-600 text-white shadow-[0_4px_14px_rgba(37,99,235,0.4),inset_0_1px_0_rgba(255,255,255,0.22)] border border-blue-400/35'
                  : 'text-white/65 hover:text-white hover:bg-white/[0.04]'
              }`}
            >
              Sign up
            </button>
          </div>

          <form method="post" autoComplete="on" onSubmit={handleSubmit} className="space-y-4">
            {mode === 'signup' && (
              <div>
                <label htmlFor="nova-name" className="block text-xs font-medium text-slate-200 mb-1.5">Name</label>
                <input
                  id="nova-name"
                  type="text"
                  name="name"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Your name"
                  autoComplete="name"
                  className="w-full min-h-[48px] rounded-2xl px-4 text-sm text-white placeholder:text-white/35 bg-[#1C202E]/90 border border-white/10 hover:border-white/20 focus:border-blue-400/75 focus:bg-[#1C202E] focus:outline-none backdrop-blur-sm transition-all"
                />
              </div>
            )}

            <div>
              <label htmlFor="nova-email" className="block text-xs font-medium text-slate-200 mb-1.5">Email</label>
              <input
                id="nova-email"
                type="email"
                name="username"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                autoComplete="username"
                className="w-full min-h-[48px] rounded-2xl px-4 text-sm text-white placeholder:text-white/35 bg-[#1C202E]/90 border border-white/10 hover:border-white/20 focus:border-blue-400/75 focus:bg-[#1C202E] focus:outline-none backdrop-blur-sm transition-all"
              />
            </div>

            <div>
              <label htmlFor="nova-password" className="block text-xs font-medium text-slate-200 mb-1.5">Password</label>
              <div className="relative">
                <input
                  id="nova-password"
                  type={showPassword ? 'text' : 'password'}
                  name="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={mode === 'signup' ? 'At least 6 characters' : 'Enter your password'}
                  autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                  className="w-full min-h-[48px] rounded-2xl pl-4 pr-11 text-sm text-white placeholder:text-white/35 bg-[#1C202E]/90 border border-white/10 hover:border-white/20 focus:border-blue-400/75 focus:bg-[#1C202E] focus:outline-none backdrop-blur-sm transition-all"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((s) => !s)}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-white/60 hover:text-white cursor-pointer"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <label className="flex items-center gap-2.5 pt-0.5 cursor-pointer select-none group">
              <button
                type="button"
                role="checkbox"
                aria-checked={rememberMe}
                onClick={() => setRememberMe((v) => !v)}
                className={`w-5 h-5 rounded-md border flex items-center justify-center transition-all cursor-pointer shrink-0 ${
                  rememberMe
                    ? 'bg-blue-500/80 border-blue-300/70 text-white shadow-[0_0_12px_rgba(59,130,246,0.35)]'
                    : 'bg-[#1C202E]/80 border-white/20 text-transparent hover:border-white/40'
                }`}
              >
                <Check className="w-3.5 h-3.5" strokeWidth={2.5} />
              </button>
              <span className="text-xs text-white/80 group-hover:text-white transition-colors">
                Remember me on this device
              </span>
            </label>

            {error && (
              <ErrorNotice
                variant="compact"
                title={mode === 'signin' ? 'Couldn’t sign in' : 'Couldn’t create account'}
                message={error}
                onDismiss={() => setError(null)}
                isLight={false}
              />
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full min-h-[48px] rounded-2xl text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-all cursor-pointer bg-blue-600 hover:bg-blue-500 active:bg-blue-700 active:scale-[0.985] disabled:opacity-50 border border-blue-400/30 shadow-[0_8px_24px_-4px_rgba(37,99,235,0.5),inset_0_1px_0_rgba(255,255,255,0.22)]"
            >
              {loading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{mode === 'signin' ? 'Signing in...' : 'Creating account...'}</span>
                </>
              ) : (
                <>
                  <span>{mode === 'signin' ? 'Sign in' : 'Create account'}</span>
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};
