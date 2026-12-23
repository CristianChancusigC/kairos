import uuid
from datetime import date
from decimal import ROUND_HALF_UP, Decimal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import delete, func, or_, select, update
from sqlalchemy.orm import Session

from src.adapters.inbound.http.auth import get_current_user
from src.adapters.inbound.http.routers.transactions import _build_fingerprint
from src.adapters.inbound.http.schemas.financial_entities import (
    AccountBalanceReconcileRequest,
    AccountBalanceReconcileResponse,
    AccountCreate,
    AccountResponse,
    AccountUpdate,
)
from src.adapters.outbound.persistence.db import get_db
from src.adapters.outbound.persistence.models.identity import (
    BankModel,
    FinancialAccountModel,
    PaymentCardModel,
    UserModel,
)
from src.adapters.outbound.persistence.models.planning import FinancialGoalModel
from src.adapters.outbound.persistence.models.transactions import (
    CategoryModel,
    StatementImportModel,
    TransactionModel,
    TransferGroupModel,
)
from src.domain.enums import TransactionType

router = APIRouter(prefix="/accounts", tags=["Accounts"])


def _assert_unique_account(
    db: Session,
    user_id: uuid.UUID,
    bank_id: uuid.UUID,
    name: str,
    masked_number: str,
    exclude_id: uuid.UUID | None = None,
) -> None:
    stmt = select(FinancialAccountModel).where(
        FinancialAccountModel.user_id == user_id,
        FinancialAccountModel.bank_id == bank_id,
        (func.lower(FinancialAccountModel.masked_number) == masked_number.strip().lower())
        | (func.lower(FinancialAccountModel.name) == name.strip().lower()),
    )
    if exclude_id:
        stmt = stmt.where(FinancialAccountModel.id != exclude_id)

    if db.scalar(stmt.limit(1)):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Ya existe una cuenta con el mismo nombre o número en este banco",
        )


def _get_bank(db: Session, user_id: uuid.UUID, bank_id: uuid.UUID) -> BankModel:
    bank = db.scalar(
        select(BankModel).where(BankModel.id == bank_id, BankModel.user_id == user_id)
    )
    if not bank:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Banco no encontrado"
        )
    return bank


