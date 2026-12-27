# ==============================================================================
# NeuroScan AI - Expo React Native Web Frontend Dockerfile
# Stage 1: Build static web assets
# Stage 2: Serve via Nginx Alpine
# ==============================================================================

FROM node:20-alpine AS builder

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .

# Build static SPA bundle for web
ARG EXPO_PUBLIC_API_URL=""
ENV EXPO_PUBLIC_API_URL=$EXPO_PUBLIC_API_URL
ENV NODE_ENV=production
RUN npm run build:css && npx expo export --platform web

# Stage 2: Production Unprivileged Nginx Server (non-root on port 8080)
FROM nginxinc/nginx-unprivileged:1.27-alpine

COPY --from=builder /app/dist /usr/share/nginx/html

# Default Nginx SPA configuration (non-root port 8080, server_tokens off)
RUN printf 'server {\n    listen 8080;\n    server_tokens off;\n    location / {\n        root /usr/share/nginx/html;\n        index index.html index.htm;\n        try_files $uri $uri/ /index.html;\n    }\n    error_page 500 502 503 504 /50x.html;\n    location = /50x.html {\n        root /usr/share/nginx/html;\n    }\n}\n' > /etc/nginx/conf.d/default.conf

EXPOSE 8080

CMD ["nginx", "-g", "daemon off;"]
