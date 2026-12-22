import json
import logging
from collections.abc import Callable
from datetime import date
from typing import Any, ClassVar

from openai import AzureOpenAI, OpenAI

from src.adapters.outbound.ai.prompts import (
    ADVISE_PURCHASE_SYSTEM_PROMPT,
    CATEGORIZE_SYSTEM_PROMPT,
    EMAIL_EXTRACT_SYSTEM_PROMPT,
    STATEMENT_PARSE_SYSTEM_PROMPT,
    build_chat_system_prompt,
)
from src.config import settings
from src.ports.ai_provider import AIProviderPort

logger = logging.getLogger(__name__)

MAX_HISTORY_MESSAGES = 6
MAX_HISTORY_CHARS = 400
CATEGORIZE_CHUNK_SIZE = 25


class OpenAICompatibleAIAdapter:
    def __init__(self, client: OpenAI | AzureOpenAI, model: str) -> None:
        self._client = client
        self._model = model

    def categorize_batch(
        self,
        transactions: list[dict[str, str]],
        categories: list[str],
    ) -> dict[str, str | None]:
        if not transactions or not categories:
            return {}

        allowed_by_lower = {c.strip().lower(): c for c in categories}
        results: dict[str, str | None] = {}

        # Dividir en sub-lotes pequeños con índices cortos ("0", "1", ...)
        # para ahorrar tokens y evitar que el JSON se trunque por max_tokens.
        for start in range(0, len(transactions), CATEGORIZE_CHUNK_SIZE):
            chunk = transactions[start : start + CATEGORIZE_CHUNK_SIZE]
            index_to_id = {str(idx): tx["id"] for idx, tx in enumerate(chunk)}
            compact_txs = [
                {
                    "id": str(idx),
                    "description": str(tx.get("description", ""))[:120],
                }
                for idx, tx in enumerate(chunk)
            ]
            user_payload = {
                "allowed_categories": categories,
                "transactions": compact_txs,
            }

            response = self._client.chat.completions.create(
                model=self._model,
                temperature=0,
                response_format={"type": "json_object"},
                messages=[
                    {"role": "system", "content": CATEGORIZE_SYSTEM_PROMPT},
                    {"role": "user", "content": json.dumps(user_payload, ensure_ascii=False)},
                ],
                max_tokens=1500,
            )

            raw = response.choices[0].message.content or "{}"
            try:
                parsed = json.loads(raw)
            except json.JSONDecodeError:
                logger.warning("Respuesta JSON truncada o inválida en categorize_batch.")
                continue

            assignments = parsed.get("assignments") if isinstance(parsed, dict) else None
            if not isinstance(assignments, dict):
                continue

            for short_key, cat in assignments.items():
                real_id = index_to_id.get(str(short_key))
                if not real_id:
                    continue
                if isinstance(cat, str):
                    results[real_id] = allowed_by_lower.get(cat.strip().lower())
                else:
                    results[real_id] = None

        return results

    def advise_purchase(self, simulation_context: dict[str, Any]) -> str:
        system_prompt = ADVISE_PURCHASE_SYSTEM_PROMPT
        response = self._client.chat.completions.create(
            model=self._model,
            temperature=0.2,
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": json.dumps(simulation_context, ensure_ascii=False)},
            ],
            max_tokens=settings.ai_max_output_tokens,
        )
        return (response.choices[0].message.content or "").strip()

    def chat_with_tools(
        self,
        user_message: str,
        tools: list[dict[str, Any]],
        tool_executor: Callable[[str, dict[str, Any]], dict[str, Any]],
        history: list[dict[str, str]] | None = None,
        today: date | None = None,
    ) -> tuple[str, list[str]]:
        messages: list[dict[str, Any]] = [
            {"role": "system", "content": build_chat_system_prompt(today)},
        ]

        if history:
            for entry in history[-MAX_HISTORY_MESSAGES:]:
                role = entry.get("role")
                content = str(entry.get("content", "")).strip()
                if role in {"user", "assistant"} and content:
                    messages.append({"role": role, "content": content[:MAX_HISTORY_CHARS]})

        messages.append({"role": "user", "content": user_message})
        used_tools: list[str] = []

        for _ in range(3):
            response = self._client.chat.completions.create(
                model=self._model,
                temperature=0.2,
                messages=messages,
                tools=tools,
                tool_choice="auto",
                max_tokens=settings.ai_max_output_tokens,
            )
            msg = response.choices[0].message
            if not msg.tool_calls:
                return (msg.content or "").strip(), used_tools

            messages.append(msg.model_dump(exclude_none=True))
            for tc in msg.tool_calls:
                fn_name = tc.function.name
                try:
                    fn_args = json.loads(tc.function.arguments or "{}")
                    if not isinstance(fn_args, dict):
                        fn_args = {}
                except json.JSONDecodeError:
                    fn_args = {}
                tool_result = tool_executor(fn_name, fn_args)
                used_tools.append(fn_name)
                messages.append(
                    {
                        "role": "tool",
                        "tool_call_id": tc.id,
                        "content": json.dumps(tool_result, ensure_ascii=False),
                    }
                )

        final_resp = self._client.chat.completions.create(
            model=self._model,
            temperature=0.2,
            messages=messages,
            max_tokens=settings.ai_max_output_tokens,
        )
        return (final_resp.choices[0].message.content or "").strip(), used_tools

    def extract_email_transaction(
        self,
        subject: str,
        sanitized_body: str,
        fallback_date: str,
    ) -> dict[str, Any] | None:
        user_payload = {
            "subject": subject[:160],
            "fallback_date": fallback_date,
            "body": sanitized_body[:1500],
        }
        response = self._client.chat.completions.create(
            model=self._model,
            temperature=0,
            response_format={"type": "json_object"},
            messages=[
                {"role": "system", "content": EMAIL_EXTRACT_SYSTEM_PROMPT},
                {"role": "user", "content": json.dumps(user_payload, ensure_ascii=False)},
            ],
            max_tokens=220,
        )
        raw = response.choices[0].message.content or "{}"
        try:
            parsed = json.loads(raw)
        except json.JSONDecodeError:
            return None
        return parsed if isinstance(parsed, dict) else None

    def parse_statement_lines(
        self,
        file_name: str,
        sanitized_lines: list[str],
    ) -> dict[str, Any] | None:
        # Limitar entrada para cuidar tokens y evitar truncado de contexto
        trimmed_lines: list[str] = []
        total_chars = 0
        for line in sanitized_lines[:300]:
            cleaned = line.strip()[:220]
            if not cleaned:
                continue
            if total_chars + len(cleaned) > 14000:
                break
            trimmed_lines.append(cleaned)
            total_chars += len(cleaned) + 1

        if not trimmed_lines:
            return None

        user_payload = {
            "file_name": file_name[:120],
            "lines": trimmed_lines,
        }
        response = self._client.chat.completions.create(
            model=self._model,
            temperature=0,
            response_format={"type": "json_object"},
            messages=[
                {"role": "system", "content": STATEMENT_PARSE_SYSTEM_PROMPT},
                {"role": "user", "content": json.dumps(user_payload, ensure_ascii=False)},
            ],
            max_tokens=4000,
        )
        raw = response.choices[0].message.content or "{}"
        try:
            parsed = json.loads(raw)
        except json.JSONDecodeError:
            return None
        return parsed if isinstance(parsed, dict) else None


