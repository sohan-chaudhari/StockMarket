FROM node:20-alpine AS builder

WORKDIR /app
COPY package*.json ./
RUN npm ci

COPY . .
RUN npm run build

# ── Non-root runtime (R-19) ────────────────────────────────────────────────────
# `nginx:alpine` starts its master process as root in order to bind port 80 and write its pid file.
# `nginx-unprivileged` is the same nginx, configured to run entirely as an unprivileged user
# (UID 101) on port **8080**. That is why the listen port changed: an unprivileged process cannot
# bind a privileged port.
FROM nginxinc/nginx-unprivileged:alpine

COPY --from=builder /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf

# 8080, not 80 — see above. The compose port mapping was updated to match.
EXPOSE 8080
