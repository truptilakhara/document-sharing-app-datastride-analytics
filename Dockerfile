# Build stage: has dev dependencies; also used to run the tests.
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run typecheck && npm run build

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY src/server src/server
COPY src/shared src/shared
COPY --from=build /app/dist dist
RUN mkdir -p /data/storage && chown node:node /data/storage
USER node
EXPOSE 4000
CMD ["sh", "-c", "node --import tsx src/server/seed.ts && exec node --import tsx src/server/main.ts"]
