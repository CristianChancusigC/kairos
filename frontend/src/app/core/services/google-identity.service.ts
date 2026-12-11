import { DOCUMENT } from '@angular/common';
import { Injectable, inject } from '@angular/core';
import { environment } from '../../../environments/environment';

const GIS_SCRIPT_URL = 'https://accounts.google.com/gsi/client';
const GMAIL_READONLY_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';

interface GoogleCodeResponse {
  code?: string;
  error?: string;
  error_description?: string;
}

interface GoogleCodeClient {
  requestCode(): void;
}

interface GoogleAccountsOAuth2 {
  initCodeClient(config: {
    client_id: string;
    scope: string;
    ux_mode: 'popup';
    callback: (response: GoogleCodeResponse) => void;
    error_callback?: (error: { type?: string; message?: string }) => void;
  }): GoogleCodeClient;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: GoogleAccountsOAuth2;
      };
    };
  }
}

@Injectable({ providedIn: 'root' })
export class GoogleIdentityService {
  private readonly document = inject(DOCUMENT);
  private loadPromise: Promise<void> | null = null;

  /** Carga bajo demanda el SDK oficial de Google Identity Services. */
  loadScript(): Promise<void> {
    if (typeof window !== 'undefined' && window.google?.accounts?.oauth2) {
      return Promise.resolve();
    }
    if (this.loadPromise) {
      return this.loadPromise;
    }

    this.loadPromise = new Promise<void>((resolve, reject) => {
      const existing = this.document.querySelector<HTMLScriptElement>(
        `script[src="${GIS_SCRIPT_URL}"]`,
      );
      if (existing) {
        existing.addEventListener('load', () => resolve(), { once: true });
        existing.addEventListener(
          'error',
          () => {
            this.loadPromise = null;
            reject(new Error('No se pudo cargar el SDK de Google Identity Services.'));
          },
          { once: true },
        );
        return;
      }

      const script = this.document.createElement('script');
      script.src = GIS_SCRIPT_URL;
      script.async = true;
      script.defer = true;
      script.onload = () => resolve();
      script.onerror = () => {
        this.loadPromise = null;
        reject(new Error('No se pudo cargar el SDK de Google Identity Services.'));
      };
      this.document.head.appendChild(script);
    });

    return this.loadPromise;
  }

  /** Abre la ventana oficial de Google para autorizar `gmail.readonly` y devuelve el código temporal. */
  async requestGmailAuthCode(): Promise<string> {
    const clientId = environment.googleClientId?.trim();
    if (!clientId) {
      throw new Error('GOOGLE_CLIENT_ID no está configurado en el frontend.');
    }

    await this.loadScript();

    const oauth2 = window.google?.accounts?.oauth2;
    if (!oauth2) {
      throw new Error('Google Identity Services no se inicializó correctamente.');
    }

    return new Promise<string>((resolve, reject) => {
      const client = oauth2.initCodeClient({
        client_id: clientId,
        scope: GMAIL_READONLY_SCOPE,
        ux_mode: 'popup',
        callback: (response) => {
          if (response.error) {
            reject(
              new Error(
                response.error_description || `Google rechazó la autorización (${response.error}).`,
              ),
            );
            return;
          }
          if (!response.code) {
            reject(new Error('Google no devolvió un código de autorización.'));
            return;
          }
          resolve(response.code);
        },
        error_callback: (err) => {
          if (err?.type === 'popup_closed') {
            reject(new Error('Ventana de autorización cerrada antes de completar el permiso.'));
            return;
          }
          if (err?.type === 'popup_failed_to_open') {
            reject(new Error('El navegador bloqueó la ventana emergente de Google. Permite popups para Kairos.'));
            return;
          }
          reject(new Error(err?.message || 'No se pudo completar la autorización con Google.'));
        },
      });

      client.requestCode();
    });
  }
}
