from typing import Annotated

from fastapi import APIRouter, Depends

from src.adapters.inbound.http.auth import get_current_user
from src.adapters.outbound.persistence.models.identity import UserModel

router = APIRouter(prefix="/api/v1", tags=["Users"])


@router.get("/me")
def read_current_user(
    current_user: Annotated[UserModel, Depends(get_current_user)],
) -> dict:
    return {
        "id": str(current_user.id),
        "external_auth_id": current_user.external_auth_id,
        "email": current_user.email,
        "full_name": current_user.full_name,
        "base_currency": current_user.base_currency,
    }