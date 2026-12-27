# syntax=docker/dockerfile:1
FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS build
WORKDIR /app
COPY package.json package-lock.json ./
# Optional build secret `extra_ca` for builds behind a TLS-intercepting proxy; not baked into the image.
RUN --mount=type=secret,id=extra_ca,required=false \
    if [ -f /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; npm ci --ignore-scripts
COPY tsconfig.json ./
COPY src ./src
COPY public ./public
COPY tools/minify.mjs ./tools/
# onnxruntime-web ships browser builds too; the server needs two files and their WebAssembly.
RUN npm run build && npm prune --omit=dev --ignore-scripts && \
    find node_modules/onnxruntime-web/dist -type f ! -name 'ort.node.min.mjs' ! -name 'ort-wasm-simd-threaded.mjs' ! -name 'ort-wasm-simd-threaded.wasm' -delete

FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400
LABEL net.isec.camera=control
RUN --mount=type=secret,id=extra_ca,required=false \
    set -e; CA=/etc/ssl/certs/ca-certificates.crt; cp $CA /tmp/ca.orig; \
    if [ -f /run/secrets/extra_ca ]; then cat /run/secrets/extra_ca >> $CA; fi; \
    apk add --no-cache tini; cp /tmp/ca.orig $CA; rm -f /tmp/ca.orig; rm -rf /var/cache/apk/*
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build --chown=root:root /app/node_modules ./node_modules
COPY --from=build --chown=root:root /app/dist ./dist
COPY --chown=root:root package.json ./
COPY --chown=root:root public ./public
COPY --chown=root:root models ./models
COPY --chown=root:root networks/networks.bin.gz ./networks/
RUN chmod -R a+rX public models networks && chmod a+r package.json && mkdir -p /data /turn && chown node:node /data /turn && chmod 700 /data /turn
USER node
EXPOSE 3000
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "--disable-warning=ExperimentalWarning", "dist/server.js"]
