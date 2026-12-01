import { Injectable, computed, signal } from '@angular/core';
import { AccountInfo, BrowserCacheLocation, PublicClientApplication } from '@azure/msal-browser';
import { environment } from '../../../environments/environment';

@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly msal = new PublicClientApplication({
    auth: {
      clientId: environment.entra.clientId,
      authority: environment.entra.authority,
      knownAuthorities: [environment.entra.knownAuthority],
      redirectUri: environment.entra.redirectUri,
    },
    cache: {
      cacheLocation: BrowserCacheLocation.LocalStorage,
    },
  });

  readonly account = signal<AccountInfo | null>(null);
  readonly isAuthenticated = computed(() => this.account() !== null);

  async init(): Promise<void> {
    await this.msal.initialize();
    const response = await this.msal.handleRedirectPromise();
    const activeAccount = response?.account ?? this.msal.getAllAccounts()[0] ?? null;

    if (activeAccount) {
      this.msal.setActiveAccount(activeAccount);
      this.account.set(activeAccount);
    }
  }

  async login(): Promise<void> {
    await this.msal.loginRedirect({
      scopes: ['openid', 'profile', 'email', environment.entra.apiScope],
      prompt: 'login', // Fuerza la pantalla completa (correo + Google)
    });
  }

  async logout(): Promise<void> {
    const activeAccount = this.account();
    this.account.set(null);
    await this.msal.logoutRedirect({
      account: activeAccount ?? undefined, // Cierra directo sin preguntar qué cuenta
      postLogoutRedirectUri: environment.entra.redirectUri,
    });
  }

  async getAccessToken(): Promise<string | null> {
    const activeAccount = this.account();
    if (!activeAccount) return null;

    try {
      const result = await this.msal.acquireTokenSilent({
        account: activeAccount,
        scopes: [environment.entra.apiScope],
      });
      return result.accessToken;
    } catch {
      await this.login();
      return null;
    }
  }
}
