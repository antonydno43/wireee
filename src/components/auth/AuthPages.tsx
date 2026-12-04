import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { ArrowRight, GitBranch, Lock, Mail, Moon, Sun, User } from 'lucide-react';
import { BRAND_CONFIG } from '../../config/brand';
import type { UserProfile } from '../../core/types';
import { apiFetch, setAuthToken } from '../../lib/api';
import { getSupabaseBrowserClient } from '../../lib/supabase-browser';
import { useRouter } from '../../lib/router';
import { useAppStore } from '../../stores/useAppStore';

const loginSchema = z.object({
  email: z.string().email('Enter a valid email address'),
  password: z.string().min(1, 'Password is required'),
});

// E6 — client-side password strength scoring (0–5):
// length >= 8 (+1), length >= 12 (+1), upper + lower case (+1),
// digit (+1), symbol (+1).
const PASSWORD_STRENGTH_SEGMENTS = [1, 2, 3, 4, 5];
const PASSWORD_STRENGTH_LABELS = ['Weak', 'Weak', 'Fair', 'Good', 'Strong', 'Excellent'];

function passwordStrengthScore(password: string): number {
  let score = 0;
  if (password.length >= 8) score += 1;
  if (password.length >= 12) score += 1;
  if (/[a-z]/.test(password) && /[A-Z]/.test(password)) score += 1;
  if (/\d/.test(password)) score += 1;
  if (/[^A-Za-z0-9]/.test(password)) score += 1;
  return score;
}

function passwordStrengthStyle(score: number): { bar: string; text: string } {
  if (score <= 1) return { bar: 'bg-rose-500', text: 'text-rose-600' };
  if (score === 2) return { bar: 'bg-amber-500', text: 'text-amber-600' };
  if (score === 3) return { bar: 'bg-sky-500', text: 'text-sky-600' };
  if (score === 4) return { bar: 'bg-emerald-500', text: 'text-emerald-500' };
  return { bar: 'bg-emerald-600', text: 'text-emerald-600' };
}

const signupSchema = z.object({
  fullName: z.string().min(2, 'Full name is required'),
  email: z.string().email('Enter a valid email address'),
  password: z.string().min(8, 'Password must be at least 8 characters'),
});

const forgotSchema = z.object({
  email: z.string().email('Enter a valid email address'),
});

const resetSchema = z.object({
  token: z.string().min(6, 'Reset token is required'),
  password: z.string().min(8, 'Password must be at least 8 characters'),
});

