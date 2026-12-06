export type ConnectionStatus = 'connected' | 'reconnecting' | 'offline' | 'error';
export type ConnectionFailureReason = 'offline' | 'backend_unavailable' | 'network_error';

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

export interface HealthProbeResult {
  ok: boolean;
  reason: ConnectionFailureReason | null;
  statusCode?: number;
  databaseConnected?: boolean;
  databaseDriver?: string;
}

export async function probeServerHealthDetailed(timeoutMs = 5000): Promise<HealthProbeResult> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { ok: false, reason: 'offline' };
  }
  try {
    const res = await fetchWithTimeout(
      '/api/health',
      {
        method: 'GET',
        cache: 'no-store',
        headers: {
          'X-Requested-With': 'nova-client',
          Accept: 'application/json',
        },
      },
      timeoutMs
    );
    if (!res.ok) {
      return { ok: false, reason: 'backend_unavailable', statusCode: res.status };
    }
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.toLowerCase().includes('application/json')) {
      return { ok: false, reason: 'backend_unavailable', statusCode: res.status };
    }
    const data = (await res.json()) as {
      status?: string;
      ok?: boolean;
      database?: { connected?: boolean; driver?: string };
    } | null;
    const dbDriver = data?.database?.driver;
    const dbConnected =
      typeof data?.database?.connected === 'boolean' ? data.database.connected : undefined;
    const dbUnavailable = dbDriver === 'mongodb' && dbConnected === false;

    if (data && (data.status === 'ok' || data.ok === true)) {
      if (dbUnavailable) {
        return {
          ok: false,
          reason: 'backend_unavailable',
          statusCode: res.status,
          databaseConnected: false,
          databaseDriver: dbDriver,
        };
      }
      return {
        ok: true,
        reason: null,
        statusCode: res.status,
        databaseConnected: dbConnected,
        databaseDriver: dbDriver,
      };
    }
    return { ok: false, reason: 'backend_unavailable', statusCode: res.status };
  } catch {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { ok: false, reason: 'offline' };
    }
    return { ok: false, reason: 'network_error' };
  }
}

export async function probeServerHealth(timeoutMs = 5000): Promise<boolean> {
  const result = await probeServerHealthDetailed(timeoutMs);
  return result.ok;
}

export type ReconnectAttemptOutcome =
  | boolean
  | {
      ok: boolean;
      reason?: ConnectionFailureReason;
      message?: string;
    };

export interface ConnectionSnapshot {
  status: ConnectionStatus;
  attempt: number;
  lastError: string | null;
  nextRetryAt: number | null;
  isRetrying: boolean;
  reason: ConnectionFailureReason | null;
}

export interface ReconnectionManagerOptions {
  onAttempt: () => Promise<ReconnectAttemptOutcome>;
  onStateChange: (snapshot: ConnectionSnapshot) => void;
  backoff?: BackoffOptions;
  errorThresholdAttempts?: number;
  maxAutoRetries?: number;
}

export class ReconnectionManager {
  private readonly onAttempt: () => Promise<ReconnectAttemptOutcome>;
  private readonly onStateChange: (snapshot: ConnectionSnapshot) => void;
  private readonly backoff: BackoffOptions;
  private readonly errorThresholdAttempts: number;
  private readonly maxAutoRetries: number;

  private active = false;
  private destroyed = false;
  private inFlight: Promise<boolean> | null = null;
  private retryTimer: number | null = null;
  private attemptCount = 0;
  private lastAttemptAt = 0;
  private status: ConnectionStatus = 'connected';
  private lastError: string | null = null;
  private nextRetryAt: number | null = null;
  private isRetrying = false;
  private reason: ConnectionFailureReason | null = null;

