import logging
import time
from collections.abc import Generator
from typing import Any

from sqlalchemy import create_engine, text
from sqlalchemy.exc import InterfaceError, OperationalError
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from src.config import settings

logger = logging.getLogger(__name__)

_engine_kwargs: dict[str, Any] = {
    "pool_pre_ping": True,
    "pool_recycle": 240,
}
if settings.database_url.startswith("postgresql"):
    _engine_kwargs["connect_args"] = {"connect_timeout": settings.db_connect_timeout}

engine = create_engine(settings.database_url, **_engine_kwargs)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)


class Base(DeclarativeBase):
    pass


def _open_session_with_retry() -> Session:
    """Abre una sesión verificando conexión; reintenta brevemente si la BD está despertando."""
    deadline = time.monotonic() + max(settings.db_wakeup_timeout_seconds, 0.0)
    attempt = 0

    while True:
        attempt += 1
        db = SessionLocal()
        try:
            db.connection()
            return db
        except (OperationalError, InterfaceError) as exc:
            db.close()
            engine.dispose()
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                logger.error(
                    "Database unavailable after %d attempts: %s", attempt, exc
                )
                raise
            sleep_for = min(settings.db_retry_interval_seconds, remaining)
            logger.warning(
                "Database connection attempt %d failed (%s); retrying in %.1fs",
                attempt,
                type(exc).__name__,
                sleep_for,
            )
            time.sleep(sleep_for)


def get_db() -> Generator[Session, None, None]:
    db = _open_session_with_retry()
    try:
        yield db
    finally:
        db.close()


def check_database_connection() -> bool:
    try:
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
        return True
    except (OperationalError, InterfaceError):
        engine.dispose()
        raise