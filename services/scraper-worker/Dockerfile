# Instância isolada: scraper-worker (FastAPI + Playwright + HTTPX + dnspython)
# A imagem base já traz o Chromium na mesma versão do pacote playwright.
FROM mcr.microsoft.com/playwright/python:v1.66.0-noble
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
COPY pyproject.toml ./
COPY app ./app
RUN pip install --no-cache-dir . && useradd -m oe && chown -R oe /app
USER oe
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD python -c "import urllib.request;urllib.request.urlopen('http://127.0.0.1:8080/healthz')"
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8080", "--workers", "1"]
