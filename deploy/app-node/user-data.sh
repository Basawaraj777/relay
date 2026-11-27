#!/bin/bash
# =============================================================================
# Relay APP NODE - paste this into the launch template's "User data" box.
# Amazon Linux 2023. Runs once on every new EC2 instance the Auto Scaling Group
# launches, and starts the 4 app containers: web, auth, chat, bot.
#
# From the plain Amazon Linux AMI this is SLOW (about 5-10 min on a micro
# instance): it installs Docker, downloads the code and builds 4 images.
# From an AMI baked from a finished instance (Lab 15) those steps are already
# done, so only the quick steps run.
#
# Progress log: /var/log/relay-user-data.log, also visible without logging in:
# EC2 > select the instance > Actions > Monitor and troubleshoot > Get system log
# =============================================================================
set -euo pipefail
exec > >(tee -a /var/log/relay-user-data.log) 2>&1

# ============ EDIT THESE VALUES (use only letters and numbers) ============
REPO_URL="https://github.com/Basawaraj777/relay.git"   # already correct
DATA_NODE_IP="172.31.0.0"     # private IPv4 address of the relay-data instance (Lab 3)
DB_PASSWORD="ChangeMe123"      # the same password you put in the data node's user data
JWT_SECRET="ChangeMeToALongRandomStringOfAtLeast32Characters"
ADMIN_KEY="ChangeMeAdminKey"   # you type this into the app's Infra panel
# ============================================================================

APP_DIR=/opt/relay

echo "== [1/6] Install Docker and git (already there on a baked AMI)"
command -v docker >/dev/null || dnf install -y docker git
systemctl enable --now docker

echo "== [2/6] Add 1 GB of swap so the image builds don't run out of memory"
if [ ! -f /swapfile ]; then
  dd if=/dev/zero of=/swapfile bs=1M count=1024 status=none
  chmod 600 /swapfile
  mkswap /swapfile
fi
swapon /swapfile 2>/dev/null || true

echo "== [3/6] Ask the EC2 metadata service which instance this is (IMDSv2)"
TOKEN=$(curl -sf -X PUT http://169.254.169.254/latest/api/token -H "X-aws-ec2-metadata-token-ttl-seconds: 300")
meta() { curl -sf -H "X-aws-ec2-metadata-token: $TOKEN" "http://169.254.169.254/latest/meta-data/$1"; }
INSTANCE_ID=$(meta instance-id)
AZ=$(meta placement/availability-zone)
PRIVATE_IP=$(meta local-ipv4)
echo "   I am $INSTANCE_ID in $AZ ($PRIVATE_IP)"

echo "== [4/6] Download the code (already there on a baked AMI)"
[ -d "$APP_DIR/.git" ] || git clone --depth 1 "$REPO_URL" "$APP_DIR"

echo "== [5/6] Build the 4 images (skipped if they already exist)"
build() { docker image inspect "$1" >/dev/null 2>&1 || docker build -t "$1" "$APP_DIR/$2"; }
build relay-auth services/auth-service
build relay-chat services/chat-service
build relay-bot services/bot-service
build relay-web web

echo "== [6/6] Start the containers with THIS instance's settings"
cat > /etc/relay.env <<EOF
INSTANCE_ID=$INSTANCE_ID
AZ=$AZ
PRIVATE_IP=$PRIVATE_IP
MONGO_URL=mongodb://relay:$DB_PASSWORD@$DATA_NODE_IP:27017/relay?authSource=admin
REDIS_URL=redis://:$DB_PASSWORD@$DATA_NODE_IP:6379
JWT_SECRET=$JWT_SECRET
ADMIN_KEY=$ADMIN_KEY
EOF
chmod 600 /etc/relay.env

# name, port (same inside and outside the container), image
start() {
  docker rm -f "$1" >/dev/null 2>&1 || true
  docker run -d --name "$1" --restart unless-stopped --env-file /etc/relay.env -p "$2:$2" "$3" >/dev/null
}
start web 80 relay-web
start auth 3001 relay-auth
start chat 3002 relay-chat
start bot 8000 relay-bot

echo "== Done. Relay is running on $INSTANCE_ID ($AZ)"
