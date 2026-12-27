# ==============================================================================
# NeuroScan AI - Core Backend Dockerfile (Node.js 20 Alpine)
# ==============================================================================

FROM node:20-alpine AS builder

WORKDIR /app

# Install build tools if needed
RUN apk add --no-cache python3 make g++

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

# Production Runner Stage
FROM node:20-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=5000

# Create dedicated directories with non-root permissions (bao gồm /app/neuroscan_storage & /app/secure_backups)
RUN mkdir -p uploads/imaging-results uploads/dicom-archives neuroscan_storage secure_backups scratch && chown -R node:node /app

COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/src ./src
COPY --from=builder --chown=node:node /app/scripts ./scripts
COPY --from=builder --chown=node:node /app/package.json ./package.json

USER node

EXPOSE 5000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:5000/ping || exit 1

CMD ["node", "src/index.js"]
