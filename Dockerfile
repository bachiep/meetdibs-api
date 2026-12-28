# Building happens on the machine's own platform. The final stages only copy files, so an ARM64
# image can be made on any machine without emulation.
FROM --platform=$BUILDPLATFORM node:24.24.0-trixie-slim AS source
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/

FROM source AS build
RUN npm ci --no-audit --no-fund
COPY tsconfig.base.json ./
COPY apps apps
RUN npm run build

FROM source AS api-dependencies
RUN npm ci --no-audit --no-fund --omit=dev --workspace @meetdibs/api

FROM node:24.24.0-trixie-slim AS api
WORKDIR /app/apps/api
COPY --from=api-dependencies /app/node_modules /app/node_modules
COPY apps/api/package.json ./
COPY apps/api/migrations migrations
COPY --from=build /app/apps/api/dist dist
USER node
CMD ["node", "dist/main.js"]

FROM nginxinc/nginx-unprivileged:1.30.6-alpine AS web
COPY docker/nginx/default.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