@router.get("", response_model=list[AccountResponse])
def list_accounts(
    only_active: bool = True,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[FinancialAccountModel]:
    stmt = select(FinancialAccountModel).where(
        FinancialAccountModel.user_id == current_user.id
    )
    if only_active:
        stmt = stmt.where(FinancialAccountModel.is_active.is_(True))
    return list(db.scalars(stmt.order_by(FinancialAccountModel.name)).all())


@router.post("", response_model=AccountResponse, status_code=status.HTTP_201_CREATED)
def create_account(
    payload: AccountCreate,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> FinancialAccountModel:
    _get_bank(db, current_user.id, payload.bank_id)
    _assert_unique_account(
        db, current_user.id, payload.bank_id, payload.name, payload.masked_number
    )

    account = FinancialAccountModel(
        user_id=current_user.id,
        bank_id=payload.bank_id,
        name=payload.name.strip(),
        account_type=payload.account_type,
        masked_number=payload.masked_number.strip(),
        purpose=payload.purpose.strip() if payload.purpose else None,
        current_balance=payload.current_balance,
        balance_as_of_date=payload.balance_as_of_date or date.today(),
    )
    db.add(account)
    db.commit()
    db.refresh(account)
    return account


@router.patch("/{account_id}", response_model=AccountResponse)
def update_account(
    account_id: uuid.UUID,
    payload: AccountUpdate,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> FinancialAccountModel:
    account = db.scalar(
        select(FinancialAccountModel).where(
            FinancialAccountModel.id == account_id,
            FinancialAccountModel.user_id == current_user.id,
        )
    )
    if not account:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Cuenta no encontrada"
        )

    updates = payload.model_dump(exclude_unset=True)
    bank_id = updates.get("bank_id") or account.bank_id
    if "bank_id" in updates:
        if updates["bank_id"] is None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="El banco no puede estar vacío",
            )
        _get_bank(db, current_user.id, bank_id)

    _assert_unique_account(
        db,
        current_user.id,
        bank_id,
        updates.get("name") or account.name,
        updates.get("masked_number") or account.masked_number,
        exclude_id=account.id,
    )

    balance_changed = (
        "current_balance" in updates
        and updates["current_balance"] is not None
        and updates["current_balance"] != account.current_balance
    )
    for field, value in updates.items():
        setattr(account, field, value.strip() if isinstance(value, str) else value)

    if (balance_changed or account.balance_as_of_date is None) and (
        "balance_as_of_date" not in updates or updates["balance_as_of_date"] is None
    ):
        account.balance_as_of_date = date.today()

    db.commit()
    db.refresh(account)
    return account


@router.delete("/{account_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_account(
    account_id: uuid.UUID,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
    replacement_account_id: uuid.UUID | None = Query(default=None),
    delete_data: bool = Query(default=False),
) -> None:
    account = db.scalar(
        select(FinancialAccountModel).where(
            FinancialAccountModel.id == account_id,
            FinancialAccountModel.user_id == current_user.id,
        )
    )
    if not account:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Cuenta no encontrada"
        )
    if replacement_account_id and delete_data:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Elige transferir los datos o eliminarlos, no ambas opciones",
        )

    tx_filter = (
        TransactionModel.user_id == current_user.id,
        TransactionModel.account_id == account_id,
    )
    has_tx = db.scalar(select(func.count()).select_from(TransactionModel).where(*tx_filter))
    has_cards = db.scalar(
        select(func.count())
        .select_from(PaymentCardModel)
        .where(
            PaymentCardModel.user_id == current_user.id,
            PaymentCardModel.linked_account_id == account_id,
        )
    )

    if replacement_account_id:
        if replacement_account_id == account_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="La cuenta de destino no puede ser la misma",
            )
        target = db.scalar(
            select(FinancialAccountModel).where(
                FinancialAccountModel.id == replacement_account_id,
                FinancialAccountModel.user_id == current_user.id,
            )
        )
        if not target:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Cuenta de destino no encontrada",
            )

        db.execute(
            update(TransactionModel).where(*tx_filter).values(account_id=target.id)
        )
        db.execute(
            update(PaymentCardModel)
            .where(
                PaymentCardModel.user_id == current_user.id,
                PaymentCardModel.linked_account_id == account_id,
            )
            .values(linked_account_id=target.id)
        )
        db.execute(
            update(FinancialGoalModel)
            .where(
                FinancialGoalModel.user_id == current_user.id,
                FinancialGoalModel.linked_account_id == account_id,
            )
            .values(linked_account_id=target.id)
        )
        db.execute(
            update(StatementImportModel)
            .where(
                StatementImportModel.user_id == current_user.id,
                StatementImportModel.account_id == account_id,
            )
            .values(account_id=target.id)
        )
        target.current_balance += account.current_balance
    elif delete_data:
        db.execute(delete(TransactionModel).where(*tx_filter))
        db.execute(
            delete(StatementImportModel).where(
                StatementImportModel.user_id == current_user.id,
                StatementImportModel.account_id == account_id,
            )
        )
    elif has_tx or has_cards:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                "La cuenta tiene movimientos o tarjetas asociadas: "
                "transfiérelos a otra cuenta o elimina también sus datos"
            ),
        )

    db.delete(account)
    db.commit()


