# Optional extra CA certs (corporate TLS inspection). Empty unless the build is given
# a "certs" context — docker compose passes ./certs; see certs/README.md.
FROM scratch AS certs

# The npm packages the pages load. Nothing is bundled: browsers load the source files as they are.
FROM node:24-alpine AS packages

# Alpine ships the CA bundle without update-ca-certificates, so append directly.
COPY --from=certs . /usr/local/share/ca-certificates/extra/
RUN if ls /usr/local/share/ca-certificates/extra/*.crt >/dev/null 2>&1; then \
      cat /usr/local/share/ca-certificates/extra/*.crt >> /etc/ssl/certs/ca-certificates.crt; fi
ENV NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Keep the version in step with the main nginx in docker-compose.yml.
FROM nginx:1.30.9-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=packages /app/node_modules /usr/share/frontend-packages/node_modules
COPY . /usr/share/nginx/html

EXPOSE 8000
