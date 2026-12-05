import json
from typing import ClassVar, Any

from openai import AzureOpenAI, OpenAI

from src.config import settings
from src.ports.ai_provider import AIProviderPort

from collections.abc import Callable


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

        system_prompt = (
            "Eres un clasificador financiero estricto. "
            "Asigna cada transacción a UNA de las categorías permitidas o null si ninguna aplica. "
            "Responde ÚNICAMENTE un objeto JSON válido con la estructura: "
            '{"assignments": {"<tx_id>": "<nombre_exacto_categoria_o_null>"}}.'
        )
        user_payload = {
            "allowed_categories": categories,
            "transactions": transactions,
        }

        response = self._client.chat.completions.create(
            model=self._model,
            temperature=0,
            response_format={"type": "json_object"},
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": json.dumps(user_payload, ensure_ascii=False)},
            ],
        )

        raw = response.choices[0].message.content or "{}"
        parsed = json.loads(raw)
        assignments = parsed.get("assignments", {})
        allowed_set = set(categories)
        return {
            tx_id: (cat if cat in allowed_set else None)
            for tx_id, cat in assignments.items()
        }

    def advise_purchase(self, simulation_context: dict[str, Any]) -> str:
        system_prompt = (
            "Eres un asesor financiero personal conciso y objetivo. "
            "Analiza los datos numéricos de la simulación de compra y responde en español "
            "(máximo 3 frases) indicando si es recomendable hacerla ahora, diferirla o evitarla."
        )
        response = self._client.chat.completions.create(
            model=self._model,
            temperature=0.2,
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": json.dumps(simulation_context, ensure_ascii=False)},
            ],
        )
        return (response.choices[0].message.content or "").strip()

    def chat_with_tools(
        self,
        user_message: str,
        tools: list[dict[str, Any]],
        tool_executor: Callable[[str, dict[str, Any]], dict[str, Any]],
    ) -> tuple[str, list[str]]:
        messages: list[dict[str, Any]] = [
            {
                "role": "system",
                "content": (
                    "Eres Kairos, un asistente de finanzas personales. "
                    "Usa las herramientas disponibles para consultar datos reales del usuario antes de responder. "
                    "Nunca inventes montos ni saldos. Responde en español de forma clara y directa."
                ),
            },
            {"role": "user", "content": user_message},
        ]
        used_tools: list[str] = []

        for _ in range(3):
            response = self._client.chat.completions.create(
                model=self._model,
                temperature=0.2,
                messages=messages,
                tools=tools,
                tool_choice="auto",
            )
            msg = response.choices[0].message
            if not msg.tool_calls:
                return (msg.content or "").strip(), used_tools

            messages.append(msg.model_dump(exclude_none=True))
            for tc in msg.tool_calls:
                fn_name = tc.function.name
                fn_args = json.loads(tc.function.arguments or "{}")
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
        )
        return (final_resp.choices[0].message.content or "").strip(), used_tools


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

        if risk == "high":
            return (
                f"Riesgo alto para '{item}': el impacto mensual de ${monthly_impact} "
                "compromete tu flujo de caja o supera tu saldo disponible. Conviene postergar la compra."
            )
        if risk == "medium":
            return (
                f"Riesgo moderado para '{item}': puedes cubrir ${monthly_impact}/mes, "
                "pero reducirá tu margen de ahorro mensual. Evalúa diferirlo o ajustar otros gastos."
            )
        return (
            f"Compra viable para '{item}': el impacto de ${monthly_impact}/mes "
            "se mantiene dentro de tu liquidez y flujo mensual actual."
        )

    def chat_with_tools(
        self,
        user_message: str,
        tools: list[dict[str, Any]],
        tool_executor: Callable[[str, dict[str, Any]], dict[str, Any]],
    ) -> tuple[str, list[str]]:
        summary = tool_executor("get_monthly_summary", {})
        reply = (
            f"[Modo Mock] Recibí tu consulta: '{user_message}'. "
            f"Tu saldo total actual es ${summary['total_accounts_balance']}, "
            f"con ingresos de ${summary['monthly_income']} y gastos de ${summary['monthly_expenses']} "
            f"en {summary['month_year']} (flujo neto: ${summary['net_cash_flow']})."
        )
        return reply, ["get_monthly_summary"]


def get_ai_provider() -> AIProviderPort:
    provider = settings.ai_provider.lower()
    if provider == "foundry" and settings.azure_foundry_endpoint and settings.azure_foundry_api_key:
        client = AzureOpenAI(
            azure_endpoint=settings.azure_foundry_endpoint,
            api_key=settings.azure_foundry_api_key,
            api_version=settings.azure_foundry_api_version,
        )
        return OpenAICompatibleAIAdapter(client=client, model=settings.azure_foundry_deployment)

    if provider == "ollama":
        client = OpenAI(base_url=settings.ollama_base_url, api_key="ollama")
        return OpenAICompatibleAIAdapter(client=client, model=settings.ollama_model)

    return MockAIAdapter()