@router.post(
    "/{account_id}/reconcile-balance", response_model=AccountBalanceReconcileResponse
)
def reconcile_account_balance(
    account_id: uuid.UUID,
    payload: AccountBalanceReconcileRequest,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> AccountBalanceReconcileResponse:
    """Concilia el saldo real de una cuenta (ej. cuenta flexible) registrando intereses, traspaso o ajuste."""
    account = db.scalar(
        select(FinancialAccountModel).where(
            FinancialAccountModel.id == account_id,
            FinancialAccountModel.user_id == current_user.id,
        )
    )
    if not account:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Cuenta no encontrada"
        )

    rec_date = payload.reconcile_date or date.today()
    actual = payload.actual_balance.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    delta = (actual - account.current_balance).quantize(
        Decimal("0.01"), rounding=ROUND_HALF_UP
    )

    if delta == Decimal("0.00"):
        account.balance_as_of_date = rec_date
        db.commit()
        db.refresh(account)
        return AccountBalanceReconcileResponse(
            account=AccountResponse.model_validate(account),
            delta=delta,
            transaction_id=None,
        )

    tx_id: uuid.UUID | None = None
    unique_ref = f"reconcile-{uuid.uuid4().hex[:12]}"

    if payload.reason == "interest":
        if delta <= 0:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Los intereses ganados requieren que el saldo real sea mayor al saldo actual en Kairos.",
            )
        interest_cat = db.scalar(
            select(CategoryModel).where(
                or_(
                    CategoryModel.user_id.is_(None),
                    CategoryModel.user_id == current_user.id,
                ),
                func.lower(CategoryModel.name).in_(["intereses", "rendimientos", "ingresos"]),
            )
        )
        desc = (payload.notes or "Intereses ganados").strip()[:255]
        tx = TransactionModel(
            user_id=current_user.id,
            account_id=account.id,
            category_id=interest_cat.id if interest_cat else None,
            transaction_date=rec_date,
            reference_number=unique_ref,
            description=desc,
            amount=delta,
            currency="USD",
            transaction_type=TransactionType.INCOME.value,
            source="manual",
            affects_balance=True,
            needs_review=False,
            fingerprint_hash=_build_fingerprint(
                current_user.id,
                account.id,
                rec_date,
                delta,
                TransactionType.INCOME.value,
                desc,
                unique_ref,
            ),
            notes="Conciliación de saldo (intereses)",
        )
        db.add(tx)
        db.flush()
        tx_id = tx.id
        account.current_balance = actual
        account.balance_as_of_date = rec_date

    elif payload.reason == "transfer":
        if not payload.counterpart_account_id or payload.counterpart_account_id == account.id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Selecciona la otra cuenta involucrada en el traspaso.",
            )
        counter_acc = db.scalar(
            select(FinancialAccountModel).where(
                FinancialAccountModel.id == payload.counterpart_account_id,
                FinancialAccountModel.user_id == current_user.id,
            )
        )
        if not counter_acc:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Cuenta contraparte no encontrada.",
            )
        abs_delta = abs(delta)
        is_inflow = delta > 0
        main_type = (
            TransactionType.TRANSFER_IN.value
            if is_inflow
            else TransactionType.TRANSFER_OUT.value
        )
        counter_type = (
            TransactionType.TRANSFER_OUT.value
            if is_inflow
            else TransactionType.TRANSFER_IN.value
        )
        desc = (payload.notes or "Traspaso entre cuentas").strip()[:255]
        group = TransferGroupModel(
            user_id=current_user.id,
            group_type="internal_transfer",
            notes=desc,
        )
        db.add(group)
        db.flush()

        tx_main = TransactionModel(
            user_id=current_user.id,
            account_id=account.id,
            transfer_group_id=group.id,
            transaction_date=rec_date,
            reference_number=unique_ref,
            description=desc,
            amount=abs_delta,
            currency="USD",
            transaction_type=main_type,
            source="manual",
            affects_balance=True,
            needs_review=False,
            fingerprint_hash=_build_fingerprint(
                current_user.id,
                account.id,
                rec_date,
                abs_delta,
                main_type,
                desc,
                str(group.id),
            ),
        )
        tx_counter = TransactionModel(
            user_id=current_user.id,
            account_id=counter_acc.id,
            transfer_group_id=group.id,
            transaction_date=rec_date,
            reference_number=unique_ref,
            description=desc,
            amount=abs_delta,
            currency="USD",
            transaction_type=counter_type,
            source="manual",
            affects_balance=True,
            needs_review=False,
            fingerprint_hash=_build_fingerprint(
                current_user.id,
                counter_acc.id,
                rec_date,
                abs_delta,
                counter_type,
                desc,
                str(group.id),
            ),
        )
        db.add_all([tx_main, tx_counter])
        db.flush()
        tx_id = tx_main.id
        account.current_balance = actual
        account.balance_as_of_date = rec_date
        if is_inflow:
            counter_acc.current_balance -= abs_delta
        else:
            counter_acc.current_balance += abs_delta

    else:
        abs_delta = abs(delta)
        desc = (payload.notes or "Ajuste manual de saldo").strip()[:255]
        tx = TransactionModel(
            user_id=current_user.id,
            account_id=account.id,
            transaction_date=rec_date,
            reference_number=unique_ref,
            description=desc,
            amount=abs_delta,
            currency="USD",
            transaction_type=TransactionType.BALANCE_ADJUSTMENT.value,
            source="manual",
            affects_balance=True,
            needs_review=False,
            fingerprint_hash=_build_fingerprint(
                current_user.id,
                account.id,
                rec_date,
                abs_delta,
                TransactionType.BALANCE_ADJUSTMENT.value,
                desc,
                unique_ref,
            ),
            notes=f"Ajuste de saldo ({'+' if delta > 0 else '-'}${abs_delta:.2f})",
        )
        db.add(tx)
        db.flush()
        tx_id = tx.id
        account.current_balance = actual
        account.balance_as_of_date = rec_date

    db.commit()
    db.refresh(account)
    return AccountBalanceReconcileResponse(
        account=AccountResponse.model_validate(account),
        delta=delta,
        transaction_id=tx_id,
    )