  constructor(options: ReconnectionManagerOptions) {
    this.onAttempt = options.onAttempt;
    this.onStateChange = options.onStateChange;
    this.backoff = options.backoff ?? { baseMs: 900, maxMs: 20_000, factor: 2, jitterRatio: 0.25 };
    this.errorThresholdAttempts = options.errorThresholdAttempts ?? 3;
    this.maxAutoRetries = options.maxAutoRetries ?? 6;

    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.handleOnlineSignal);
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
      isRetrying: this.isRetrying,
      reason: this.reason,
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
    this.isRetrying = false;
    this.status = 'offline';
    this.reason = 'offline';
    this.lastError = 'No internet connection detected.';
    this.emit();
  };

  private handleVisibilityChange = (): void => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      this.handleWakeSignal();
    }
  };

  private handleOnlineSignal = (): void => {
    if (this.destroyed || !this.active) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    this.clearTimer();
    if (this.attemptCount >= this.maxAutoRetries) {
      this.attemptCount = 0;
    }
    void this.runAttempt();
  };

  private handleWakeSignal = (): void => {
    if (this.destroyed || !this.active) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.status = 'offline';
      this.reason = 'offline';
      this.isRetrying = false;
      this.emit();
      return;
    }
    // If bounded auto-retries were already exhausted, avoid spamming on quick focus changes
    if (this.attemptCount >= this.maxAutoRetries && Date.now() - this.lastAttemptAt < 15_000) {
      return;
    }
    // Cancel pending long backoff and probe immediately when network/app wakes up
    this.clearTimer();
    void this.runAttempt();
  };

  public start(initialError?: string, initialReason?: ConnectionFailureReason): void {
    if (this.destroyed) return;
    if (this.active) {
      if (initialError) {
        this.lastError = initialError;
      }
      if (initialReason) {
        this.reason = initialReason;
      }
      if (initialError || initialReason) {
        this.emit();
      }
      return;
    }
    this.active = true;
    this.lastError = initialError ?? null;
    this.reason = initialReason ?? null;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.status = 'offline';
      this.reason = 'offline';
      this.isRetrying = false;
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
    this.lastAttemptAt = 0;
    this.lastError = null;
    this.reason = null;
    this.isRetrying = false;
    this.status = 'connected';
    this.emit();
  }

  public retryNow(): void {
    if (this.destroyed) return;
    this.active = true;
    this.clearTimer();
    if (this.attemptCount >= this.maxAutoRetries) {
      this.attemptCount = 0;
    }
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
        this.reason = 'offline';
        this.isRetrying = false;
        this.lastError = 'Waiting for network connection…';
        this.emit();
        return false;
      }

      this.attemptCount += 1;
      this.lastAttemptAt = Date.now();
      this.isRetrying = true;
      this.status = this.attemptCount > this.errorThresholdAttempts ? 'error' : 'reconnecting';
      this.emit();

      try {
        const rawOutcome = await this.onAttempt();
        const ok = typeof rawOutcome === 'boolean' ? rawOutcome : rawOutcome.ok;

        if (this.destroyed || !this.active) return ok;

        if (ok) {
          this.stop();
          return true;
        }

        if (typeof rawOutcome === 'object') {
          if (rawOutcome.reason) {
            this.reason = rawOutcome.reason;
          }
          if (rawOutcome.message) {
            this.lastError = rawOutcome.message;
          }
        }
      } catch (err) {
        if (this.destroyed || !this.active) return false;
        this.reason = 'network_error';
        this.lastError = err instanceof Error ? err.message : 'Connection failed.';
      } finally {
        this.isRetrying = false;
      }

      if (this.destroyed || !this.active) return false;

      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        this.status = 'offline';
        this.reason = 'offline';
        this.lastError = 'No internet connection detected.';
        this.emit();
        return false;
      }

      this.status = this.attemptCount >= this.errorThresholdAttempts ? 'error' : 'reconnecting';
      if (!this.reason) {
        this.reason = 'network_error';
      }

      if (this.attemptCount >= this.maxAutoRetries) {
        this.clearTimer();
        if (!this.lastError) {
          this.lastError =
            this.reason === 'backend_unavailable'
              ? 'Unable to reach Nova servers right now. Please try again.'
              : 'Connection interrupted. Please try again.';
        }
        this.emit();
        return false;
      }

      if (!this.lastError && this.attemptCount >= this.errorThresholdAttempts) {
        this.lastError =
          this.reason === 'backend_unavailable'
            ? 'Unable to reach Nova right now. Retrying automatically…'
            : 'Connection delayed. Retrying automatically…';
      }

      const delay = computeBackoffDelay(this.attemptCount - 1, this.backoff);
      this.clearTimer();
      this.nextRetryAt = Date.now() + delay;
      this.emit();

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
      window.removeEventListener('online', this.handleOnlineSignal);
      window.removeEventListener('offline', this.handleOfflineSignal);
      window.removeEventListener('focus', this.handleWakeSignal);
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    }
  }
}
