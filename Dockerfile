FROM node:22-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    DOCKER_CONTAINER=1 \
    HOST=0.0.0.0 \
    PORT=3000 \
    CASUALWATT_BRIDGE_URL=http://127.0.0.1:8765 \
    CASUALWATT_BRIDGE_ALLOWED_HOSTS=127.0.0.1,localhost,::1

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    python3-pip \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json bun.lock* ./
RUN npm install --no-audit --no-fund

COPY . .

ENV PYTHONPATH=/app/casualwatt_core/src
RUN npm run build

EXPOSE 3000

CMD ["npm", "run", "start"]
