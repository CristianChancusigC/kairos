from typing import Annotated, Any

import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jwt import PyJWKClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from src.adapters.outbound.persistence.db import get_db
from src.adapters.outbound.persistence.models.identity import UserModel
from src.config import settings

bearer_scheme = HTTPBearer(auto_error=True)
jwks_client = PyJWKClient(settings.entra_jwks_url, cache_keys=True)


def verify_jwt_token(
    credentials: Annotated[HTTPAuthorizationCredentials, Depends(bearer_scheme)],
) -> dict[str, Any]:
    token = credentials.credentials
    try:
        signing_key = jwks_client.get_signing_key_from_jwt(token)
        payload: dict[str, Any] = jwt.decode(
            token,
            signing_key.key,
            algorithms=["RS256"],
            audience=settings.entra_audiences,
            issuer=settings.entra_issuer,
        )
    except jwt.ExpiredSignatureError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token expirado",
        ) from exc
    except jwt.PyJWTError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token inválido",
        ) from exc

    scopes = str(payload.get("scp", "")).split()
    if "access_as_user" not in scopes:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Permiso insuficiente (falta scope access_as_user)",
        )

    return payload

def _extract_email(claims: dict[str, Any], external_id: str) -> str:
    if claims.get("email"):
        return str(claims["email"])
    if isinstance(claims.get("emails"), list) and claims["emails"]:
        return str(claims["emails"][0])
    if claims.get("preferred_username"):
        return str(claims["preferred_username"])
    return f"{external_id}@unknown.local"

def get_current_user(
    claims: Annotated[dict[str, Any], Depends(verify_jwt_token)],
    db: Annotated[Session, Depends(get_db)],
) -> UserModel:
    external_id = claims.get("oid") or claims.get("sub")
    if not external_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="El token no contiene identificador de usuario",
        )

    email = _extract_email(claims, external_id)
    full_name = claims.get("name") or email.split("@")[0]

    # 1. Buscar por external_auth_id
    user = db.scalar(
        select(UserModel).where(UserModel.external_auth_id == external_id)
    )
    if user:
        # Si antes se guardó con el código fallback, actualiza al correo real
        if user.email.endswith("@unknown.local") and not email.endswith("@unknown.local"):
            user.email = email
            db.commit()
            db.refresh(user)
        return user

    # 2. Si se borró en Entra y volvió a registrarse con el mismo correo, re-vincular
    if not email.endswith("@unknown.local"):
        existing_by_email = db.scalar(
            select(UserModel).where(UserModel.email == email)
        )
        if existing_by_email:
            existing_by_email.external_auth_id = external_id
            if not existing_by_email.full_name:
                existing_by_email.full_name = full_name
            db.commit()
            db.refresh(existing_by_email)
            return existing_by_email

    # 3. Usuario completamente nuevo
    user = UserModel(
        external_auth_id=external_id,
        email=email,
        full_name=full_name,
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user