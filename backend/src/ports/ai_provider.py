from collections.abc import Callable
from datetime import date
from typing import Any, Protocol


class AIProviderPort(Protocol):
    def categorize_batch(
        self,
        transactions: list[dict[str, str]],
        categories: list[str],
    ) -> dict[str, str | None]:
        """Recibe [{id, description}] y nombres de categorías; devuelve {tx_id: category_name | None}."""
        ...

    def advise_purchase(self, simulation_context: dict[str, Any]) -> str:
        """Genera una recomendación breve en español a partir del cálculo determinístico de una compra."""
        ...

    def chat_with_tools(
        self,
        user_message: str,
        tools: list[dict[str, Any]],
        tool_executor: Callable[[str, dict[str, Any]], dict[str, Any]],
        history: list[dict[str, str]] | None = None,
        today: date | None = None,
    ) -> tuple[str, list[str]]:
        """Ejecuta el ciclo de chat con tool-calling y devuelve (respuesta_final, tools_usadas)."""
        ...

    def extract_email_transaction(
        self,
        subject: str,
        sanitized_body: str,
        fallback_date: str,
    ) -> dict[str, Any] | None:
        """Extrae en JSON estructurado un movimiento desde texto anonimizado de correo bancario."""
        ...

    def parse_statement_lines(
        self,
        file_name: str,
        sanitized_lines: list[str],
    ) -> dict[str, Any] | None:
        """Extrae movimientos estructurados desde líneas anonimizadas de un PDF no reconocido."""
        ...
