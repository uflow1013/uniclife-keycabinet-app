'use client';

import { Button, Input, Label, Spinner, TextField } from '@heroui/react';
import { Eye, EyeOff, LockKeyhole, Mail } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';

import { LoginChallenge, useLoginChallenge } from './login-challenge';

export function LoginForm() {
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const challenge = useLoginChallenge();
  const { state } = challenge;
  const canSubmit = state.status === 'ready' && state.selection.length === 4;
  const submitting = useRef(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit || submitting.current) return;
    if (state.challenge.expiresAt <= Date.now()) {
      setError('图案已过期，请重新验证');
      challenge.refresh();
      return;
    }
    submitting.current = true;
    setShowPassword(false);
    setError(null);
    setIsSubmitting(true);
    const form = new FormData(event.currentTarget);
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 30_000);
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: form.get('username'),
          password: form.get('password'),
          challengeId: state.challenge.id,
          selection: state.selection,
        }),
      });
      if (response.ok) {
        window.location.replace('/');
        return;
      }
      if (response.status !== 429) {
        const body = (await response.json()) as { message?: string };
        setError(body.message ?? '登录失败，请稍后再试');
      }
      challenge.refresh(response);
    } catch {
      setError('网络连接异常，请重新验证后再试');
      challenge.refresh();
    } finally {
      window.clearTimeout(timeout);
    }
    submitting.current = false;
    setIsSubmitting(false);
  }

  return (
    <form action="/api/auth/login" className="mt-5 space-y-4" method="post" onSubmit={onSubmit}>
      <TextField fullWidth isRequired name="username" type="email">
        <Label>管理员邮箱</Label>
        <div className="relative mt-2">
          <Mail aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2 text-zinc-400" size={16} />
          <Input
            autoComplete="username"
            className="h-11 w-full pl-10"
            maxLength={320}
            placeholder="admin@example.com"
          />
        </div>
      </TextField>

      <TextField fullWidth isRequired name="password" type={showPassword ? 'text' : 'password'}>
        <Label>密码</Label>
        <div className="relative mt-2">
          <LockKeyhole aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2 text-zinc-400" size={16} />
          <Input
            autoComplete="current-password"
            className="h-11 w-full px-10"
            maxLength={128}
            minLength={12}
            placeholder="输入管理员密码"
          />
          <Button
            aria-label={showPassword ? '隐藏密码' : '显示密码'}
            className="absolute right-1.5 top-1/2 z-10 size-8 min-w-8 -translate-y-1/2"
            isIconOnly
            onPress={() => setShowPassword((value) => !value)}
            size="sm"
            type="button"
            variant="ghost"
          >
            {showPassword ? <EyeOff aria-hidden="true" size={15} /> : <Eye aria-hidden="true" size={15} />}
          </Button>
        </div>
      </TextField>

      <LoginChallenge {...challenge} disabled={isSubmitting} />

      {error && (
        <p className="rounded-xl border border-red-100 bg-red-50 px-3.5 py-2.5 text-xs leading-5 text-red-700" role="alert">
          {error}
        </p>
      )}

      <Button className="h-11 w-full" fullWidth isDisabled={!canSubmit || isSubmitting} type="submit" variant="primary">
        {isSubmitting ? <Spinner color="current" size="sm" /> : <LockKeyhole aria-hidden="true" size={16} />}
        {isSubmitting ? '正在验证…' : '安全登录'}
      </Button>
    </form>
  );
}
