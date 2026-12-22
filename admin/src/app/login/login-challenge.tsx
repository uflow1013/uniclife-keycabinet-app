'use client';

import { Spinner } from '@heroui/react';
import { RefreshCw, Undo2 } from 'lucide-react';
import Image from 'next/image';
import { useEffect, useState } from 'react';

type Challenge = { id: string; prompt: string; board: string; expiresAt: number };
type Verification =
  | { status: 'loading' | 'expired' | 'failed' }
  | { status: 'limited'; retryAt: number; seconds: number }
  | { status: 'ready'; challenge: Challenge; selection: number[] };

function rateLimit(response: Response): Verification {
  const seconds = Math.max(1, Number(response.headers.get('Retry-After')) || 60);
  return { status: 'limited', seconds, retryAt: Date.now() + seconds * 1000 };
}

async function loadChallenge(signal: AbortSignal): Promise<Verification> {
  const response = await fetch('/api/auth/challenge', { cache: 'no-store', signal });
  if (response.status === 429) return rateLimit(response);
  if (!response.ok) throw new Error();
  const challenge: Challenge = await response.json();
  if (!challenge.id || !Number.isFinite(challenge.expiresAt) ||
      !challenge.prompt.startsWith('data:image/png;base64,') || !challenge.board.startsWith('data:image/png;base64,')) {
    throw new Error();
  }
  // Use the server's clock for the lifetime even when this device has a different time.
  const issuedAt = Date.parse(response.headers.get('Date') ?? '');
  if (Number.isFinite(issuedAt)) challenge.expiresAt += Date.now() - issuedAt;
  return { status: 'ready', challenge, selection: [] };
}

export function useLoginChallenge() {
  const [state, setState] = useState<Verification>({ status: 'loading' });
  const retryAt = state.status === 'limited' ? state.retryAt : null;
  const expiresAt = state.status === 'ready' ? state.challenge.expiresAt : null;

  useEffect(() => {
    if (state.status !== 'loading') return;
    const controller = new AbortController();
    let disposed = false;
    const timeout = window.setTimeout(() => controller.abort(), 20_000);
    // Delay until after the development Strict Mode mount/cleanup pair.
    const start = window.setTimeout(async () => {
      try {
        const next = await loadChallenge(controller.signal);
        if (!disposed) setState(next);
      } catch {
        if (!disposed) setState({ status: 'failed' });
      }
    }, 0);
    return () => {
      disposed = true;
      window.clearTimeout(timeout);
      window.clearTimeout(start);
      controller.abort();
    };
  }, [state.status]);

  useEffect(() => {
    if (!retryAt) return;
    const timer = window.setInterval(() => {
      const seconds = Math.ceil((retryAt - Date.now()) / 1000);
      setState(seconds > 0 ? { status: 'limited', retryAt, seconds } : { status: 'loading' });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [retryAt]);

  useEffect(() => {
    if (!expiresAt) return;
    const timer = window.setTimeout(() => setState({ status: 'expired' }), expiresAt - Date.now());
    return () => window.clearTimeout(timer);
  }, [expiresAt]);

  return {
    state,
    refresh: (response?: Response) => setState(response?.status === 429 ? rateLimit(response) : { status: 'loading' }),
    select: (selection: number[]) => {
      if (state.status === 'ready') setState({ ...state, selection });
    },
  };
}

type Props = ReturnType<typeof useLoginChallenge> & { disabled: boolean };

export function LoginChallenge({ state, refresh, select, disabled }: Props) {
  const selection = state.status === 'ready' ? state.selection : [];
  const locked = disabled || state.status === 'loading' || state.status === 'limited';

  function toggle(index: number) {
    if (selection.includes(index)) select(selection.filter(value => value !== index));
    else if (selection.length < 4) select([...selection, index]);
  }

  return (
    <fieldset className="min-w-0 rounded-2xl border border-zinc-200 bg-zinc-50/70 px-3 pb-3 pt-1">
      <legend className="sr-only">图案验证</legend>
      <div className="flex items-center gap-2">
        <span className="text-sm font-medium text-zinc-900">图案验证</span>
        <span className="text-xs tabular-nums text-blue-700" role="status">
          {state.status === 'ready' && (selection.length === 4 ? '已选 4 个' : `已选 ${selection.length} / 4`)}
        </span>
        <button
          className="ml-auto inline-flex h-9 items-center gap-1 rounded-lg !text-xs text-blue-700 hover:underline focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-40"
          disabled={locked}
          onClick={() => refresh()}
          type="button"
        >
          <RefreshCw aria-hidden="true" size={13} />换一组
        </button>
      </div>
      {state.status === 'ready' ? (
        <div className="flex items-center gap-3 max-[360px]:flex-col">
          <div className="flex min-w-0 flex-1 flex-col items-start gap-2 max-[360px]:items-center">
            <p className="text-xs leading-5 text-zinc-600">从左到右，依次点选下方图案在九宫格中的位置。</p>
            <Image
              alt="待匹配的四个图案，按从左到右排列"
              className="h-auto w-full max-w-44 rounded-lg bg-white ring-1 ring-zinc-200"
              draggable={false}
              height={64}
              src={state.challenge.prompt}
              unoptimized
              width={256}
            />
            <button
              className="inline-flex h-9 items-center gap-1 rounded-lg !text-xs text-blue-700 hover:underline focus-visible:outline-2 focus-visible:outline-blue-600 disabled:text-zinc-400"
              disabled={disabled || !selection.length}
              onClick={() => select(selection.slice(0, -1))}
              type="button"
            >
              <Undo2 aria-hidden="true" size={14} />撤销上一步
            </button>
          </div>
          <div className="relative aspect-square w-[47%] max-w-40 min-w-[132px] shrink-0 overflow-hidden rounded-xl bg-white ring-1 ring-zinc-200 max-[360px]:w-40">
            <Image alt="" draggable={false} fill src={state.challenge.board} unoptimized />
            <div className="absolute inset-0 grid grid-cols-3 grid-rows-3">
              {Array.from({ length: 9 }, (_, index) => {
                const order = selection.indexOf(index) + 1;
                return (
                  <button
                    key={index}
                    aria-label={`第${Math.floor(index / 3) + 1}行第${index % 3 + 1}列${order ? `，第${order}个选中` : ''}`}
                    aria-pressed={Boolean(order)}
                    className="relative border-zinc-200 transition-colors [&:not(:nth-child(3n))]:border-r [&:nth-child(-n+6)]:border-b enabled:hover:bg-blue-500/10 focus-visible:z-10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-700 aria-pressed:bg-blue-500/10 aria-pressed:ring-2 aria-pressed:ring-blue-500 aria-pressed:ring-inset"
                    disabled={disabled || (!order && selection.length === 4)}
                    onClick={() => toggle(index)}
                    type="button"
                  >
                    {order > 0 && (
                      <span className="absolute right-0.5 top-0.5 grid size-4 place-items-center rounded-full bg-blue-600 text-[10px] font-semibold text-white">
                        {order}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      ) : (
        <div className="flex min-h-32 items-center justify-center gap-2 text-center text-xs leading-5 text-zinc-600" role="status">
          {state.status === 'loading' && <><Spinner size="sm" />正在加载图案…</>}
          {state.status === 'failed' && '图案加载失败，请点击“换一组”重试。'}
          {state.status === 'expired' && '图案已过期，请点击“换一组”重新验证。'}
          {state.status === 'limited' && `请求过于频繁，${state.seconds} 秒后自动刷新图案。`}
        </div>
      )}
    </fieldset>
  );
}
