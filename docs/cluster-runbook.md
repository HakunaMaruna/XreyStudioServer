# HA на master: 2 API + 1 worker (раннбук)

Пошаговая инструкция включить отказоустойчивость управляющей панели **без новых
серверов** — процессные роли из v2.62 в пределах одной машины.

## Что даёт

- **2 API-реплики** (`backend`, `PROCESS_ROLE=api`): если один процесс упадёт или зависнет
  под нагрузкой, Caddy/Docker DNS направит запросы во вторую. Планировщики в API выключены.
- **1 worker** (`backend-worker`, `PROCESS_ROLE=worker`): выполняет фоновые задачи под
  распределёнными арендами — «ровно один раз», без дублей дайджестов/списаний.
- Имя сервиса `backend` сохраняется, поэтому Caddy (`reverse_proxy backend:3000`),
  middleware фронтенда, Prometheus и Grafana продолжают работать без правок.

## Предпосылки

- Свободной RAM ≥ 512 МБ (backend ≈ 170 МБ на реплику).
- В `.env` есть `POSTGRES_PASSWORD`, `REDIS_URL`, `PANEL_MASTER_KEY` (уже есть).
- Таблицы `ClusterLock` и `PanelSettings` в БД (появляются при `prisma db push` схемы v2.62).

## Включение

```bash
cd /home/user1/xss
git pull
# 1) собрать образ (панель продолжает работать на старом контейнере)
sudo docker compose -f docker-compose.control.yml build frontend backend

# 2) поднять в HA-режиме (пересоздаёт backend, добавляет worker)
sudo docker compose -f docker-compose.control.yml -f docker-compose.cluster.yml up -d
```

Опционально число API-реплик: `BACKEND_API_REPLICAS=3` в `.env`.

## Проверка

```bash
# обе реплики API и worker подняты
sudo docker compose -f docker-compose.control.yml -f docker-compose.cluster.yml ps

# health через edge и локально
curl -s -o /dev/null -w "%{http_code}\n" https://<домен>/api/health
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:3000/api/health

# роли процессов
sudo docker compose -f docker-compose.control.yml -f docker-compose.cluster.yml logs backend         | grep "role=api"
sudo docker compose -f docker-compose.control.yml -f docker-compose.cluster.yml logs backend-worker  | grep "role=worker"

# в панели: раздел «Кластер» (только CONTROL) — роль, состояние Postgres/Redis и аренды задач
```

Проверка отказоустойчивости (безопасно): остановить одну API-реплику и убедиться, что
панель отвечает.

```bash
# найти контейнеры api (backend-1, backend-2), остановить один и проверить health
sudo docker ps --filter name=backend --format "{{.Names}}"
sudo docker stop <backend-2>
curl -s -o /dev/null -w "%{http_code}\n" https://<домен>/api/health   # ожидаем 200
sudo docker start <backend-2>
```

## Откат

```bash
cd /home/user1/xss
# вернуться к одиночному backend (PROCESS_ROLE=all) и убрать worker
sudo docker compose -f docker-compose.control.yml up -d --force-recreate backend
sudo docker rm -f $(sudo docker ps -aq --filter name=backend-worker) 2>/dev/null
```

Данные не трогаются: обе роли используют одну БД и Redis; `ClusterLock` лишь координирует задачи.

## Ограничения

- Это HA процессов на **одной машине**. Потеря самого сервера по-прежнему кладёт панель —
  для этого нужна отдельная машина под реплику Postgres + Redis Sentinel (см. `docs/cluster.md`).
- Проброшенный host-порт `3000` переносится на `backend-worker` (масштабируемый сервис не
  может публиковать фиксированный порт). Локальный health-check остаётся на `127.0.0.1:3000`.
