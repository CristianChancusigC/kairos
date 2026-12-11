from cryptography.fernet import Fernet, InvalidToken

from src.config import settings


class TokenEncryptionConfigError(RuntimeError):
    """Falta la llave Fernet o tiene un formato inválido."""


class TokenDecryptionError(RuntimeError):
    """No se pudo descifrar el token almacenado."""


def _get_fernet(encryption_key: str | None = None) -> Fernet:
    raw_key = (
        encryption_key
        if encryption_key is not None
        else settings.email_token_encryption_key
    ).strip()
    if not raw_key:
        raise TokenEncryptionConfigError(
            "EMAIL_TOKEN_ENCRYPTION_KEY no está configurada en el servidor."
        )
    try:
        return Fernet(raw_key.encode("utf-8"))
    except Exception as exc:
        raise TokenEncryptionConfigError(
            "EMAIL_TOKEN_ENCRYPTION_KEY no tiene un formato Fernet válido."
        ) from exc


def encrypt_token(plain_token: str, encryption_key: str | None = None) -> str:
    fernet = _get_fernet(encryption_key)
    return fernet.encrypt(plain_token.encode("utf-8")).decode("utf-8")


def decrypt_token(encrypted_token: str, encryption_key: str | None = None) -> str:
    fernet = _get_fernet(encryption_key)
    try:
        return fernet.decrypt(encrypted_token.encode("utf-8")).decode("utf-8")
    except InvalidToken as exc:
        raise TokenDecryptionError(
            "No se pudo descifrar el token guardado. Renueva la conexión con Gmail."
        ) from exc
