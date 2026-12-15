# syntax=docker/dockerfile:1

# Dependencies (including dev dependencies needed to compile and test).
FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# Compile TypeScript.
FROM deps AS build
COPY tsconfig.json vitest.config.ts ./
COPY scripts ./scripts
COPY src ./src
RUN npm run build

# Toolbox image: compiled app + dev dependencies + tests + sample forms.
# Used for the seed, the 200k load and the test suite.
FROM build AS tools
COPY test ./test
COPY samples ./samples
CMD ["sh"]

# Production image for the API, worker and migrator.
FROM node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY samples ./samples
USER node
EXPOSE 3000
CMD ["node", "dist/server.js"]
