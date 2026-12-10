import { HttpClient } from '@angular/common/http';
import { computed, inject, Injectable, signal } from '@angular/core';
import { firstValueFrom, timeout } from 'rxjs';
import { environment } from '../../../environments/environment';

export interface HealthResponse {
  status: string;
  database: string;
}

export type ConnectionStatus = 'idle' | 'connecting' | 'ready' | 'error';

export interface WaitUntilReadyOptions {
  maxWaitMs?: number;
  retryDelayMs?: number;
  requestTimeoutMs?: number;
}

@Injectable({ providedIn: 'root' })
export class HealthService {
  private readonly http = inject(HttpClient);
  private readonly apiUrl = `${environment.apiUrl}/api/v1/health`;

  readonly health = signal<HealthResponse | null>(null);
  readonly status = signal<ConnectionStatus>('idle');
  readonly error = signal<string | null>(null);
  readonly attempt = signal(0);
  readonly elapsedSeconds = signal(0);
  readonly isReady = computed(() => this.status() === 'ready');

  private inFlight: Promise<boolean> | null = null;

  /**
   * Espera a que el backend y la base de datos estén activos (útil ante cold starts de Neon / Container Apps).
   * Si supera `maxWaitMs`, pasa a estado `error` sin colgar la aplicación.
   */
  waitUntilReady(options: WaitUntilReadyOptions = {}): Promise<boolean> {
    if (this.status() === 'ready') {
      return Promise.resolve(true);
    }
    if (this.inFlight) {
      return this.inFlight;
    }

    const maxWaitMs = options.maxWaitMs ?? 45_000;
    const retryDelayMs = options.retryDelayMs ?? 2_000;
    const requestTimeoutMs = options.requestTimeoutMs ?? 12_000;

    this.inFlight = this.runReadinessLoop(maxWaitMs, retryDelayMs, requestTimeoutMs).finally(() => {
      this.inFlight = null;
    });

    return this.inFlight;
  }

  retry(options?: WaitUntilReadyOptions): Promise<boolean> {
    this.status.set('idle');
    this.health.set(null);
    this.error.set(null);
    return this.waitUntilReady(options);
  }

  private async runReadinessLoop(
    maxWaitMs: number,
    retryDelayMs: number,
    requestTimeoutMs: number,
  ): Promise<boolean> {
    this.status.set('connecting');
    this.error.set(null);
    this.attempt.set(0);
    this.elapsedSeconds.set(0);

    const startedAt = Date.now();
    const deadline = startedAt + maxWaitMs;
    const ticker = setInterval(() => {
      this.elapsedSeconds.set(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);

    try {
      while (true) {
        const remainingMs = deadline - Date.now();
        if (remainingMs <= 0) {
          break;
        }

        this.attempt.update((n) => n + 1);
        const perAttemptTimeout = Math.min(requestTimeoutMs, Math.max(remainingMs, 1000));

        try {
          const res = await firstValueFrom(
            this.http.get<HealthResponse>(this.apiUrl).pipe(timeout(perAttemptTimeout)),
          );
          if (res?.status === 'ok' && res?.database === 'connected') {
            this.health.set(res);
            this.error.set(null);
            this.status.set('ready');
            return true;
          }
        } catch {
          // Seguimos reintentando mientras quede tiempo en la ventana de espera.
        }

        const leftAfterAttempt = deadline - Date.now();
        if (leftAfterAttempt <= 0) {
          break;
        }
        await this.sleep(Math.min(retryDelayMs, leftAfterAttempt));
      }

      this.health.set(null);
      this.status.set('error');
      const totalSeconds = Math.round(maxWaitMs / 1000);
      this.error.set(
        `No se pudo conectar con el servidor o la base de datos tras esperar ${totalSeconds} segundos. ` +
          'Es posible que el servicio siga iniciando o no haya conexión disponible.',
      );
      return false;
    } finally {
      clearInterval(ticker);
      this.elapsedSeconds.set(Math.floor((Date.now() - startedAt) / 1000));
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
