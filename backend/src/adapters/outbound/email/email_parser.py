import re
from dataclasses import dataclass
from datetime import date
from decimal import Decimal, InvalidOperation
from typing import Literal

from src.domain.enums import TransactionType
from src.ports.ai_provider import AIProviderPort

NON_TRANSACTIONAL_PATTERNS = (
    r"c[oó]digo\s+de\s+(seguridad|verificaci[oó]n|acceso)",
    r"clave\s+temporal",
    r"\botp\b",
    r"inicio\s+de\s+sesi[oó]n",
    r"cambio\s+de\s+clave",
    r"cambio\s+de\s+contrase[nñ]a",
    r"estado\s+de\s+cuenta\s+(disponible|mensual|electr[oó]nico)",
    r"te\s+enviamos\s+tu\s+estado\s+de\s+cuenta",
    r"recuperaci[oó]n\s+de\s+contrase[nñ]a",
    r"actualizaci[oó]n\s+de\s+datos",
)

INCOME_HINTS = (
    "recibiste una transferencia",
    "te transfirieron",
    "transferencia recibida",
    "realizado una transferencia a tu cuenta",
    "fue acreditado en tu cuenta",
    "acreditado en tu cuenta",
    "depósito recibido",
    "deposito recibido",
    "abono en cuenta",
    "reembolso",
    "devoluci",
)

OUTGOING_HINTS = (
    "cuenta beneficiario",
    "banco beneficiario",
    "cuenta débito",
    "cuenta debito",
    "pago de servicio",
    "realizaste una transferencia",
    "has realizado un consumo",
)

SPANISH_MONTHS: dict[str, int] = {
    "ene": 1,
    "feb": 2,
    "mar": 3,
    "abr": 4,
    "may": 5,
    "jun": 6,
    "jul": 7,
    "ago": 8,
    "sep": 9,
    "set": 9,
    "oct": 10,
    "nov": 11,
    "dic": 12,
}


