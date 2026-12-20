# syntax=docker/dockerfile:1
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
# Optional build secret `extra_ca` for builds behind a TLS-intercepting proxy; not baked into the image.
RUN --mount=type=secret,id=extra_ca,required=false \
    if [ -f /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; npm ci --ignore-scripts
COPY tsconfig.json ./
COPY src ./src
RUN npx tsc -p tsconfig.json && npm prune --omit=dev --ignore-scripts

FROM node:22-alpine
RUN --mount=type=secret,id=extra_ca,required=false \
    set -e; CA=/etc/ssl/certs/ca-certificates.crt; cp $CA /tmp/ca.orig; \
    if [ -f /run/secrets/extra_ca ]; then cat /run/secrets/extra_ca >> $CA; fi; \
    apk add --no-cache ffmpeg tini; cp /tmp/ca.orig $CA; rm -f /tmp/ca.orig; rm -rf /var/cache/apk/*
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build --chown=root:root /app/node_modules ./node_modules
COPY --from=build --chown=root:root /app/dist ./dist
COPY --chown=root:root package.json ./
COPY --chown=root:root public ./public
RUN chmod -R a+rX public && chmod a+r package.json && mkdir -p /data /hls && chown node:node /data /hls && chmod 700 /data
USER node
EXPOSE 3000 3001
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "--disable-warning=ExperimentalWarning", "dist/server.js"]
