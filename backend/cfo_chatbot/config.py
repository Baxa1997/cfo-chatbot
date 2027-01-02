"""Settings from the environment, or from a .env file in the folder the server is started from."""

import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv


@dataclass(frozen=True)
class Settings:
    host: str
    port: int
    data_dir: Path
    public_url: str
    admin_password: str
    chat_model: str
    trust_proxy: bool
    seed_sample: bool
    search_by_meaning: bool
    cfo_apis: str
    cfo_knowledge_api: str
    telegram_api_url: str
    hf_endpoint: str


def load_settings() -> Settings:
    load_dotenv(Path.cwd() / ".env")

    def text(name: str, default: str = "") -> str:
        return os.environ.get(name) or default

    return Settings(
        host=text("HOST", "0.0.0.0"),
        port=int(text("PORT", "3000")),
        data_dir=Path(text("DATA_DIR", "./data")),
        public_url=text("PUBLIC_URL"),
        admin_password=text("ADMIN_PASSWORD"),
        chat_model=text("CHAT_MODEL", "claude-opus-5-6"),
        trust_proxy=text("TRUST_PROXY") == "1",
        seed_sample=text("SEED_SAMPLE") != "0",
        search_by_meaning=text("SEARCH_BY_MEANING") != "0",
        cfo_apis=text("CFO_APIS"),
        cfo_knowledge_api=text("CFO_KNOWLEDGE_API"),
        telegram_api_url=text("TELEGRAM_API_URL", "https://api.telegram.org"),
        hf_endpoint=text("HF_ENDPOINT", "https://huggingface.co"),
    )
