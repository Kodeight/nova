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
      {/* Animated Diagonal Lighter-Blue Atmospheric Glows */}
      <div
        aria-hidden="true"
        className="nova-diagonal-sheen pointer-events-none fixed -top-1/4 -left-1/4 w-[140vw] h-[75vh] bg-[linear-gradient(135deg,rgba(147,197,253,0.32)_0%,rgba(96,165,250,0.28)_28%,rgba(59,130,246,0.18)_54%,transparent_80%)] blur-3xl"
      />
      <div
        aria-hidden="true"
        className="nova-ambient-glow pointer-events-none fixed inset-x-0 -top-24 h-[60vh] bg-[radial-gradient(65%_72%_at_28%_18%,rgba(125,211,252,0.28),rgba(59,130,246,0.18)_45%,transparent_75%)] blur-2xl"
      />
      <div aria-hidden="true" className="nova-grain fixed inset-0" />

      <div className="relative z-10 w-full max-w-md space-y-6 my-auto">
        <div className="text-center space-y-2 px-2">
          <h1 className="font-display text-3xl sm:text-4xl font-semibold tracking-tight">
            {mode === 'signin' ? 'Welcome back.' : 'Create your account.'}
          </h1>
          <p className="text-sm text-white/70">
            {mode === 'signin'
              ? 'Sign in to access your conversations and personal memory.'
              : 'Sign up to keep your chats, files, and memory synced.'}
          </p>
        </div>

        <div className="rounded-[50px] liquid-glass p-6 sm:p-8 space-y-5">
          {/* Mode Switcher */}
          <div className="grid grid-cols-2 p-1.5 rounded-[50px] liquid-glass-subtle">
            <button
              type="button"
              onClick={() => {
                setMode('signin');
                setError(null);
              }}
              className={`min-h-[42px] rounded-[50px] text-sm font-medium transition-colors cursor-pointer ${
                mode === 'signin'
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-white'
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
              className={`min-h-[42px] rounded-[50px] text-sm font-medium transition-colors cursor-pointer ${
                mode === 'signup'
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Sign up
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'signup' && (
              <div>
                <label className="block text-xs text-slate-400 mb-1.5 px-3">Name</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Your name"
                  autoComplete="name"
                  className="w-full min-h-[48px] rounded-[50px] liquid-glass-subtle px-5 text-sm text-white placeholder:text-slate-500 outline-none focus:border-blue-500/70 transition-colors"
                />
              </div>
            )}

            <div>
              <label className="block text-xs text-slate-400 mb-1.5 px-3">Email</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                autoComplete="email"
                className="w-full min-h-[48px] rounded-[50px] liquid-glass-subtle px-5 text-sm text-white placeholder:text-slate-500 outline-none focus:border-blue-500/70 transition-colors"
              />
            </div>

            <div>
              <label className="block text-xs text-slate-400 mb-1.5 px-3">Password</label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={mode === 'signup' ? 'At least 6 characters' : 'Enter your password'}
                  autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                  className="w-full min-h-[48px] rounded-[50px] liquid-glass-subtle pl-5 pr-12 text-sm text-white placeholder:text-slate-500 outline-none focus:border-blue-500/70 transition-colors"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((s) => !s)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 min-h-[36px] min-w-[36px] flex items-center justify-center rounded-full text-slate-400 hover:text-white cursor-pointer"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {error && (
              <div className="rounded-[50px] border border-rose-500/35 bg-rose-950/40 px-5 py-3 text-xs text-rose-200 text-center">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full min-h-[50px] rounded-[50px] bg-blue-600 hover:bg-blue-500 active:scale-[0.99] disabled:opacity-50 text-white text-sm font-medium inline-flex items-center justify-center gap-2 transition-all cursor-pointer shadow-lg shadow-blue-600/25"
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
