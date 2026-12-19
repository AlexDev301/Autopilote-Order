# Панель управления: сборка Vite и раздача через nginx. Запросы /api/ nginx передаёт бэкенду (сервис backend:3000),
# поэтому панель и API работают на одном домене (cookie входа без CORS).
# Сборка: docker build -t auto-order-panel ./frontend

# ---------- Сборка ----------
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# ---------- Раздача ----------
FROM nginx:1.27-alpine
# Шаблон: nginx подставит BACKEND_URL при старте (по умолчанию http://backend:3000)
ENV BACKEND_URL=http://backend:3000
COPY deploy/nginx.docker.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD wget -qO /dev/null http://127.0.0.1/ || exit 1