class MockAIAdapter:
    """Fallback local basado en palabras clave para pruebas sin consumir tokens."""

    KEYWORDS: ClassVar[dict[str, tuple[str, ...]]] = {
        "restaurante": ("restaurante", "cafe", "coffee", "pizza", "burger", "kfc", "sushi", "comida"),
        "entretenimiento": ("cine", "netflix", "spotify", "playstation", "nintendo", "ticket"),
        "servicios": ("telefonica", "internet", "luz", "agua", "claro", "movistar", "cnt"),
        "salud": ("farmacia", "salud", "medicina", "clinica", "hospital"),
        "transporte": ("uber", "metro", "gasolina", "peaje", "parking", "mtrq"),
    }

    def categorize_batch(
        self,
        transactions: list[dict[str, str]],
        categories: list[str],
    ) -> dict[str, str | None]:
        cat_lookup = {c.lower(): c for c in categories}
        result: dict[str, str | None] = {}

        for tx in transactions:
            desc = tx["description"].lower()
            matched: str | None = None
            for hint, words in self.KEYWORDS.items():
                if any(w in desc for w in words):
                    for cat_lower, cat_orig in cat_lookup.items():
                        if hint in cat_lower:
                            matched = cat_orig
                            break
                if matched:
                    break
            result[tx["id"]] = matched
        return result

    def advise_purchase(self, simulation_context: dict[str, Any]) -> str:
        item = simulation_context["item_name"]
        monthly_impact = simulation_context["monthly_impact"]
        risk = simulation_context["risk_level"]
        basis = simulation_context.get("reference_basis", "tu historial")

        if risk == "high":
            return (
                f"Riesgo alto para '{item}': el impacto mensual de ${monthly_impact} "
                f"compromete tu liquidez o supera tu capacidad según {basis}. Conviene postergar la compra."
            )
        if risk == "medium":
            return (
                f"Riesgo moderado para '{item}': puedes cubrir ${monthly_impact}/mes con tu saldo, "
                f"pero reduce tu margen mensual ({basis}). Evalúa diferirlo o ajustar otros gastos."
            )
        return (
            f"Compra viable para '{item}': el impacto de ${monthly_impact}/mes "
            f"se mantiene dentro de tu saldo disponible y capacidad mensual ({basis})."
        )

    def chat_with_tools(
        self,
        user_message: str,
        tools: list[dict[str, Any]],
        tool_executor: Callable[[str, dict[str, Any]], dict[str, Any]],
        history: list[dict[str, str]] | None = None,
        today: date | None = None,
    ) -> tuple[str, list[str]]:
        summary = tool_executor("get_financial_summary", {})
        reply = (
            f"[Modo Mock] Recibí tu consulta: '{user_message}'. "
            f"Tu saldo total actual es ${summary['total_accounts_balance']}, "
            f"con ingresos de ${summary['period_income']} y gastos de ${summary['period_expenses']} "
            f"en {summary['period']} (flujo neto: ${summary['period_net_flow']})."
        )
        return reply, ["get_financial_summary"]

    def extract_email_transaction(
        self,
        subject: str,
        sanitized_body: str,
        fallback_date: str,
    ) -> dict[str, Any] | None:
        return None

    def parse_statement_lines(
        self,
        file_name: str,
        sanitized_lines: list[str],
    ) -> dict[str, Any] | None:
        return None


def get_ai_provider() -> AIProviderPort:
    provider = settings.ai_provider.lower()
    if provider == "foundry" and settings.azure_foundry_endpoint and settings.azure_foundry_api_key:
        endpoint = settings.azure_foundry_endpoint.rstrip("/")
        if endpoint.endswith("/openai/v1"):
            client = OpenAI(
                base_url=endpoint,
                api_key=settings.azure_foundry_api_key,
            )
        else:
            client = AzureOpenAI(
                azure_endpoint=endpoint,
                api_key=settings.azure_foundry_api_key,
                api_version=settings.azure_foundry_api_version,
            )
        return OpenAICompatibleAIAdapter(client=client, model=settings.azure_foundry_deployment)

    if provider == "ollama":
        client = OpenAI(base_url=settings.ollama_base_url, api_key="ollama")
        return OpenAICompatibleAIAdapter(client=client, model=settings.ollama_model)

    return MockAIAdapter()
