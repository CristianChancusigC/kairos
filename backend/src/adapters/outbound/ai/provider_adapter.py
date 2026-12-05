import json
from typing import ClassVar

from openai import AzureOpenAI, OpenAI

from src.config import settings
from src.ports.ai_provider import AIProviderPort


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