CARD_PAYMENT_EMAIL_RE = re.compile(
    r"\b\d+-(?:visa|mastercard|diners|titanium|discover)\s+bp\b"
    r"|pago\s+(?:de\s+)?tarjeta\s+de\s+cr[eé]dito",
    re.IGNORECASE,
)
FLEXIBLE_FROM_RE = re.compile(
    r"retiro\s+(?:de\s+dinero\s+)?de\s+(?:tu\s+)?(?:flexiahorro|ahorro\s+programado|ahorro\s+flexible)",
    re.IGNORECASE,
)
FLEXIBLE_TO_RE = re.compile(
    r"(?:aporte|dep[oó]sito|transferencia)\s+(?:a|hacia)\s+(?:tu\s+)?(?:flexiahorro|ahorro\s+programado|ahorro\s+flexible)",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class ParsedEmailTransaction:
    amount: Decimal
    transaction_date: date
    description: str
    transaction_type: Literal["income", "expense"]
    last4: str | None = None
    destination_last4: str | None = None
    reference_number: str | None = None
    is_card: bool = False
    is_card_payment: bool = False
    flexible_transfer: Literal["from_flexible", "to_flexible"] | None = None


@dataclass(frozen=True)
class EmailParseOutcome:
    status: Literal["parsed", "ignored"]
    transaction: ParsedEmailTransaction | None
    method: Literal["regex", "llm", "ignored"]
    reason: str | None = None


def parse_decimal_amount(raw: str) -> Decimal | None:
    cleaned = re.sub(r"[^\d.,]", "", raw.strip())
    if not cleaned:
        return None

    if "," in cleaned and "." in cleaned:
        if cleaned.rfind(",") > cleaned.rfind("."):
            cleaned = cleaned.replace(".", "").replace(",", ".")
        else:
            cleaned = cleaned.replace(",", "")
    elif "," in cleaned:
        parts = cleaned.split(",")
        if len(parts[-1]) == 2:
            cleaned = "".join(parts[:-1]) + "." + parts[-1]
        else:
            cleaned = cleaned.replace(",", "")

    try:
        val = Decimal(cleaned).quantize(Decimal("0.01"))
    except InvalidOperation:
        return None
    return val if val > 0 else None


def parse_email_date(raw: str, fallback_date: date) -> date:
    s = raw.strip()

    # 1. YYYY-MM-DD o YYYY/MM/DD
    m = re.search(r"\b(\d{4})[/-](\d{1,2})[/-](\d{1,2})\b", s)
    if m:
        year, month, day = int(m.group(1)), int(m.group(2)), int(m.group(3))
        try:
            return date(year, month, day)
        except ValueError:
            pass

    # 2. D/Mes/YYYY o DD-dic-2026 o DD de dic de 2026 (ej. "4/Diciembre/2026 8:05")
    m = re.search(
        r"\b(\d{1,2})[\s\-/]+(?:de\s+)?([a-záéíóú]{3,})\.?[\s\-/]+(?:de\s+)?(\d{4})\b",
        s,
        re.IGNORECASE,
    )
    if m:
        day = int(m.group(1))
        mon_key = m.group(2).lower()[:3]
        year = int(m.group(3))
        if mon_key in SPANISH_MONTHS:
            try:
                return date(year, SPANISH_MONTHS[mon_key], day)
            except ValueError:
                pass

    # 3. DD/MM/YYYY (Pichincha) o MM/DD/YYYY (Produbanco): desambigua usando fallback_date
    m = re.search(r"\b(\d{1,2})[/-](\d{1,2})[/-](\d{4})\b", s)
    if m:
        first, second, year = int(m.group(1)), int(m.group(2)), int(m.group(3))
        candidates: list[date] = []
        try:
            candidates.append(date(year, second, first))  # DD/MM/YYYY
        except ValueError:
            pass
        try:
            mdy = date(year, first, second)  # MM/DD/YYYY
            if mdy not in candidates:
                candidates.append(mdy)
        except ValueError:
            pass

        if len(candidates) == 1:
            return candidates[0]
        if len(candidates) == 2:
            dmy, mdy = candidates[0], candidates[1]
            if abs((mdy - fallback_date).days) < abs((dmy - fallback_date).days):
                return mdy
            return dmy

    return fallback_date


def is_non_transactional_email(subject: str, body: str) -> bool:
    combined = f"{subject}\n{body[:600]}".lower()
    return any(re.search(pat, combined) for pat in NON_TRANSACTIONAL_PATTERNS)


def sanitize_email_text(text: str) -> str:
    """Elimina PII evidente (nombres en saludos, cédulas, correos, teléfonos) antes del fallback IA."""
    sanitized = re.sub(r"(?im)^hola[\s,]+[^\n]+$", "Hola, [TITULAR]", text)
    sanitized = re.sub(
        r"(?im)^estimado(?:/a)?,?\s*\n[^\n]+$",
        "Estimado/a\n[TITULAR]",
        sanitized,
    )
    sanitized = re.sub(
        r"(?im)^tu\s+c[eé]dula\s+termina\s+en.*$", "[CEDULA_OCULTA]", sanitized
    )
    sanitized = re.sub(
        r"(?im)^((?:nombre(?:\s+del\s+beneficiario)?|beneficiario)\s*:?)\s+[^\n]+$",
        r"\1 [BENEFICIARIO]",
        sanitized,
    )
    sanitized = re.sub(r"[\w.+-]+@[\w-]+\.[\w.-]+", "[EMAIL]", sanitized)
    sanitized = re.sub(r"\b09\d{8}\b", "[TELEFONO]", sanitized)
    sanitized = re.sub(r"\b\d{10,}\b", "[NUM_OCULTO]", sanitized)
    return sanitized[:1500]


def _extract_field(body: str, labels: tuple[str, ...]) -> str | None:
    for label in labels:
        m = re.search(
            rf"(?im)^\s*{label}\s*:?[ \t]+([^\n]+?)\s*$",
            body,
        )
        if m and m.group(1).strip():
            return m.group(1).strip()

        m2 = re.search(
            rf"(?im)^\s*{label}\s*:?\s*\n\s*([^\n]+?)\s*$",
            body,
        )
        if m2 and m2.group(1).strip():
            return m2.group(1).strip()
    return None


def _detect_transaction_type(subject: str, body: str) -> Literal["income", "expense"]:
    lower = f"{subject}\n{body}".lower()
    if any(hint in lower for hint in INCOME_HINTS):
        return TransactionType.INCOME.value
    if any(hint in lower for hint in OUTGOING_HINTS):
        return TransactionType.EXPENSE.value
    return TransactionType.EXPENSE.value


def _extract_origin_last4(
    body: str, tx_type: Literal["income", "expense"]
) -> tuple[str | None, bool]:
    # 1. Etiqueta directa en la misma línea:
    #    - Pichincha nuevo formato: "Cuenta de origen: ******4432"
    #    - Produbanco: "Cuenta Débito: XXXXXXXXXXXXX00374"
    origin_inline = _extract_field(
        body, (r"cuenta\s+de\s+origen", r"cuenta\s+d[eé]bito", r"cuenta\s+origen")
    )
    if origin_inline:
        m_digits = re.search(r"(\d{3,4})\b", origin_inline)
        if m_digits:
            return m_digits.group(1), False

    # 2. Bloque Pichincha antiguo: "Cuenta de origen\nNúmero de cuenta: ******4432"
    #    (estrictamente en la línea siguiente para jamás saltar hacia "Cuenta destino")
    origin_block = re.search(
        r"(?im)cuenta\s+de\s+origen\s*\n\s*(?:n[uú]mero\s+de\s+cuenta|cuenta)\s*:?\s*[*xX\s]*(\d{3,4})\b",
        body,
    )
    if origin_block:
        return origin_block.group(1), False

    # 3. Ingreso acreditado en cuenta propia: "acreditado en tu cuenta XXXXXX00374" o "Cuenta Destino: XXXXXX00374"
    if tx_type == TransactionType.INCOME:
        credited_inline = re.search(
            r"(?i)acreditado\s+en\s+tu\s+cuenta\s+[*xX\s]*\d*?(\d{4})\b",
            body,
        )
        if credited_inline:
            return credited_inline.group(1), False

        dest_as_own = _extract_field(body, (r"cuenta\s+destino",))
        if dest_as_own:
            m_digits = re.search(r"(\d{3,4})\b", dest_as_own)
            if m_digits:
                return m_digits.group(1), False

    # 4. Tarjeta explícita: "Tarjeta usada: 188" o "Tarjeta: XXXX7348"
    card_field = _extract_field(
        body, (r"tarjeta\s+usada", r"n[uú]mero\s+de\s+tarjeta", r"tarjeta")
    )
    if card_field:
        card_digits = re.search(r"(\d{3,4})\b", card_field)
        if card_digits:
            return card_digits.group(1), True

    # 5. Tarjeta en línea: "Tarjeta ... XXXX7348" / "terminada en 7348" / "****7348"
    card_match = re.search(
        r"(?i)tarjeta[^\n]*?(?:[*xX]{2,}|terminada\s+en\s+|finalizada\s+en\s+)(\d{3,4})\b",
        body,
    )
    if card_match:
        return card_match.group(1), True

    # 6. Si el correo solo menciona "Cuenta Beneficiario" (Produbanco saliente), NO tomarla como cuenta origen
    if re.search(r"(?i)cuenta\s+beneficiario", body):
        return None, False

    # 7. Genérico: cualquier número enmascarado ******4432 o XXXX7348
    generic = re.search(r"(?:[*xX]{3,})\s*\d*?(\d{4})\b", body)
    if generic:
        is_card = bool(
            re.search(r"(?i)tarjeta|consumo|visa|mastercard|diners|titanium", body)
        )
        return generic.group(1), is_card

    return None, False


def _extract_destination_last4(
    body: str, tx_type: Literal["income", "expense"]
) -> str | None:
    """Extrae últimos 3-4 dígitos de cuenta destino/beneficiario en transferencias salientes."""
    if tx_type != TransactionType.EXPENSE:
        return None

    # Produbanco: "Cuenta Beneficiario: XXXXXX88201"
    benef_acc = _extract_field(body, (r"cuenta\s+beneficiario", r"cuenta\s+destino"))
    if benef_acc:
        m_digits = re.search(r"(\d{3,4})\b", benef_acc)
        if m_digits:
            return m_digits.group(1)

    # Pichincha: bloque "Cuenta destino\nNombre: ...\nNúmero de cuenta: ******0900"
    dest_block = re.search(
        r"(?is)cuenta\s+(?:de\s+)?(?:destino|beneficiaria|acreditada).*?(?:n[uú]mero\s+de\s+cuenta|cuenta)\s*:?\s*[*xX\s]*(\d{3,4})\b",
        body,
    )
    if dest_block:
        return dest_block.group(1)
    return None


def parse_email_with_regex(
    subject: str,
    body: str,
    fallback_date: date,
) -> ParsedEmailTransaction | None:
    """Extrae consumos/transferencias de Banco Pichincha, Produbanco y notificaciones estándar."""
    amount_raw = _extract_field(
        body,
        (
            r"monto(?:\s+de\s+consumo)?",
            r"valor(?:\s+del\s+consumo|\s+total)?",
            r"importe",
            r"total\s+a\s+pagar",
        ),
    )
    if not amount_raw:
        inline_amt = re.search(
            r"(?i)(?:monto\s+de|valor\s+de|por|consumo\s+de|compra\s+de)\s*(?:usd|us\$|\$)?\s*([\d.,]+)",
            body,
        )
        if inline_amt:
            amount_raw = inline_amt.group(1)

    if not amount_raw:
        return None

    amount = parse_decimal_amount(amount_raw)
    if amount is None:
        return None

    description = _extract_field(
        body,
        (
            r"comercio",
            r"establecimiento",
            r"local",
            r"concepto",
            r"motivo",
            r"descripci[oó]n",
            r"servicio",
            r"transacci[oó]n",
        ),
    )

    if not description:
        inline_merchant = re.search(
            r"(?i)(?:en\s+el\s+comercio|en\s+el\s+establecimiento|comercio)\s*:?\s*([^\n.,;]{3,60})",
            body,
        )
        if inline_merchant:
            description = inline_merchant.group(1).strip()

    if not description:
        if re.search(r"(?i)transferencia", f"{subject} {body}"):
            description = "Transferencia bancaria"
        elif re.search(r"(?i)consumo|compra", f"{subject} {body}"):
            description = "Consumo con tarjeta"
        else:
            return None

    description = re.sub(r"\s+", " ", description).strip()[:120]

    date_raw = _extract_field(
        body,
        (
            r"fecha(?:\s+y\s+hora|\s+de\s+consumo|\s+de\s+transacci[oó]n)?",
        ),
    )
    tx_date = parse_email_date(date_raw, fallback_date) if date_raw else fallback_date

    ref_raw = _extract_field(
        body,
        (
            r"n(?:ro\.?|°|umero)?\s+(?:de\s+)?comprobante",
            r"documento",
            r"comprobante",
            r"n[uú]mero\s+de\s+documento",
            r"autorizaci[oó]n",
            r"n(?:ro\.?|°|umero)?\s+autorizaci[oó]n",
            r"referencia",
        ),
    )
    reference_number = re.sub(r"\s+", "", ref_raw)[:64] if ref_raw else None

    tx_type = _detect_transaction_type(subject, body)
    last4, is_card = _extract_origin_last4(body, tx_type)
    destination_last4 = _extract_destination_last4(body, tx_type)
    combined_text = f"{subject}\n{body}"
    if not is_card and re.search(
        r"(?i)notificaci[oó]n\s+de\s+consumos|tarjeta\s+de\s+cr[eé]dito|has\s+realizado\s+un\s+consumo",
        combined_text,
    ):
        is_card = True

    is_card_payment = bool(
        not is_card and CARD_PAYMENT_EMAIL_RE.search(combined_text)
    )
    flexible_transfer: Literal["from_flexible", "to_flexible"] | None = None
    if FLEXIBLE_FROM_RE.search(combined_text):
        flexible_transfer = "from_flexible"
    elif FLEXIBLE_TO_RE.search(combined_text):
        flexible_transfer = "to_flexible"

    return ParsedEmailTransaction(
        amount=amount,
        transaction_date=tx_date,
        description=description,
        transaction_type=tx_type,
        last4=last4,
        destination_last4=destination_last4,
        reference_number=reference_number,
        is_card=is_card,
        is_card_payment=is_card_payment,
        flexible_transfer=flexible_transfer,
    )


def parse_email_transaction(
    subject: str,
    body: str,
    fallback_date: date,
    ai_provider: AIProviderPort | None = None,
    account_hints: list[str] | None = None,
) -> EmailParseOutcome:
    if is_non_transactional_email(subject, body):
        return EmailParseOutcome(
            status="ignored",
            transaction=None,
            method="ignored",
            reason="Correo no transaccional (código OTP, inicio de sesión o aviso informativo).",
        )

    regex_tx = parse_email_with_regex(subject, body, fallback_date)
    if regex_tx is not None:
        return EmailParseOutcome(status="parsed", transaction=regex_tx, method="regex")

    if ai_provider is None:
        return EmailParseOutcome(
            status="ignored",
            transaction=None,
            method="ignored",
            reason="No coincide con un movimiento bancario reconocido.",
        )

    sanitized = sanitize_email_text(body)
    if account_hints:
        hints_line = "Cuentas del usuario (referencia): " + ", ".join(account_hints[:12])
        sanitized = f"{hints_line}\n\n{sanitized}"[:1500]
    ai_data = ai_provider.extract_email_transaction(
        subject=subject,
        sanitized_body=sanitized,
        fallback_date=fallback_date.isoformat(),
    )
    if not ai_data or not ai_data.get("is_transaction"):
        return EmailParseOutcome(
            status="ignored",
            transaction=None,
            method="ignored",
            reason="La IA determinó que el correo no corresponde a un movimiento financiero.",
        )

    raw_amount = ai_data.get("amount")
    amount = parse_decimal_amount(str(raw_amount)) if raw_amount is not None else None
    if amount is None:
        return EmailParseOutcome(
            status="ignored",
            transaction=None,
            method="ignored",
            reason="No se pudo identificar un monto válido en el correo.",
        )

    raw_desc = str(ai_data.get("description") or "").strip()
    if not raw_desc:
        return EmailParseOutcome(
            status="ignored",
            transaction=None,
            method="ignored",
            reason="No se pudo identificar el comercio o concepto del movimiento.",
        )

    raw_date = str(ai_data.get("transaction_date") or "")
    tx_date = parse_email_date(raw_date, fallback_date) if raw_date else fallback_date

    raw_type = str(ai_data.get("transaction_type") or "expense").lower()
    tx_type: Literal["income", "expense"] = (
        "income" if raw_type == "income" else "expense"
    )

    raw_last4 = re.sub(r"\D", "", str(ai_data.get("last4") or ""))
    last4 = raw_last4[-4:] if len(raw_last4) >= 3 else None

    raw_dest4 = re.sub(r"\D", "", str(ai_data.get("destination_last4") or ""))
    destination_last4 = raw_dest4[-4:] if len(raw_dest4) >= 3 else None

    raw_ref = str(ai_data.get("reference_number") or "").strip()
    ref_num = raw_ref[:64] if raw_ref else None

    return EmailParseOutcome(
        status="parsed",
        transaction=ParsedEmailTransaction(
            amount=amount,
            transaction_date=tx_date,
            description=raw_desc[:120],
            transaction_type=tx_type,
            last4=last4,
            destination_last4=destination_last4,
            reference_number=ref_num,
            is_card=bool(ai_data.get("is_card")),
        ),
        method="llm",
    )
