export type ConnectionStatus = 'connected' | 'reconnecting' | 'offline' | 'error';

export interface BackoffOptions {
  baseMs?: number;
  maxMs?: number;
  factor?: number;
  jitterRatio?: number;
}

export function computeBackoffDelay(attempt: number, options: BackoffOptions = {}): number {
  const baseMs = options.baseMs ?? 800;
  const maxMs = options.maxMs ?? 20_000;
  const factor = options.factor ?? 2;
  const jitterRatio = options.jitterRatio ?? 0.25;

  const exponential = Math.min(maxMs, baseMs * Math.pow(factor, Math.max(0, attempt)));
  const jitterOffset = (Math.random() * 2 - 1) * jitterRatio * exponential;
  return Math.max(250, Math.round(exponential + jitterOffset));
}

export async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit = {},
  timeoutMs = 8000
): Promise<Response> {
  if (!timeoutMs || timeoutMs <= 0) {
    return fetch(input, init);
  }

  const controller = new AbortController();
  const externalSignal = init.signal;
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort(new DOMException('Request timed out', 'TimeoutError'));
  }, timeoutMs);

  try {
    return await fetch(input, {
      ...init,
      signal: controller.signal,
    });
  } catch (err) {
    if (timedOut) {
      throw new DOMException('Connection timed out.', 'TimeoutError');
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

export async function probeServerHealth(timeoutMs = 5000): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return false;
  }
  try {
    const res = await fetchWithTimeout(
      '/api/health',
      {
        method: 'GET',
        cache: 'no-store',
        headers: { 'X-Requested-With': 'nova-client' },
      },
      timeoutMs
    );
    return res.ok;
  } catch {
    return false;
  }
}

export interface ConnectionSnapshot {
  status: ConnectionStatus;
  attempt: number;
  lastError: string | null;
  nextRetryAt: number | null;
}

export interface ReconnectionManagerOptions {
  onAttempt: () => Promise<boolean>;
  onStateChange: (snapshot: ConnectionSnapshot) => void;
  backoff?: BackoffOptions;
  errorThresholdAttempts?: number;
}

export class ReconnectionManager {
  private readonly onAttempt: () => Promise<boolean>;
  private readonly onStateChange: (snapshot: ConnectionSnapshot) => void;
  private readonly backoff: BackoffOptions;
  private readonly errorThresholdAttempts: number;

  private active = false;
  private destroyed = false;
  private inFlight: Promise<boolean> | null = null;
  private retryTimer: number | null = null;
  private attemptCount = 0;
  private status: ConnectionStatus = 'connected';
  private lastError: string | null = null;
  private nextRetryAt: number | null = null;

  constructor(options: ReconnectionManagerOptions) {
    this.onAttempt = options.onAttempt;
    this.onStateChange = options.onStateChange;
    this.backoff = options.backoff ?? { baseMs: 900, maxMs: 20_000, factor: 2, jitterRatio: 0.25 };
    this.errorThresholdAttempts = options.errorThresholdAttempts ?? 3;

    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.handleWakeSignal);
      window.addEventListener('offline', this.handleOfflineSignal);
      window.addEventListener('focus', this.handleWakeSignal);
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
    }
  }

  private emit(): void {
    if (this.destroyed) return;
    this.onStateChange({
      status: this.status,
      attempt: this.attemptCount,
      lastError: this.lastError,
      nextRetryAt: this.nextRetryAt,
    });
  }

  private clearTimer(): void {
    if (this.retryTimer !== null) {
      window.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.nextRetryAt = null;
  }

  private handleOfflineSignal = (): void => {
    if (this.destroyed || !this.active) return;
    this.clearTimer();
    this.status = 'offline';
    this.lastError = 'No internet connection detected.';
    this.emit();
  };

  private handleVisibilityChange = (): void => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      this.handleWakeSignal();
    }
  };

  private handleWakeSignal = (): void => {
    if (this.destroyed || !this.active) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.status = 'offline';
      this.emit();
      return;
    }
    // Cancel pending long backoff and probe immediately when network/app wakes up
    this.clearTimer();
    void this.runAttempt();
  };

  public start(initialError?: string): void {
    if (this.destroyed) return;
    if (this.active) {
      if (initialError) {
        this.lastError = initialError;
        this.emit();
      }
      return;
    }
    this.active = true;
    this.lastError = initialError ?? null;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.status = 'offline';
      this.emit();
      return;
    }
    this.status = 'reconnecting';
    this.emit();
    void this.runAttempt();
  }

  public stop(): void {
    this.active = false;
    this.clearTimer();
    this.attemptCount = 0;
    this.lastError = null;
    this.status = 'connected';
    this.emit();
  }

  public retryNow(): void {
    if (this.destroyed) return;
    this.active = true;
    this.clearTimer();
    this.lastError = null;
    this.status = 'reconnecting';
    this.emit();
    void this.runAttempt();
  }

  private async runAttempt(): Promise<boolean> {
    if (this.destroyed || !this.active) return false;
    if (this.inFlight) return this.inFlight;

    const runner = (async () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        this.status = 'offline';
        this.lastError = 'Waiting for network connection…';
        this.emit();
        return false;
      }

      this.attemptCount += 1;
      this.status = 'reconnecting';
      this.emit();

      try {
        const ok = await this.onAttempt();
        if (this.destroyed || !this.active) return ok;

        if (ok) {
          this.stop();
          return true;
        }
      } catch (err) {
        if (this.destroyed || !this.active) return false;
        this.lastError = err instanceof Error ? err.message : 'Connection failed.';
      }

      if (this.destroyed || !this.active) return false;

      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        this.status = 'offline';
        this.lastError = 'No internet connection detected.';
        this.emit();
        return false;
      }

      this.status = this.attemptCount >= this.errorThresholdAttempts ? 'error' : 'reconnecting';
      if (!this.lastError && this.attemptCount >= this.errorThresholdAttempts) {
        this.lastError = 'Unable to reach NOVA right now. Retrying automatically…';
      }

      const delay = computeBackoffDelay(this.attemptCount - 1, this.backoff);
      this.nextRetryAt = Date.now() + delay;
      this.emit();

      this.clearTimer();
      this.nextRetryAt = Date.now() + delay;
      this.retryTimer = window.setTimeout(() => {
        this.retryTimer = null;
        this.nextRetryAt = null;
        void this.runAttempt();
      }, delay);

      return false;
    })().finally(() => {
      this.inFlight = null;
    });

    this.inFlight = runner;
    return runner;
  }

  public destroy(): void {
    this.destroyed = true;
    this.active = false;
    this.clearTimer();
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.handleWakeSignal);
      window.removeEventListener('offline', this.handleOfflineSignal);
      window.removeEventListener('focus', this.handleWakeSignal);
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    }
  }
}
