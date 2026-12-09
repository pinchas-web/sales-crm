# ה-CRM בלאוויר: האתר (Vite) וה-API (במקום Vercel), בשרת Node אחד.
FROM node:22-alpine@sha256:4e5e4d771c83a7427bf92fa7706b43a3bb0e0374ff2583319a4af2e46e05e694 AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM deps AS build
COPY . .
RUN npx vite build && node laavir/server/build-api.mjs

# בדיקות אוטומטיות: רצות על כל שינוי לפני שהוא עולה לאוויר.
FROM build AS test
RUN npx vitest run --silent

FROM node:22-alpine@sha256:4e5e4d771c83a7427bf92fa7706b43a3bb0e0374ff2583319a4af2e46e05e694
RUN apk upgrade --no-cache && apk add --no-cache postgresql17-client
WORKDIR /app
COPY laavir/server/package.json server/package.json
RUN cd server && npm install --omit=dev --no-audit --no-fund && npm cache clean --force
COPY laavir/server/*.mjs server/
COPY supabase/migrations/2026-11-24_email_marketing.sql migrations/2026-11-24_email_marketing.sql
COPY supabase/migrations/2026-11-30_meetings.sql migrations/2026-11-30_meetings.sql
COPY --from=build /app/dist dist
COPY --from=build /app/dist-api dist-api
USER node
ENV NODE_ENV=production PORT=3000
CMD ["node", "server/server.mjs"]
