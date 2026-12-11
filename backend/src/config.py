from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

ROOT_ENV = Path(__file__).resolve().parents[2] / ".env"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=ROOT_ENV,
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_name: str = "Kairos API"
    api_v1_prefix: str = "/api/v1"

    database_url: str
    entra_tenant_subdomain: str
    entra_tenant_id: str
    entra_api_client_id: str
    entra_web_client_id: str

    # AI Provider: "foundry" | "ollama" | "mock"
    ai_provider: str = "mock"
    azure_foundry_endpoint: str = ""
    azure_foundry_api_key: str = ""
    azure_foundry_deployment: str = "gpt-4.1-mini"
    azure_foundry_api_version: str = "2024-10-21"
    ollama_base_url: str = "http://localhost:11434/v1"
    ollama_model: str = "qwen2.5-coder"

    # AI rate limiting settings
    ai_daily_limit: int = 5
    ai_chat_max_chars: int = 500
    ai_max_output_tokens: int = 500

    # Database cold-start & retry settings (e.g. Neon auto-suspend)
    db_connect_timeout: int = 15
    db_wakeup_timeout_seconds: float = 20.0
    db_retry_interval_seconds: float = 1.5

    # Google Gmail API (read-only email sync) & scheduled cron
    google_client_id: str = ""
    google_client_secret: str = ""
    email_token_encryption_key: str = ""
    cron_secret: str = ""

    @property
    def entra_jwks_url(self) -> str:
        return (
            f"https://{self.entra_tenant_subdomain}.ciamlogin.com/"
            f"{self.entra_tenant_id}/discovery/v2.0/keys"
        )

    @property
    def entra_issuer(self) -> str:
        return f"https://{self.entra_tenant_id}.ciamlogin.com/{self.entra_tenant_id}/v2.0"

    @property
    def entra_audiences(self) -> list[str]:
        return [
            self.entra_api_client_id,
            f"api://{self.entra_api_client_id}",
        ]


settings = Settings()