# ==============================================================================
# NeuroScan AI - FastAPI AI Inference Service
# Multimodal AI Consensus System (MAICS) Dockerfile
# Base: Python 3.12 Slim (aligned with pinned .venv runtime dependencies)
# ==============================================================================

FROM python:3.12-slim

WORKDIR /app

# Install essential system libraries for OpenCV and image processing
RUN apt-get update && apt-get install -y --no-install-recommends \
    libgl1 \
    libglib2.0-0 \
    curl \
    && rm -rf /var/lib/apt/lists/*

# Copy pinned dependency requirements and install reproducibly
COPY requirements.txt ./

RUN pip install --no-cache-dir --upgrade pip && \
    pip install --no-cache-dir -r requirements.txt

# Create non-root runtime user and persistent directories
RUN groupadd -r appuser && useradd -r -g appuser -m appuser && \
    mkdir -p /app/data /app/hard_examples /app/models/versions /app/models/checkpoints /app/uploads

# Copy application source code (secrets/datasets excluded via .dockerignore)
COPY --chown=appuser:appuser . .
RUN chown -R appuser:appuser /app/data /app/hard_examples /app/models /app/uploads

USER appuser

# Environment variables
ENV PYTHONUNBUFFERED=1
ENV DOCKER_CONTAINER=1
ENV AUDIT_DB_PATH=/app/data/audit_logs.db
ENV PORT=8000
ENV HOST=0.0.0.0

EXPOSE 8000

# Healthcheck against /health (not /docs)
HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
  CMD curl -f http://127.0.0.1:8000/health || exit 1

# Launch FastAPI application
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]
