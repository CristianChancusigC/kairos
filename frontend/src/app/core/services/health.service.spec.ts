import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { environment } from '../../../environments/environment';
import { HealthService } from './health.service';

describe('HealthService', () => {
  let service: HealthService;
  let httpMock: HttpTestingController;
  const healthUrl = `${environment.apiUrl}/api/v1/health`;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    service = TestBed.inject(HealthService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.verify();
  });

  it('reintenta cuando la BD está despertando y resuelve true al conectarse', async () => {
    const promise = service.waitUntilReady({
      maxWaitMs: 5000,
      retryDelayMs: 10,
      requestTimeoutMs: 1000,
    });

    const firstReq = httpMock.expectOne(healthUrl);
    firstReq.flush({ detail: 'Database connection failed' }, { status: 503, statusText: 'Service Unavailable' });

    await new Promise((r) => setTimeout(r, 30));

    const secondReq = httpMock.expectOne(healthUrl);
    secondReq.flush({ status: 'ok', database: 'connected' });

    const ready = await promise;
    expect(ready).toBe(true);
    expect(service.status()).toBe('ready');
    expect(service.attempt()).toBe(2);
    expect(service.error()).toBeNull();
  });

  it('pasa a estado error si se agota el tiempo de espera', async () => {
    const promise = service.waitUntilReady({
      maxWaitMs: 80,
      retryDelayMs: 50,
      requestTimeoutMs: 50,
    });

    const req = httpMock.expectOne(healthUrl);
    req.flush({ detail: 'Database connection failed' }, { status: 503, statusText: 'Service Unavailable' });

    // Si alcanza a disparar un segundo intento antes de cumplir maxWaitMs, también lo fallamos.
    await new Promise((r) => setTimeout(r, 60));
    httpMock
      .match(healthUrl)
      .forEach((r) => r.flush({ detail: 'Database connection failed' }, { status: 503, statusText: 'Service Unavailable' }));

    const ready = await promise;
    expect(ready).toBe(false);
    expect(service.status()).toBe('error');
    expect(service.error()).toBeTruthy();
  });
});
