#!/bin/bash
# =============================================================================
# Relay DATA NODE - paste this into the "User data" box of ONE EC2 instance.
# Amazon Linux 2023. Runs MongoDB (messages, users) and Redis (real-time
# messages between instances) in Docker.
#
# This node is a single point of failure ON PURPOSE. In later chapters, managed
# services replace it (ElastiCache for Redis, a managed database for MongoDB)
# and only the connection strings in the app node's user data change.
#
# Progress log: /var/log/relay-user-data.log
# =============================================================================
set -euo pipefail
exec > >(tee -a /var/log/relay-user-data.log) 2>&1

# ============ EDIT THIS (use only letters and numbers) ============
DB_PASSWORD="ChangeMe123"
# ==================================================================

echo "== [1/3] Install Docker"
dnf install -y docker
systemctl enable --now docker

echo "== [2/3] Start MongoDB (small memory cache, for a micro instance)"
docker run -d --name mongo --restart unless-stopped -p 27017:27017 -v /data/mongo:/data/db \
  -e MONGO_INITDB_ROOT_USERNAME=relay -e MONGO_INITDB_ROOT_PASSWORD="$DB_PASSWORD" \
  mongo:7 --wiredTigerCacheSizeGB 0.25

echo "== [3/3] Start Redis (password protected)"
docker run -d --name redis --restart unless-stopped -p 6379:6379 \
  redis:7-alpine redis-server --requirepass "$DB_PASSWORD"

echo "== Done. MongoDB on port 27017, Redis on port 6379"
