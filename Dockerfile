FROM node:22-alpine AS web-builder

WORKDIR /build/app

COPY app/package.json app/package-lock.json ./
RUN npm ci

COPY app/ ./

ENV EXPO_PUBLIC_API_URL=/api

RUN npx expo export \
  --platform web \
  --output-dir dist


FROM node:22-alpine AS server-builder

WORKDIR /build/server

COPY server/package.json server/package-lock.json ./
RUN npm ci

COPY server/tsconfig.json ./
COPY server/src ./src

RUN npm run build
RUN npm prune --omit=dev


FROM node:22-alpine AS runtime

WORKDIR /app

ENV NODE_ENV=production

COPY --from=server-builder /build/server/package.json ./
COPY --from=server-builder /build/server/package-lock.json ./
COPY --from=server-builder /build/server/node_modules ./node_modules
COPY --from=server-builder /build/server/dist ./dist

COPY --from=web-builder /build/app/dist ./public

COPY docker-entrypoint.sh ./docker-entrypoint.sh
RUN chmod +x ./docker-entrypoint.sh

EXPOSE 3000

ENTRYPOINT ["./docker-entrypoint.sh"]
