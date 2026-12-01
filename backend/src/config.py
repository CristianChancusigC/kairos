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