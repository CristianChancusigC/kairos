FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

# Dependencias del sistema mínimas para psycopg / compilación si hiciera falta
RUN apt-get update && apt-get install -y --no-install-recommends \
    libpq5 \
    && rm -rf /var/lib/apt/lists/*

# Instala dependencias de Python (ajusta si usas pyproject.toml en lugar de requirements.txt)
COPY requirements.txt .
RUN pip install --no-cache-dir --upgrade pip \
    && pip install --no-cache-dir -r requirements.txt

# Copia el código fuente y migraciones
COPY alembic.ini .
COPY alembic/ ./alembic/
COPY src/ ./src/

# Usuario no-root por seguridad
RUN adduser --disabled-password --gecos "" appuser \
    && chown -R appuser:appuser /app
USER appuser

EXPOSE 8000

# Ajusta "src.main:app" si tu instancia de FastAPI está en otro módulo
CMD ["uvicorn", "src.main:app", "--host", "0.0.0.0", "--port", "8000"]