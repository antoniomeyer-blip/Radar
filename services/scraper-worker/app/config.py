"""Configuração da instância isolada scraper-worker (somente variáveis OE_*)."""

from functools import lru_cache

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="OE_", env_file=".env", extra="ignore")

    instance_name: str = "scraper-worker"
    worker_id: str = "scraper-1"
    database_url: str = Field(..., description="Postgres (Neon) com o schema outbound_engine")
    app_url: str = "http://localhost:3000"  # BFF Next.js (callback de análise IA)
    internal_api_token: str = ""  # Bearer BFF <-> scraper
    credentials_key: str = ""  # mesma chave AES-256-GCM do app (checkNumberStatus pelo chip do workspace)

    google_maps_api_key: str = ""  # Places API (New) Text Search
    # Nota de interesse em cursos (opcionais: sem elas a rede entra como "não lida")
    instagram_token: str = ""  # Meta: Business Discovery, token de longa duração
    instagram_user_id: str = ""  # id da conta comercial do Instagram dona do token
    brave_api_key: str = ""  # Brave Search: resumo público do perfil do LinkedIn
    brasilapi_url: str = "https://brasilapi.com.br/api/cnpj/v1"

    concurrency: int = 2  # jobs simultâneos nesta instância
    max_browser_contexts: int = 2
    chromium_path: str = ""  # vazio = Chromium da imagem do Playwright
    poll_interval_s: float = 3.0
    http_timeout_s: float = 10.0
    smtp_timeout_s: float = 8.0
    smtp_helo_domain: str = "localhost"
    smtp_probe_from: str = "probe@localhost"
    anti_contador_max_cnpjs: int = 3
    user_agent: str = (
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 "
        "(KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"
    )


@lru_cache
def settings() -> Settings:
    return Settings()  # type: ignore[call-arg]
