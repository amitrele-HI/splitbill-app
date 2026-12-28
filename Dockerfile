# One image for the beta: builds the web app, then runs the API server, which also serves it.
# Data (the SQLite database and receipt photos) lives on a volume mounted at /data.

# ---- web app
FROM node:22-slim AS web
WORKDIR /build/app
COPY app/package.json app/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY app/ ./
# EXPO_PUBLIC_API_URL stays unset: the web app calls the server it was loaded from.
RUN EXPO_OFFLINE=1 npx expo export --platform web --output-dir /build/web

# ---- server
FROM node:22-slim
WORKDIR /srv
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY server/src ./src
# The pay page reuses the app's pay-link and Quick pay rules (plain TypeScript, no React Native).
COPY app/src/payLinks.ts app/src/quickPay.ts /app/src/
COPY --from=web /build/web ./web

ENV NODE_ENV=production \
    PORT=8080 \
    WEB_DIR=/srv/web \
    DB_PATH=/data/splitbill.db \
    UPLOAD_DIR=/data/uploads
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:8080/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node_modules/.bin/tsx", "src/index.ts"]
