# Relay: a team chat app built to learn AWS

Relay is a small Slack-style team chat: channels, real-time messages, who's online, and a bot that answers slash commands.
It is built as **microservices** (MERN + Python), so every AWS service in the Solutions Architect Associate course has a real job to do in it.

The app **grows chapter by chapter**. Each chapter adds only what that chapter teaches, plus a hands-on lab guide in [`docs/`](docs/).

![Relay workspace with the Infra panel open](docs/images/workspace.png)

---

## The services

| Service | Tech | Port | What it does |
|---|---|---|---|
| `web` | React (Vite), served by nginx | 80 | The chat UI + the **Infra panel** (shows which server answered) |
| `auth-service` | Node.js + Express + MongoDB | 3001 | Sign up, log in, issues JWT tokens |
| `chat-service` | Node.js + Express + Socket.IO + MongoDB + Redis | 3002 | Channels, messages, real-time delivery, who's online |
| `bot-service` | Python + FastAPI | 8000 | Relaybot slash commands: `/whoami`, `/server`, `/slow`, `/stress` |

Every service also has:
- `GET /api/<service>/health` for the load balancer's health checks
- `GET /api/<service>/instance` to show which EC2 instance answered
- `POST /api/<service>/admin/unhealthy` (needs the admin key) to pretend to be unhealthy for a while

---

## How it looks on AWS (chapter 1: ELB & ASG)

```
                              Internet
                                 │
                       ┌─────────▼──────────┐
                       │        ALB         │   path rules:
                       │    (relay-alb)     │   /api/auth/*               → tg-auth  :3001
                       └──┬─────┬─────┬───┬─┘   /api/chat/*, /socket.io/* → tg-chat  :3002
                          │     │     │   │     /api/bot/*                → tg-bot   :8000
                          ▼     ▼     ▼   ▼     everything else           → tg-web   :80
              ┌──────────────────────────────────────────────┐
              │  Auto Scaling Group (relay-asg), 2+ AZs      │
              │  every EC2 instance runs all 4 containers:   │
              │  web · auth-service · chat-service · bot     │
              └───────────────────────┬──────────────────────┘
                                      │ private network only
                        ┌─────────────▼──────────────┐
                        │  Data node (1 EC2 instance) │
                        │  MongoDB + Redis in Docker  │
                        └─────────────────────────────┘
```

On your laptop, `docker compose` runs the same containers, and a small nginx **gateway** plays the role of the ALB with the same path rules.

---

## Run it on your laptop

You need Docker with Compose.

```bash
cd ~/Desktop/relay
docker compose up --build
```

Open **http://localhost:8080**, sign up, and say hi in `#general`. Open a private window and sign up as a second user to see real-time chat.

| Command | What it does |
|---|---|
| `docker compose up --build` | Build and start everything |
| `docker compose up -d --scale chat-service=2` then `docker compose restart gateway` | Run 2 copies of chat-service behind the gateway |
| `docker compose logs -f chat-service` | Watch one service's logs |
| `docker compose down` | Stop everything (keeps your data) |
| `docker compose down -v` | Stop everything and delete the local database |

**Working on the UI?** With the stack running, `cd web && npm install && npm run dev` serves the UI with live reload on http://localhost:5173 and forwards API calls to the gateway.

---

## Settings (environment variables)

| Variable | Used by | Meaning |
|---|---|---|
| `MONGO_URL` | auth, chat | MongoDB connection string |
| `REDIS_URL` | chat | Redis connection string. Without it, real-time messages only reach users on the same instance |
| `JWT_SECRET` | auth, chat, bot | Secret used to sign and check login tokens. Must be the same everywhere |
| `ADMIN_KEY` | all | Unlocks the chaos tools (`/stress`, "make unhealthy"). If empty, they are turned off |
| `INSTANCE_ID`, `AZ`, `PRIVATE_IP` | all | Which EC2 instance this is. Set by the launch template's user data; locally the container's name is used |

Local defaults are in [`docker-compose.yml`](docker-compose.yml). To override them, copy `.env.example` to `.env`.

---

## How Relay grows with the course

| Chapter | What changes in Relay | Status |
|---|---|---|
| **ELB & ASG** | ALB path routing to 4 target groups, health checks, ASG, sticky sessions for Socket.IO, draining, CPU-based scaling | ✅ [Lab guide](docs/01-elb-asg-labs.md) |
| RDS / Aurora | A relational database for structured data (Multi-AZ, read replicas) | Later |
| ElastiCache | Redis moves from the data node to ElastiCache | Later |
| Route 53 + ACM | Your own domain, HTTPS on the ALB, SNI | Later |
| S3 | File uploads in channels, and hosting the React build | Later |
| CloudFront | Speeds up the UI and files worldwide | Later |
| CloudWatch | Logs, plus a custom metric to scale on (e.g. live connections per instance) | Later |
| KMS | Encryption for the database, S3 and secrets | Later |
| ECS / ECR, then EKS | Each service in its own container and scaling on its own | Later |
| Global Accelerator | Fixed global IPs in front of the load balancer | Later |

---

## Folder structure

```
relay/
├── web/                     React UI (+ nginx config to serve it)
├── services/
│   ├── auth-service/        Node.js + Express
│   ├── chat-service/        Node.js + Express + Socket.IO
│   └── bot-service/         Python + FastAPI
├── gateway/nginx.conf       local stand-in for the ALB (same path rules)
├── deploy/
│   ├── app-node/user-data.sh    launch template user data for the ASG instances
│   └── data-node/user-data.sh   user data for the MongoDB + Redis instance
├── docs/                    one lab guide per chapter
└── docker-compose.yml       runs everything locally
```
