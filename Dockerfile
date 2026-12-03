FROM oven/bun:1

WORKDIR /app

COPY package.json bun.lock* ./
RUN bun install --frozen-lockfile

COPY . .
# A household's own house pack, never in git: local/overlay/ mirrors the repo's
# paths and is laid over them, then checked, before the client is built
# (docs/HOUSE-PACK.md). Without local/overlay/ the sample house is built.
RUN if [ -d local/overlay ]; then cp -R local/overlay/. ./ && bun tools/verify-custom.ts --no-tsc; fi \
 && rm -rf local
RUN bun run build && mkdir -p /app/var && chown -R bun:bun /app && chmod 0777 /app/var

ENV NODE_ENV=production
ENV BURROW_PORT=7780
ENV BURROW_HOST=0.0.0.0

EXPOSE 7780

VOLUME ["/app/var"]

USER bun

CMD ["sh", "-c", "mkdir -p /app/var && if [ ! -f /app/var/burrow.sqlite ]; then bun run seed; fi && exec bun start"]
