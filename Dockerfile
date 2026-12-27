# Container for Railway: the UI and API on $PORT, PlantUML through Java, runs in PostgreSQL ($DATABASE_URL).
FROM node:24-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends openjdk-17-jre-headless graphviz fonts-dejavu-core curl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

RUN mkdir -p tools && curl -fsSL -o tools/plantuml.jar \
  https://repo1.maven.org/maven2/net/sourceforge/plantuml/plantuml/1.2026.10/plantuml-1.2026.10.jar

COPY . .
RUN pnpm exec vite build web
# Cases added in the UI are written under cases/. On Railway a volume is mounted there; the example
# cases of the repo are copied into it at start, never over a case that is already there.
RUN cp -r cases /app/cases-seed

ENV HOST=0.0.0.0 NODE_ENV=production
CMD ["sh", "-c", "mkdir -p cases && cp -rn /app/cases-seed/. cases/; exec node --import tsx src/server/main.ts"]
