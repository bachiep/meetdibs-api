# Building happens on the machine's own platform. The final stage only copies files, so an ARM64
# image can be made on any machine without emulation.
FROM --platform=$BUILDPLATFORM node:24.24.0-trixie-slim AS source
WORKDIR /app
COPY package.json package-lock.json .npmrc ./

FROM source AS build
RUN npm ci --no-audit --no-fund
COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src src
RUN npm run build

FROM source AS dependencies
RUN npm ci --no-audit --no-fund --omit=dev

FROM node:24.24.0-trixie-slim
WORKDIR /app
COPY --from=dependencies /app/node_modules node_modules
COPY package.json ./
COPY migrations migrations
COPY --from=build /app/dist dist
USER node
CMD ["node", "dist/main.js"]
