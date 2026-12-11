import uuid
from datetime import date
from decimal import Decimal

import pytest
from cryptography.fernet import Fernet
from pydantic import ValidationError

from src.adapters.inbound.http.schemas.email_sync import SenderRule
from src.adapters.outbound.email.email_parser import (
    parse_email_transaction,
    sanitize_email_text,
)
from src.adapters.outbound.email.gmail_client import html_to_clean_text
from src.adapters.outbound.email.token_crypto import (
    TokenDecryptionError,
    TokenEncryptionConfigError,
    decrypt_token,
    encrypt_token,
)


def test_fernet_roundtrip_and_invalid_key():
    key = Fernet.generate_key().decode("utf-8")
    other_key = Fernet.generate_key().decode("utf-8")
    token = "1//0g_example_refresh_token_value"

    encrypted = encrypt_token(token, encryption_key=key)
    assert encrypted != token
    assert decrypt_token(encrypted, encryption_key=key) == token

    with pytest.raises(TokenDecryptionError):
        decrypt_token(encrypted, encryption_key=other_key)

    with pytest.raises(TokenEncryptionConfigError):
        encrypt_token(token, encryption_key="")


def test_sender_rule_validation():
    acc_id = uuid.uuid4()
    card_id = uuid.uuid4()

    rule = SenderRule(
        email="  Notificaciones@Pichincha.COM ",
        label="  Banco Pichincha  ",
        account_id=acc_id,
    )
    assert rule.email == "notificaciones@pichincha.com"
    assert rule.label == "Banco Pichincha"
    assert rule.account_id == acc_id
    assert rule.card_id is None

    with pytest.raises(ValidationError):
        SenderRule(email="no-es-correo")

    with pytest.raises(ValidationError):
        SenderRule(
            email="servicios@banco.com",
            account_id=acc_id,
            card_id=card_id,
        )


def test_parse_banco_pichincha_transfer_html_without_llm():
    html_body = """
    <html><body>
      <div>TITULAR PRUEBA</div>
      <div>Tu cédula termina en: ******* 3924</div>
      <p>¡Transferencia exitosa!</p>
      <p>Hola, TITULAR PRUEBA,</p>
      <p>Realizaste una transferencia.</p>
      <table>
        <tr><td>Detalle de la transacción</td></tr>
        <tr><td>Monto:</td><td>2.50</td></tr>
        <tr><td>Concepto</td><td>Regalo Navidad TCS</td></tr>
        <tr><td>Cuenta de origen</td></tr>
        <tr><td>Número de cuenta:</td><td>******4432</td></tr>
        <tr><td>Cuenta destino</td></tr>
        <tr><td>Nombre:</td><td>BENEFICIARIO PRUEBA</td></tr>
        <tr><td>Número de cuenta:</td><td>******0900</td></tr>
        <tr><td>Documento:</td><td>54728888</td></tr>
        <tr><td>Fecha:</td><td>10/12/2026</td></tr>
      </table>
    </body></html>
    """
    clean_text = html_to_clean_text(html_body)
    outcome = parse_email_transaction(
        subject="NOTIFICACION BANCO PICHINCHA",
        body=clean_text,
        fallback_date=date(2026, 12, 10),
        ai_provider=None,
    )

    assert outcome.status == "parsed"
    assert outcome.method == "regex"
    assert outcome.transaction is not None
    assert outcome.transaction.amount == Decimal("2.50")
    assert outcome.transaction.description == "Regalo Navidad TCS"
    assert outcome.transaction.transaction_date == date(2026, 12, 10)
    assert outcome.transaction.transaction_type == "expense"
    assert outcome.transaction.last4 == "4432"
    assert outcome.transaction.destination_last4 == "0900"
    assert outcome.transaction.reference_number == "54728888"
    assert outcome.transaction.is_card is False


def test_parse_credit_card_consumption_notification():
    body = """
    Estimado cliente, se ha registrado un consumo con su tarjeta.
    Tarjeta: XXXX7348
    Comercio: SUPERMAXI EL BOSQUE
    Valor: $42.75
    Fecha: 09/12/2026 14:22
    Autorización: 981234
    """
    outcome = parse_email_transaction(
        subject="Notificación de Consumos",
        body=body,
        fallback_date=date(2026, 12, 9),
        ai_provider=None,
    )

    assert outcome.status == "parsed"
    assert outcome.method == "regex"
    assert outcome.transaction is not None
    assert outcome.transaction.amount == Decimal("42.75")
    assert outcome.transaction.description == "SUPERMAXI EL BOSQUE"
    assert outcome.transaction.transaction_date == date(2026, 12, 9)
    assert outcome.transaction.transaction_type == "expense"
    assert outcome.transaction.last4 == "7348"
    assert outcome.transaction.reference_number == "981234"
    assert outcome.transaction.is_card is True


def test_parse_pichincha_credit_card_html_with_3_digit_suffix_and_comma_decimal():
    html_body = """
    <html><body>
      <div>TARJETA DE CRÉDITO</div>
      <h1>Has realizado un consumo</h1>
      <table>
        <tr><td>Valor</td><td>$ 36,05</td></tr>
        <tr><td>Establecimiento</td><td>SUPER AKI TERMINAL G</td></tr>
        <tr><td>Tarjeta usada</td><td>188</td></tr>
        <tr><td>Fecha</td><td>2026-12-10 12:57</td></tr>
      </table>
    </body></html>
    """
    clean_text = html_to_clean_text(html_body)
    outcome = parse_email_transaction(
        subject="Notificación de Consumos",
        body=clean_text,
        fallback_date=date(2026, 12, 10),
        ai_provider=None,
    )

    assert outcome.status == "parsed"
    assert outcome.method == "regex"
    assert outcome.transaction is not None
    assert outcome.transaction.amount == Decimal("36.05")
    assert outcome.transaction.description == "SUPER AKI TERMINAL G"
    assert outcome.transaction.transaction_date == date(2026, 12, 10)
    assert outcome.transaction.transaction_type == "expense"
    assert outcome.transaction.last4 == "188"
    assert outcome.transaction.is_card is True


def test_non_transactional_otp_email_is_ignored_without_llm():
    outcome = parse_email_transaction(
        subject="NOTIFICACION BANCO PICHINCHA",
        body="Tu código de seguridad OTP es 482910 para iniciar sesión.",
        fallback_date=date(2026, 12, 10),
        ai_provider=None,
    )
    assert outcome.status == "ignored"
    assert outcome.transaction is None


def test_sanitize_email_text_removes_pii():
    raw = (
        "Hola, JUAN PEREZ,\n"
        "Tu cédula termina en: ******* 3924\n"
        "Nombre: MARIA GOMEZ\n"
        "Contacto: test@correo.com 0991234567 1712345678\n"
        "Monto: 15.00"
    )
    sanitized = sanitize_email_text(raw)
    assert "JUAN PEREZ" not in sanitized
    assert "3924" not in sanitized
    assert "MARIA GOMEZ" not in sanitized
    assert "test@correo.com" not in sanitized
    assert "0991234567" not in sanitized
    assert "1712345678" not in sanitized
    assert "Monto: 15.00" in sanitized
