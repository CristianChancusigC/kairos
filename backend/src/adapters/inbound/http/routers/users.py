import uuid
from typing import Annotated

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy.orm import Session

from src.adapters.inbound.http.auth import get_current_user
from src.adapters.outbound.persistence.db import get_db
from src.adapters.outbound.persistence.models.identity import UserModel

router = APIRouter(tags=["Users"])


class UserProfileResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    external_auth_id: str
    email: str
    full_name: str
    base_currency: str


class UserProfileUpdate(BaseModel):
    full_name: str = Field(..., min_length=1, max_length=120)

    @field_validator("full_name")
    @classmethod
    def validate_full_name(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("El nombre no puede estar vacío")
        return cleaned


@router.get("/me", response_model=UserProfileResponse)
def read_current_user(
    current_user: Annotated[UserModel, Depends(get_current_user)],
) -> UserModel:
    return current_user


@router.patch("/me", response_model=UserProfileResponse)
def update_current_user(
    payload: UserProfileUpdate,
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> UserModel:
    current_user.full_name = payload.full_name
    db.commit()
    db.refresh(current_user)
    return current_user
