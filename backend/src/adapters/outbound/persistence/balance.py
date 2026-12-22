from datetime import date
from typing import Literal

BalanceImpactMode = Literal["auto", "all", "none"]


def should_affect_balance(
    *,
    mode: BalanceImpactMode,
    tx_date: date,
    balance_as_of_date: date | None,
) -> bool:
    """
    Determina si un movimiento debe modificar el saldo actual de una cuenta.

    - 'none': predomina y nunca modifica el saldo (solo registro histórico).
    - 'all': predomina y siempre modifica el saldo.
    - 'auto': modifica el saldo solo si la fecha del movimiento es igual o posterior
      a la fecha de referencia del saldo de la cuenta (`balance_as_of_date`).
    """
    if mode == "none":
        return False
    if mode == "all":
        return True
    if balance_as_of_date is None:
        return True
    return tx_date >= balance_as_of_date
