import base64
import html
import re
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from email.utils import parseaddr
from html.parser import HTMLParser
from typing import Any

import httpx

GMAIL_MESSAGES_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages"
ECUADOR_OFFSET = timedelta(hours=-5)


class GmailApiError(RuntimeError):
    """Error al consultar la Gmail API."""


@dataclass(frozen=True)
class GmailMessage:
    message_id: str
    sender_email: str
    subject: str
    received_date: date
    body_text: str


class _HtmlToTextParser(HTMLParser):
    """Convierte HTML bancario (incluidas tablas) en líneas limpias para regex."""

    _SKIP_TAGS = frozenset({"script", "style", "head", "title", "noscript"})
    _BLOCK_TAGS = frozenset(
        {"br", "p", "div", "tr", "li", "h1", "h2", "h3", "h4", "table", "section", "hr"}
    )
    _CELL_TAGS = frozenset({"td", "th"})

    def __init__(self) -> None:
        super().__init__()
        self._skip_depth = 0
        self._chunks: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        tag_l = tag.lower()
        if tag_l in self._SKIP_TAGS:
            self._skip_depth += 1
        elif self._skip_depth == 0:
            if tag_l in self._BLOCK_TAGS:
                self._chunks.append("\n")
            elif tag_l in self._CELL_TAGS:
                self._chunks.append("  ")

    def handle_endtag(self, tag: str) -> None:
        tag_l = tag.lower()
        if tag_l in self._SKIP_TAGS and self._skip_depth > 0:
            self._skip_depth -= 1
        elif self._skip_depth == 0 and tag_l in self._BLOCK_TAGS:
            self._chunks.append("\n")

    def handle_data(self, data: str) -> None:
        if self._skip_depth == 0:
            self._chunks.append(data)

    def get_text(self) -> str:
        raw = html.unescape("".join(self._chunks))
        lines = [re.sub(r"[ \t]+", " ", line).strip() for line in raw.splitlines()]
        return "\n".join(line for line in lines if line)


def html_to_clean_text(html_content: str) -> str:
    parser = _HtmlToTextParser()
    parser.feed(html_content)
    parser.close()
    return parser.get_text()


def _decode_base64url(data: str) -> str:
    padding = "=" * (-len(data) % 4)
    raw = base64.urlsafe_b64decode(data + padding)
    return raw.decode("utf-8", errors="replace")


def _extract_body_parts(payload: dict[str, Any]) -> tuple[list[str], list[str]]:
    plain_parts: list[str] = []
    html_parts: list[str] = []

    mime = str(payload.get("mimeType") or "").lower()
    body = payload.get("body") or {}
    data = body.get("data")

    if data:
        decoded = _decode_base64url(str(data))
        if mime == "text/plain":
            plain_parts.append(decoded)
        elif mime == "text/html":
            html_parts.append(decoded)

    for part in payload.get("parts") or []:
        if isinstance(part, dict):
            sub_plain, sub_html = _extract_body_parts(part)
            plain_parts.extend(sub_plain)
            html_parts.extend(sub_html)

    return plain_parts, html_parts


def _extract_clean_body(payload: dict[str, Any], snippet: str = "") -> str:
    plain_parts, html_parts = _extract_body_parts(payload)
    if html_parts:
        html_text = html_to_clean_text("\n".join(html_parts))
        if html_text.strip():
            return html_text
    if plain_parts:
        text = "\n".join(plain_parts)
        lines = [re.sub(r"[ \t]+", " ", line).strip() for line in text.splitlines()]
        cleaned = "\n".join(line for line in lines if line)
        if cleaned:
            return cleaned
    return html.unescape(snippet).strip()


def build_gmail_query(senders: list[str], after_dt: datetime) -> str:
    cleaned = [s.strip().lower() for s in senders if s and s.strip()]
    if not cleaned:
        raise ValueError("Se requiere al menos un remitente para consultar Gmail.")
    from_clause = " OR ".join(cleaned)
    epoch = int(after_dt.astimezone(UTC).timestamp())
    return f"from:({from_clause}) after:{epoch}"


def list_message_ids(
    access_token: str,
    senders: list[str],
    after_dt: datetime,
    max_results: int = 50,
) -> list[str]:
    query = build_gmail_query(senders, after_dt)
    clamped = max(1, min(max_results, 100))

    try:
        with httpx.Client(timeout=20.0) as client:
            resp = client.get(
                GMAIL_MESSAGES_URL,
                headers={"Authorization": f"Bearer {access_token}"},
                params={"q": query, "maxResults": clamped},
            )
            if resp.status_code != 200:
                raise GmailApiError(
                    f"Error al listar correos en Gmail (HTTP {resp.status_code})."
                )
            data = resp.json()
            messages = data.get("messages") or []
            return [str(m["id"]) for m in messages if isinstance(m, dict) and m.get("id")]
    except GmailApiError:
        raise
    except httpx.HTTPError as exc:
        raise GmailApiError("Error de red al listar mensajes en Gmail.") from exc


def fetch_message(access_token: str, message_id: str) -> GmailMessage:
    try:
        with httpx.Client(timeout=20.0) as client:
            resp = client.get(
                f"{GMAIL_MESSAGES_URL}/{message_id}",
                headers={"Authorization": f"Bearer {access_token}"},
                params={"format": "full"},
            )
            if resp.status_code != 200:
                raise GmailApiError(
                    f"Error al leer mensaje {message_id} en Gmail (HTTP {resp.status_code})."
                )
            data = resp.json()
    except GmailApiError:
        raise
    except httpx.HTTPError as exc:
        raise GmailApiError(f"Error de red al leer mensaje {message_id} en Gmail.") from exc

    payload = data.get("payload") or {}
    headers = {
        str(h.get("name") or "").lower(): str(h.get("value") or "")
        for h in (payload.get("headers") or [])
        if isinstance(h, dict)
    }

    _, sender_addr = parseaddr(headers.get("from", ""))
    subject = headers.get("subject", "").strip()

    internal_ms = data.get("internalDate")
    if internal_ms:
        dt_utc = datetime.fromtimestamp(int(internal_ms) / 1000, tz=UTC)
        received_date = (dt_utc + ECUADOR_OFFSET).date()
    else:
        received_date = (datetime.now(UTC) + ECUADOR_OFFSET).date()

    body_text = _extract_clean_body(payload, snippet=str(data.get("snippet") or ""))

    return GmailMessage(
        message_id=message_id,
        sender_email=sender_addr.strip().lower(),
        subject=subject,
        received_date=received_date,
        body_text=body_text,
    )