export function AuthPages({ mode }: { mode: 'login' | 'signup' | 'forgot' | 'reset' }) {
  const { navigate, search } = useRouter();
  const { setUser, theme, toggleTheme, addToast } = useAppStore();
  const [serverError, setServerError] = useState('');
  const [infoMessage, setInfoMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loginForm = useForm<z.infer<typeof loginSchema>>({ resolver: zodResolver(loginSchema) });
  const signupForm = useForm<z.infer<typeof signupSchema>>({ resolver: zodResolver(signupSchema) });
  const forgotForm = useForm<z.infer<typeof forgotSchema>>({ resolver: zodResolver(forgotSchema) });
  const urlToken = new URLSearchParams(search).get('token') || '';
  const resetForm = useForm<z.infer<typeof resetSchema>>({
    resolver: zodResolver(resetSchema),
    defaultValues: { token: urlToken, password: '' },
  });

  // E6 — live password strength meter value for the signup form
  const signupPassword = signupForm.watch('password') || '';
  const signupPasswordScore = passwordStrengthScore(signupPassword);
  const signupPasswordStyle = passwordStrengthStyle(signupPasswordScore);

  const fetchMeAndEnter = async () => {
    const me = await apiFetch<{ user: UserProfile }>('/api/auth/me');
    setUser(me.user);
    navigate('/dashboard', true);
  };

  const handleLogin = async (values: z.infer<typeof loginSchema>) => {
    setServerError('');
    setSubmitting(true);
    try {
      const sb = getSupabaseBrowserClient();
      if (sb) {
        // Production identity: Supabase Auth (JWT bearer tokens)
        const { data, error } = await sb.auth.signInWithPassword({
          email: values.email,
          password: values.password,
        });
        if (error || !data.session) {
          setServerError(error?.message || 'Invalid email or password.');
          return;
        }
        setAuthToken(data.session.access_token);
        await fetchMeAndEnter();
      } else {
        const data = await apiFetch<{ token: string; user: UserProfile }>('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify(values),
        });
        setAuthToken(data.token);
        setUser(data.user);
      }
      addToast({ type: 'success', title: 'Signed in to Flow Studio' });
      if (!getSupabaseBrowserClient()) navigate('/dashboard', true);
    } catch (err) {
      setServerError(err instanceof Error ? err.message : 'Login failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSignup = async (values: z.infer<typeof signupSchema>) => {
    setServerError('');
    setSubmitting(true);
    try {
      const sb = getSupabaseBrowserClient();
      if (sb) {
        // Production identity: Supabase Auth — Supabase sends its built-in
        // signup confirmation email; nothing else in the product emails via
        // Supabase (automation mail goes through Resend).
        const { data, error } = await sb.auth.signUp({
          email: values.email,
          password: values.password,
          options: { data: { full_name: values.fullName } },
        });
        if (error) {
          setServerError(error.message);
          return;
        }
        if (data.session) {
          setAuthToken(data.session.access_token);
          await fetchMeAndEnter();
          addToast({
            type: 'success',
            title: 'Personal workspace created',
            message: 'Your private automation workspace is ready.',
          });
        } else {
          setInfoMessage(
            'Confirmation email sent. Check your inbox and confirm your email to activate your workspace.'
          );
        }
        return;
      }
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kolkata';
      const data = await apiFetch<{ token: string; user: UserProfile }>('/api/auth/signup', {
        method: 'POST',
        body: JSON.stringify({ ...values, timezone: tz }),
      });
      setAuthToken(data.token);
      setUser(data.user);
      addToast({
        type: 'success',
        title: 'Personal workspace created',
        message: 'Your private automation workspace is ready.',
      });
      navigate('/dashboard', true);
    } catch (err) {
      setServerError(err instanceof Error ? err.message : 'Registration failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleForgot = async (values: z.infer<typeof forgotSchema>) => {
    setServerError('');
    setInfoMessage('');
    setSubmitting(true);
    try {
      const sb = getSupabaseBrowserClient();
      if (sb) {
        const redirectTo = `${window.location.origin}/#/reset-password`;
        const { error } = await sb.auth.resetPasswordForEmail(values.email, { redirectTo });
        if (error) {
          setServerError(error.message);
          return;
        }
        setInfoMessage('Password reset email sent. Check your inbox for the recovery link.');
        return;
      }
      const res = await apiFetch<{ message: string }>('/api/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify(values),
      });
      setInfoMessage(res.message);
    } catch (err) {
      setServerError(err instanceof Error ? err.message : 'Request failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReset = async (values: z.infer<typeof resetSchema>) => {
    setServerError('');
    setSubmitting(true);
    try {
      const sb = getSupabaseBrowserClient();
      if (sb) {
        // Arrived via the Supabase recovery link (session already present)
        const { data: sessData } = await sb.auth.getSession();
        if (!sessData.session) {
          setServerError('Open the reset link from your email before setting a new password.');
          return;
        }
        const { error } = await sb.auth.updateUser({ password: values.password });
        if (error) {
          setServerError(error.message);
          return;
        }
        addToast({ type: 'success', title: 'Password updated', message: 'Sign in with your new password.' });
        navigate('/login', true);
        return;
      }
      await apiFetch('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify(values),
      });
      addToast({ type: 'success', title: 'Password updated', message: 'Sign in with your new password.' });
      navigate('/login', true);
    } catch (err) {
      setServerError(err instanceof Error ? err.message : 'Password reset failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col lg:flex-row fs-canvas text-ink">
      {/* Left Brand Panel */}
      <div
        className="lg:w-[44%] text-white p-8 sm:p-12 flex flex-col justify-between relative overflow-hidden"
        style={{
          background:
            'radial-gradient(900px 600px at 85% -10%, rgba(47, 214, 188, 0.28), transparent 60%), radial-gradient(700px 500px at -10% 110%, rgba(217, 119, 6, 0.20), transparent 55%), linear-gradient(160deg, #0c1210 0%, #12201c 55%, #0a1512 100%)',
        }}
      >
        <div
          aria-hidden="true"
          className="absolute inset-0 opacity-[0.13] pointer-events-none"
          style={{
            backgroundImage:
              'linear-gradient(rgba(255,255,255,0.6) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.6) 1px, transparent 1px)',
            backgroundSize: '36px 36px',
            maskImage: 'radial-gradient(75% 75% at 50% 40%, black, transparent)',
            WebkitMaskImage: 'radial-gradient(75% 75% at 50% 40%, black, transparent)',
          }}
        />
        <div className="relative z-10 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <span
              className="flex h-9 w-9 items-center justify-center rounded-lg text-white"
              style={{ background: 'linear-gradient(180deg, #35d9c1, #0e8c74)' }}
            >
              <GitBranch className="w-5 h-5" />
            </span>
            <span className="font-display text-lg font-bold tracking-tight">{BRAND_CONFIG.name}</span>
          </div>
          <button
            type="button"
            onClick={toggleTheme}
            aria-label="Toggle theme"
            className="p-2 rounded-lg bg-white/10 hover:bg-white/20 text-white transition-colors"
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>

        <div className="relative z-10 my-12 max-w-md">
          <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-balance leading-tight">
            Visual workflow automation built for real execution.
          </h1>
          <p className="mt-4 text-slate-300 text-sm sm:text-base leading-relaxed">
            Design branching DAG pipelines, map data safely across nodes, schedule recurring runs via cronjob.org, and inspect every execution step in one private workspace.
          </p>

          <div className="mt-8 grid grid-cols-2 gap-4 border-t border-white/15 pt-6 text-xs text-slate-300">
            <div>
              <p className="font-semibold text-white">40+ Executable Nodes</p>
              <p className="mt-1">Triggers, HTTP, Branching, Loops & 20 Transforms</p>
            </div>
            <div>
              <p className="font-semibold text-white">AES-256-GCM Vault</p>
              <p className="mt-1">Encrypted personal connections & SSRF protection</p>
            </div>
          </div>
        </div>

        <p className="relative z-10 text-xs text-slate-400">
          Single-owner personal workspace architecture · No shared data exposure
        </p>
      </div>

      {/* Right Auth Form */}
      <div className="flex-1 flex items-center justify-center p-6 sm:p-12">
        <div className="w-full max-w-md rounded-2xl fs-panel p-6 sm:p-8 shadow-sm">
          <h2 className="font-display text-2xl font-bold text-slate-900 dark:text-slate-100">
            {mode === 'login' && 'Sign in to your workspace'}
            {mode === 'signup' && 'Create your personal workspace'}
            {mode === 'forgot' && 'Reset your password'}
            {mode === 'reset' && 'Set a new password'}
          </h2>
          <p className="mt-1.5 text-sm text-slate-500 dark:text-slate-400">
            {mode === 'login' && 'Access your workflows, credentials, and execution history.'}
            {mode === 'signup' && 'Every account provisions an isolated personal workspace automatically.'}
            {mode === 'forgot' && 'Enter your account email to request a password reset.'}
            {mode === 'reset' && 'Enter your reset token and choose a strong new password.'}
          </p>

          {serverError && (
            <div role="alert" className="mt-4 rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 px-3.5 py-2.5 text-sm text-rose-700 dark:text-rose-300">
              {serverError}
            </div>
          )}

          {infoMessage && (
            <div className="mt-4 rounded-lg border border-accent-soft-border dark:border-accent-soft-border bg-accent-soft dark:bg-accent-soft px-3.5 py-2.5 text-sm text-accent-ink dark:text-accent-ink">
              {infoMessage}
            </div>
          )}

          {mode === 'login' && (
            <form onSubmit={loginForm.handleSubmit(handleLogin)} className="mt-6 space-y-4">
              <div>
                <label htmlFor="login-email" className="block text-sm font-medium mb-1.5">
                  Email address
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                  <input
                    id="login-email"
                    type="email"
                    autoComplete="email"
                    placeholder="you@company.com"
                    {...loginForm.register('email')}
                    className="w-full pl-9 pr-3 py-2.5 text-sm rounded-lg fs-inset focus:outline-none focus:ring-2 focus:ring-accent"
                  />
                </div>
                {loginForm.formState.errors.email && (
                  <p className="mt-1 text-xs text-rose-600">{loginForm.formState.errors.email.message}</p>
                )}
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label htmlFor="login-password" className="block text-sm font-medium">
                    Password
                  </label>
                  <button
                    type="button"
                    onClick={() => navigate('/forgot-password')}
                    className="text-xs font-medium text-accent hover:underline"
                  >
                    Forgot password?
                  </button>
                </div>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                  <input
                    id="login-password"
                    type="password"
                    autoComplete="current-password"
                    placeholder="••••••••"
                    {...loginForm.register('password')}
                    className="w-full pl-9 pr-3 py-2.5 text-sm rounded-lg fs-inset focus:outline-none focus:ring-2 focus:ring-accent"
                  />
                </div>
                {loginForm.formState.errors.password && (
                  <p className="mt-1 text-xs text-rose-600">{loginForm.formState.errors.password.message}</p>
                )}
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg bg-accent hover:bg-accent-deep disabled:opacity-60 text-white text-sm font-medium transition-colors"
              >
                <span>{submitting ? 'Signing in...' : 'Sign In'}</span>
                <ArrowRight className="w-4 h-4" />
              </button>

              <p className="text-center text-sm text-slate-600 dark:text-slate-400 pt-2">
                New to Flow Studio?{' '}
                <button
                  type="button"
                  onClick={() => navigate('/signup')}
                  className="font-semibold text-accent hover:underline"
                >
                  Create account
                </button>
              </p>
            </form>
          )}

          {mode === 'signup' && (
            <form onSubmit={signupForm.handleSubmit(handleSignup)} className="mt-6 space-y-4">
              <div>
                <label htmlFor="signup-name" className="block text-sm font-medium mb-1.5">
                  Full name
                </label>
                <div className="relative">
                  <User className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                  <input
                    id="signup-name"
                    type="text"
                    placeholder="Aarav Mehta"
                    {...signupForm.register('fullName')}
                    className="w-full pl-9 pr-3 py-2.5 text-sm rounded-lg fs-inset focus:outline-none focus:ring-2 focus:ring-accent"
                  />
                </div>
                {signupForm.formState.errors.fullName && (
                  <p className="mt-1 text-xs text-rose-600">{signupForm.formState.errors.fullName.message}</p>
                )}
              </div>

              <div>
                <label htmlFor="signup-email" className="block text-sm font-medium mb-1.5">
                  Email address
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                  <input
                    id="signup-email"
                    type="email"
                    autoComplete="email"
                    placeholder="you@company.com"
                    {...signupForm.register('email')}
                    className="w-full pl-9 pr-3 py-2.5 text-sm rounded-lg fs-inset focus:outline-none focus:ring-2 focus:ring-accent"
                  />
                </div>
                {signupForm.formState.errors.email && (
                  <p className="mt-1 text-xs text-rose-600">{signupForm.formState.errors.email.message}</p>
                )}
              </div>

              <div>
                <label htmlFor="signup-password" className="block text-sm font-medium mb-1.5">
                  Password (min 8 characters)
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                  <input
                    id="signup-password"
                    type="password"
                    autoComplete="new-password"
                    placeholder="At least 8 characters"
                    {...signupForm.register('password')}
                    className="w-full pl-9 pr-3 py-2.5 text-sm rounded-lg fs-inset focus:outline-none focus:ring-2 focus:ring-accent"
                  />
                </div>
                {signupForm.formState.errors.password && (
                  <p className="mt-1 text-xs text-rose-600">{signupForm.formState.errors.password.message}</p>
                )}
                {signupPassword.length > 0 && (
                  <div className="mt-2">
                    <div className="flex items-center gap-1" aria-hidden="true">
                      {PASSWORD_STRENGTH_SEGMENTS.map((segment) => (
                        <span
                          key={segment}
                          className={`h-1 flex-1 rounded-full transition-colors ${
                            segment <= signupPasswordScore
                              ? signupPasswordStyle.bar
                              : 'bg-slate-200 dark:bg-slate-700'
                          }`}
                        />
                      ))}
                    </div>
                    <p
                      className={`mt-1 text-xs font-medium ${signupPasswordStyle.text}`}
                      aria-live="polite"
                    >
                      Password strength: {PASSWORD_STRENGTH_LABELS[signupPasswordScore]}
                    </p>
                  </div>
                )}
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg bg-accent hover:bg-accent-deep disabled:opacity-60 text-white text-sm font-medium transition-colors"
              >
                <span>{submitting ? 'Provisioning workspace...' : 'Create Personal Workspace'}</span>
                <ArrowRight className="w-4 h-4" />
              </button>

              <p className="text-center text-sm text-slate-600 dark:text-slate-400 pt-2">
                Already have an account?{' '}
                <button
                  type="button"
                  onClick={() => navigate('/login')}
                  className="font-semibold text-accent hover:underline"
                >
                  Sign in
                </button>
              </p>
            </form>
          )}

          {mode === 'forgot' && (
            <form onSubmit={forgotForm.handleSubmit(handleForgot)} className="mt-6 space-y-4">
              <div>
                <label htmlFor="forgot-email" className="block text-sm font-medium mb-1.5">
                  Account email
                </label>
                <input
                  id="forgot-email"
                  type="email"
                  {...forgotForm.register('email')}
                  className="w-full px-3 py-2.5 text-sm rounded-lg fs-inset"
                />
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="w-full py-2.5 px-4 rounded-lg bg-accent hover:bg-accent-deep text-white text-sm font-medium"
              >
                {submitting ? 'Sending...' : 'Send Reset Instructions'}
              </button>
              <button
                type="button"
                onClick={() => navigate('/login')}
                className="w-full text-center text-sm text-slate-600 dark:text-slate-400 hover:underline"
              >
                Back to Sign In
              </button>
            </form>
          )}

          {mode === 'reset' && (
            <form onSubmit={resetForm.handleSubmit(handleReset)} className="mt-6 space-y-4">
              <div>
                <label htmlFor="reset-token" className="block text-sm font-medium mb-1.5">
                  Reset Token
                </label>
                <input
                  id="reset-token"
                  type="text"
                  {...resetForm.register('token')}
                  className="w-full px-3 py-2.5 text-sm rounded-lg fs-inset"
                />
              </div>
              <div>
                <label htmlFor="reset-pass" className="block text-sm font-medium mb-1.5">
                  New Password
                </label>
                <input
                  id="reset-pass"
                  type="password"
                  {...resetForm.register('password')}
                  className="w-full px-3 py-2.5 text-sm rounded-lg fs-inset"
                />
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="w-full py-2.5 px-4 rounded-lg bg-accent hover:bg-accent-deep text-white text-sm font-medium"
              >
                {submitting ? 'Updating...' : 'Update Password'}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
