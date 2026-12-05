from typing import Protocol


class AIProviderPort(Protocol):
    def categorize_batch(
        self,
        transactions: list[dict[str, str]],
        categories: list[str],
    ) -> dict[str, str | None]:
        """Recibe [{id, description}] y nombres de categorías; devuelve {tx_id: category_name | None}."""
        ...