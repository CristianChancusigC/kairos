import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { retry, throwError, timer } from 'rxjs';
import { environment } from '../../../environments/environment';

const TRANSIENT_STATUSES = new Set([0, 502, 503, 504]);
const MAX_RETRIES = 3;
const BASE_DELAY_MS = 1500;

/**
 * Reintenta automáticamente peticiones GET ante errores transitorios (p. ej. Neon o Container App despertando).
 * Excluye `/api/v1/health` porque HealthService gestiona su propio ciclo de espera.
 */
export const backendRetryInterceptor: HttpInterceptorFn = (req, next) => {
  if (
    req.method !== 'GET' ||
    !req.url.startsWith(environment.apiUrl) ||
    req.url.endsWith('/api/v1/health')
  ) {
    return next(req);
  }

  return next(req).pipe(
    retry({
      count: MAX_RETRIES,
      delay: (error: unknown, retryCount: number) => {
        if (error instanceof HttpErrorResponse && TRANSIENT_STATUSES.has(error.status)) {
          return timer(BASE_DELAY_MS * retryCount);
        }
        return throwError(() => error);
      },
    }),
  );
};
