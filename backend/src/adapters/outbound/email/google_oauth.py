from dataclasses import dataclass

import httpx

from src.config import settings

GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke"
GMAIL_PROFILE_URL = "https://gmail.googleapis.com/gmail/v1/users/me/profile"


class GoogleOAuthConfigError(RuntimeError):
    """Faltan credenciales de Google OAuth en el servidor."""


class GoogleOAuthError(RuntimeError):
    """Error al comunicarse con Google OAuth."""


class GoogleTokenExpiredError(GoogleOAuthError):
    """Google rechazó el refresh_token (invalid_grant)."""


@dataclass(frozen=True)
class GoogleCodeExchangeResult:
    access_token: str
    refresh_token: str | None
    google_email: str | None
    scope: str


def is_google_oauth_configured() -> bool:
    return bool(
        settings.google_client_id.strip()
        and settings.google_client_secret.strip()
        and settings.email_token_encryption_key.strip()
    )


def _require_google_credentials() -> tuple[str, str]:
    client_id = settings.google_client_id.strip()
    client_secret = settings.google_client_secret.strip()
    if not client_id or not client_secret:
        raise GoogleOAuthConfigError(
            "GOOGLE_CLIENT_ID y GOOGLE_CLIENT_SECRET deben estar configurados en el servidor."
        )
    return client_id, client_secret


def _fetch_gmail_email(client: httpx.Client, access_token: str) -> str | None:
    try:
        resp = client.get(
            GMAIL_PROFILE_URL,
            headers={"Authorization": f"Bearer {access_token}"},
        )
        if resp.status_code == 200:
            data = resp.json()
            email = data.get("emailAddress")
            return str(email).strip().lower() if email else None
    except httpx.HTTPError:
        return None
    return None


def exchange_auth_code(code: str) -> GoogleCodeExchangeResult:
    """Intercambia el código temporal de Google Identity Services (redirect_uri=postmessage)."""
    client_id, client_secret = _require_google_credentials()

    try:
        with httpx.Client(timeout=15.0) as client:
            resp = client.post(
                GOOGLE_TOKEN_URL,
                data={
                    "code": code,
                    "client_id": client_id,
                    "client_secret": client_secret,
                    "redirect_uri": "postmessage",
                    "grant_type": "authorization_code",
                },
            )
            data = resp.json() if resp.content else {}
            if resp.status_code != 200:
                err_code = data.get("error", "oauth_error")
                err_desc = data.get("error_description") or "No se pudo validar el código de Google."
                raise GoogleOAuthError(f"{err_code}: {err_desc}")

            access_token = str(data.get("access_token") or "")
            if not access_token:
                raise GoogleOAuthError("Google no devolvió un access_token válido.")

            refresh_token = data.get("refresh_token")
            scope = str(data.get("scope") or "")
            google_email = _fetch_gmail_email(client, access_token)

            return GoogleCodeExchangeResult(
                access_token=access_token,
                refresh_token=str(refresh_token) if refresh_token else None,
                google_email=google_email,
                scope=scope,
            )
    except GoogleOAuthError:
        raise
    except httpx.HTTPError as exc:
        raise GoogleOAuthError(
            "Error de red al conectar con Google OAuth."
        ) from exc


def refresh_access_token(refresh_token: str) -> str:
    """Obtiene un access_token temporal (~1h) usando el refresh_token almacenado."""
    client_id, client_secret = _require_google_credentials()

    try:
        with httpx.Client(timeout=15.0) as client:
            resp = client.post(
                GOOGLE_TOKEN_URL,
                data={
                    "refresh_token": refresh_token,
                    "client_id": client_id,
                    "client_secret": client_secret,
                    "grant_type": "refresh_token",
                },
            )
            data = resp.json() if resp.content else {}
            if resp.status_code != 200:
                err_code = str(data.get("error") or "")
                err_desc = str(data.get("error_description") or "")
                if err_code == "invalid_grant":
                    raise GoogleTokenExpiredError(
                        "El permiso de Gmail expiró o fue revocado. Renueva la conexión."
                    )
                raise GoogleOAuthError(
                    f"No se pudo renovar el acceso a Gmail ({err_code or resp.status_code}): {err_desc}"
                )

            access_token = str(data.get("access_token") or "")
            if not access_token:
                raise GoogleOAuthError("Google no devolvió un access_token al renovar.")
            return access_token
    except GoogleOAuthError:
        raise
    except httpx.HTTPError as exc:
        raise GoogleOAuthError(
            "Error de red al renovar el token con Google."
        ) from exc


def revoke_token(token: str) -> None:
    """Revoca el token en Google (best-effort al desconectar la cuenta)."""
    try:
        with httpx.Client(timeout=10.0) as client:
            client.post(GOOGLE_REVOKE_URL, params={"token": token})
    except httpx.HTTPError:
        pass
