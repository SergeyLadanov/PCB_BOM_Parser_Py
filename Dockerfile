FROM node:24-bookworm-slim AS frontend

WORKDIR /app/react
COPY react/package.json react/package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY react/ ./
COPY bom-cart-extension/stores.mjs /app/bom-cart-extension/stores.mjs
RUN npm run build

FROM python:3.12-slim-bookworm

WORKDIR /app
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY requirements.txt ./
RUN python -m pip install --no-cache-dir -r requirements.txt

COPY *.py ./
COPY Components/ ./Components/
COPY Manufacturers/ ./Manufacturers/
COPY Stores/ ./Stores/
COPY templates/ ./templates/
COPY --from=frontend /app/static/ ./static/

EXPOSE 5003
ENTRYPOINT ["python", "run_web_app.py"]
