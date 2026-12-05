import React, { useState } from 'react';
import { ArrowRight, Eye, EyeOff, Loader2 } from 'lucide-react';
import type { AuthUser } from '../types';

interface AuthViewProps {
  onAuthenticated: (payload: { user: AuthUser; token: string; expiresAt: number }) => void;
}

export const AuthView: React.FC<AuthViewProps> = ({ onAuthenticated }) => {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    setError(null);
    setLoading(true);

    try {
      const endpoint = mode === 'signup' ? '/api/auth/signup' : '/api/auth/signin';
      const body =
        mode === 'signup'
          ? { name: name.trim(), email: email.trim(), password }
          : { email: email.trim(), password };

      const res = await fetch(endpoint, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'nova-client',
        },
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

      onAuthenticated({
        user: data.user,
        token: data.token,
        expiresAt: data.expiresAt || Date.now() + 15 * 60 * 1000,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to complete request.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 h-dvh min-h-[-webkit-fill-available] w-full nova-atmosphere-dark text-white overflow-y-auto nova-scroll flex flex-col justify-center items-center pt-[max(24px,env(safe-area-inset-top))] pb-[max(24px,env(safe-area-inset-bottom))] pl-[max(20px,env(safe-area-inset-left))] pr-[max(20px,env(safe-area-inset-right))]">
      {/* Soft Diagonal Atmospheric Sheen */}
      <div
        aria-hidden="true"
        className="nova-diagonal-sheen pointer-events-none fixed -top-1/4 -left-1/4 w-[140vw] h-[75vh] bg-[linear-gradient(135deg,rgba(30,58,138,0.28)_0%,rgba(37,99,235,0.16)_30%,rgba(30,64,175,0.06)_60%,transparent_85%)] blur-3xl"
      />
      <div aria-hidden="true" className="nova-grain fixed inset-0" />

      <div className="relative z-10 w-full max-w-md space-y-6 my-auto">
        <div className="text-center space-y-2 px-2">
          <h1 className="font-display text-3xl sm:text-4xl font-semibold tracking-tight text-white">
            {mode === 'signin' ? 'Welcome back.' : 'Create your account.'}
          </h1>
          <p className="text-sm text-white">
            {mode === 'signin'
              ? 'Sign in to access your conversations and personal memory.'
              : 'Sign up to keep your chats, files, and memory synced.'}
          </p>
        </div>

        <div className="rounded-3xl p-7 sm:p-8 space-y-6 bg-white/[0.05] border border-white/20 shadow-[0_24px_50px_-12px_rgba(0,0,0,0.65),inset_0_1px_1px_rgba(255,255,255,0.4)] backdrop-blur-2xl">
          {/* Mode Switcher */}
          <div className="grid grid-cols-2 p-1 rounded-2xl bg-white/[0.04] border border-white/12 backdrop-blur-md">
            <button
              type="button"
              onClick={() => {
                setMode('signin');
                setError(null);
              }}
              className={`min-h-[42px] rounded-xl text-sm font-medium transition-all cursor-pointer ${
                mode === 'signin'
                  ? 'bg-white/18 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.45),0_2px_8px_rgba(0,0,0,0.25)] border border-white/25 backdrop-blur-lg'
                  : 'text-white/60 hover:text-white hover:bg-white/[0.04]'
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
                  ? 'bg-white/18 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.45),0_2px_8px_rgba(0,0,0,0.25)] border border-white/25 backdrop-blur-lg'
                  : 'text-white/60 hover:text-white hover:bg-white/[0.04]'
              }`}
            >
              Sign up
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'signup' && (
              <div>
                <label className="block text-xs font-medium text-white mb-1.5">Name</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Your name"
                  autoComplete="name"
                  className="w-full min-h-[46px] rounded-xl px-4 text-sm text-white placeholder:text-white/35 bg-white/[0.04] border border-white/15 hover:border-white/25 focus:border-white/50 focus:bg-white/[0.08] focus:outline-none backdrop-blur-sm transition-all"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-white mb-1.5">Email</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                autoComplete="email"
                className="w-full min-h-[46px] rounded-xl px-4 text-sm text-white placeholder:text-white/35 bg-white/[0.04] border border-white/15 hover:border-white/25 focus:border-white/50 focus:bg-white/[0.08] focus:outline-none backdrop-blur-sm transition-all"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-white mb-1.5">Password</label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={mode === 'signup' ? 'At least 6 characters' : 'Enter your password'}
                  autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                  className="w-full min-h-[46px] rounded-xl pl-4 pr-11 text-sm text-white placeholder:text-white/35 bg-white/[0.04] border border-white/15 hover:border-white/25 focus:border-white/50 focus:bg-white/[0.08] focus:outline-none backdrop-blur-sm transition-all"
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

            {error && (
              <div className="rounded-xl nova-error-box px-4 py-2.5 text-xs text-center">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full min-h-[48px] rounded-xl text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-all cursor-pointer bg-white/[0.12] hover:bg-white/[0.20] active:scale-[0.985] disabled:opacity-50 border border-white/30 shadow-[inset_0_1px_1px_rgba(255,255,255,0.6),0_6px_20px_rgba(0,0,0,0.35)] backdrop-blur-xl"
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
