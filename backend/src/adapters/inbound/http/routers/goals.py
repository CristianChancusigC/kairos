import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from src.adapters.inbound.http.auth import get_current_user
from src.adapters.inbound.http.schemas.planning import (
    GoalContributionCreate,
    GoalContributionResponse,
    GoalCreate,
    GoalResponse,
    GoalUpdate,
)
from src.adapters.outbound.persistence.db import get_db
from src.adapters.outbound.persistence.models.identity import (
    FinancialAccountModel,
    UserModel,
)
from src.adapters.outbound.persistence.models.planning import (
    FinancialGoalModel,
    GoalContributionModel,
)
from src.domain.enums import GoalStatus

router = APIRouter(prefix="/goals", tags=["Goals"])


@router.get("", response_model=list[GoalResponse])
def list_goals(
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> list[FinancialGoalModel]:
    stmt = (
        select(FinancialGoalModel)
        .where(FinancialGoalModel.user_id == current_user.id)
        .order_by(FinancialGoalModel.deadline.asc())
    )
    return list(db.scalars(stmt).all())


@router.post("", response_model=GoalResponse, status_code=status.HTTP_201_CREATED)
def create_goal(
    payload: GoalCreate,
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> FinancialGoalModel:
    if payload.linked_account_id:
        acc = db.scalar(
            select(FinancialAccountModel).where(
                FinancialAccountModel.id == payload.linked_account_id,
                FinancialAccountModel.user_id == current_user.id,
            )
        )
        if not acc:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Cuenta vinculada no encontrada",
            )

    goal = FinancialGoalModel(
        user_id=current_user.id,
        linked_account_id=payload.linked_account_id,
        name=payload.name.strip(),
        description=payload.description.strip() if payload.description else None,
        target_amount=payload.target_amount,
        current_amount=payload.current_amount,
        deadline=payload.deadline,
        priority=payload.priority,
        status=GoalStatus.COMPLETED
        if payload.current_amount >= payload.target_amount
        else GoalStatus.ACTIVE,
    )
    db.add(goal)
    db.commit()
    db.refresh(goal)
    return goal


@router.patch("/{goal_id}", response_model=GoalResponse)
def update_goal(
    goal_id: uuid.UUID,
    payload: GoalUpdate,
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> FinancialGoalModel:
    goal = db.scalar(
        select(FinancialGoalModel).where(
            FinancialGoalModel.id == goal_id,
            FinancialGoalModel.user_id == current_user.id,
        )
    )
    if not goal:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Objetivo no encontrado"
        )

    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(goal, field, value.strip() if isinstance(value, str) else value)

    db.commit()
    db.refresh(goal)
    return goal


@router.post(
    "/{goal_id}/contributions",
    response_model=GoalContributionResponse,
    status_code=status.HTTP_201_CREATED,
)
def add_contribution(
    goal_id: uuid.UUID,
    payload: GoalContributionCreate,
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> GoalContributionModel:
    goal = db.scalar(
        select(FinancialGoalModel).where(
            FinancialGoalModel.id == goal_id,
            FinancialGoalModel.user_id == current_user.id,
        )
    )
    if not goal:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Objetivo no encontrado"
        )

    contribution = GoalContributionModel(
        goal_id=goal.id,
        transaction_id=payload.transaction_id,
        amount=payload.amount,
        contribution_date=payload.contribution_date,
        notes=payload.notes.strip() if payload.notes else None,
    )
    goal.current_amount += payload.amount
    if goal.current_amount >= goal.target_amount:
        goal.status = GoalStatus.COMPLETED

    db.add(contribution)
    db.commit()
    db.refresh(contribution)
    return contribution


@router.delete("/{goal_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_goal(
    goal_id: uuid.UUID,
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> None:
    goal = db.scalar(
        select(FinancialGoalModel).where(
            FinancialGoalModel.id == goal_id,
            FinancialGoalModel.user_id == current_user.id,
        )
    )
    if not goal:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Objetivo no encontrado"
        )

    db.delete(goal)
    db.commit()