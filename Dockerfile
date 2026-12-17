# كلام — صورة إنتاج للاستضافة المجانية (Render/Northflank/أي Docker host)
FROM node:24-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:24-bookworm-slim AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN node scripts/fetch-assets.mjs && npm run build

FROM node:24-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
# PORT بتحدده الاستضافة (Render بيحقنه). DATABASE_PATH على قرص مؤقت في
# الخطة المجانية: البيانات بتتصفر مع إعادة التشغيل/النشر — للتجربة بس.
ENV DATABASE_PATH=/tmp/kalam.db AI_PROVIDER=mock TRUST_PROXY=1
COPY --from=builder /app/package.json /app/package-lock.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/.next ./.next
COPY --from=builder /app/public ./public
COPY --from=builder /app/content ./content
COPY --from=builder /app/next.config.mjs ./next.config.mjs
EXPOSE 3000
CMD ["sh", "-c", "npx next start -H 0.0.0.0 -p ${PORT:-3000}"]
