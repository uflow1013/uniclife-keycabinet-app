import 'server-only';

import { randomBytes, randomUUID } from 'node:crypto';

import { createChallengeImage } from './challenge-image';
import { LoginLimiter } from './rate-limit';

const lifetime = 120_000;
const maxChallenges = 300;
type Challenge = { answer: number[]; binding: string; expiresAt: number };

export const challengeCookie = process.env.NODE_ENV === 'production'
  ? '__Host-uniclife-challenge' : 'uniclife-challenge';

export class LoginProtection {
  readonly limiter = new LoginLimiter();
  private readonly pending = new Map<string, Challenge>();

  issue(previousBinding?: string, now = Date.now()) {
    for (const [key, entry] of this.pending) {
      if (entry.expiresAt <= now) this.pending.delete(key);
    }
    if (this.pending.size >= maxChallenges) return null;

    const binding = previousBinding && /^[a-zA-Z0-9_-]{43}$/.test(previousBinding)
      ? previousBinding : randomBytes(32).toString('base64url');
    const id = randomUUID();
    const expiresAt = now + lifetime;
    const { prompt, board, answer } = createChallengeImage();
    this.pending.set(id, { answer, binding, expiresAt });
    return { binding, publicData: { id, prompt, board, expiresAt } };
  }

  verify(id: string, binding: string | undefined, selection: number[], now = Date.now()): boolean {
    const challenge = this.pending.get(id);
    if (!challenge || challenge.binding !== binding) return false;
    // Consume synchronously before any await, including for an incorrect answer.
    this.pending.delete(id);
    return challenge.expiresAt > now && selection.length === challenge.answer.length &&
      challenge.answer.every((position, index) => position === selection[index]);
  }
}

// Route handlers can use separate Next.js bundles. Share state inside the
// single Node process. A process restart invalidates every outstanding puzzle.
const runtime = globalThis as typeof globalThis & { unicLifeLoginProtection?: LoginProtection };
export const loginProtection = runtime.unicLifeLoginProtection ??= new LoginProtection();
