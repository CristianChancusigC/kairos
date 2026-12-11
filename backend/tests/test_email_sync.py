import uuid

import pytest
from cryptography.fernet import Fernet
from pydantic import ValidationError

from src.adapters.inbound.http.schemas.email_sync import SenderRule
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
