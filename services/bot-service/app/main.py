"""Relay bot-service: answers slash commands typed in the chat (/whoami, /stress, ...).

The commands are tools for the AWS labs: they show what the load balancer is
doing, keep requests open, or make the CPU busy so the Auto Scaling Group reacts.
"""

import asyncio
import hmac
import os
import socket
import subprocess
import sys
import time
from contextlib import asynccontextmanager
from datetime import datetime, timezone

import jwt
from fastapi import APIRouter, Depends, FastAPI, Header, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

SERVICE = "bot-service"
JWT_SECRET = os.environ.get("JWT_SECRET")
if not JWT_SECRET:
    sys.exit("JWT_SECRET is required")
ADMIN_KEY = os.environ.get("ADMIN_KEY", "")

# The ALB closes a connection when no data moves for 60 seconds (its default
# "idle timeout"), so /slow must answer before that.
MAX_SLOW_SECONDS = 55
CPU_BURN = "import sys, time\nend = time.time() + float(sys.argv[1])\nwhile time.time() < end:\n    pass\n"


def _local_ip() -> str:
    try:
        return socket.gethostbyname(socket.gethostname())
    except OSError:
        return "127.0.0.1"


# On AWS, the launch template's user data passes these in. Locally we use the container's.
INSTANCE = {
    "instanceId": os.environ.get("INSTANCE_ID") or socket.gethostname(),
    "az": os.environ.get("AZ", "local"),
    "privateIp": os.environ.get("PRIVATE_IP") or _local_ip(),
    "startedAt": datetime.now(timezone.utc).isoformat(),
}
STARTED = time.monotonic()
state = {"unhealthy_until": 0.0, "stress_procs": [], "stress_until": 0.0}


# ---------- helpers ----------
def now_utc() -> str:
    return datetime.now(timezone.utc).strftime("%H:%M:%S UTC")


def served_by() -> str:
    return f"{INSTANCE['instanceId']} ({INSTANCE['az']})"


def reply(command: str, title: str, fields: dict | None = None, text: str | None = None) -> dict:
    return {
        "command": command,
        "title": title,
        "fields": [{"label": k, "value": str(v)} for k, v in (fields or {}).items()],
        "text": text,
        "servedBy": INSTANCE,
    }


def int_arg(args: list[str], default: int, low: int, high: int) -> int:
    try:
        value = int(args[0])
    except (IndexError, ValueError):
        value = default
    return min(max(value, low), high)


def check_admin(key: str) -> None:
    if not ADMIN_KEY:
        raise HTTPException(403, "Admin actions are turned off (ADMIN_KEY is not set)")
    if not hmac.compare_digest(key.encode(), ADMIN_KEY.encode()):
        raise HTTPException(401, "Wrong admin key. Set it in the Infra panel first.")


def current_user(authorization: str = Header(default="")) -> dict:
    token = authorization.removeprefix("Bearer ").strip()
    try:
        p = jwt.decode(token, JWT_SECRET, algorithms=["HS256"])
    except jwt.PyJWTError:
        raise HTTPException(401, "Please log in again")
    return {"id": p["sub"], "username": p.get("username"), "displayName": p.get("displayName")}


def stress_seconds_left() -> int:
    alive = [p for p in state["stress_procs"] if p.poll() is None]
    state["stress_procs"] = alive
    return max(0, round(state["stress_until"] - time.time())) if alive else 0


def stop_stress() -> int:
    stopped = 0
    for p in state["stress_procs"]:
        if p.poll() is None:
            p.kill()
            stopped += 1
        p.wait()
    state["stress_procs"], state["stress_until"] = [], 0.0
    return stopped


# ---------- slash commands ----------
async def cmd_help(**_):
    return reply(
        "/help",
        "Relaybot commands",
        {
            "/whoami": "What the server sees about you: connection IP and X-Forwarded-* headers",
            "/server": "Details of the EC2 instance that answered",
            "/slow [seconds]": f"Answer after a delay (max {MAX_SLOW_SECONDS} s), for the connection draining lab",
            "/stress [seconds]": "Keep THIS instance's CPU at 100% (admin key), for the auto scaling lab",
            "/unstress": "Stop /stress on the instance that receives this command (admin key)",
        },
        "Bot replies are only visible to you.",
    )


async def cmd_whoami(request: Request, user: dict, **_):
    xff = request.headers.get("x-forwarded-for")
    peer = request.client.host if request.client else "unknown"
    fields = {
        "You": f"{user['displayName']} (@{user['username']})",
        "Connection came from": peer,
        "X-Forwarded-For": xff or "(not set)",
        "X-Forwarded-Proto": request.headers.get("x-forwarded-proto", "(not set)"),
        "X-Forwarded-Port": request.headers.get("x-forwarded-port", "(not set)"),
        "Answered by": served_by(),
    }
    text = (
        "The connection came from a proxy in front of this service (the load balancer, "
        "or the instance's own nginx), not from you. Your real IP is the first address "
        "in X-Forwarded-For."
        if xff
        else "No X-Forwarded-For header: you reached this service directly, without a load balancer."
    )
    return reply("/whoami", "What the server sees", fields, text)


async def cmd_server(**_):
    load1, load5, _ = os.getloadavg()
    uptime = int(time.monotonic() - STARTED)
    left = stress_seconds_left()
    return reply(
        "/server",
        "Server details",
        {
            "Instance ID": INSTANCE["instanceId"],
            "Availability Zone": INSTANCE["az"],
            "Private IP": INSTANCE["privateIp"],
            "Service uptime": f"{uptime // 60} min {uptime % 60} s",
            "CPU cores": os.cpu_count(),
            "Load average (1 min / 5 min)": f"{load1:.2f} / {load5:.2f}",
            "Stress running": f"yes, {left} s left" if left else "no",
        },
    )


async def cmd_slow(args: list[str], **_):
    seconds = int_arg(args, default=30, low=1, high=MAX_SLOW_SECONDS)
    started = now_utc()
    await asyncio.sleep(seconds)
    return reply(
        "/slow",
        f"Done after {seconds} s",
        {"Started": started, "Finished": now_utc(), "Answered by": served_by()},
        "This request stayed open the whole time. If the instance was draining, "
        "the load balancer let it finish.",
    )


async def cmd_stress(args: list[str], admin_key: str, **_):
    check_admin(admin_key)
    seconds = int_arg(args, default=300, low=10, high=900)
    stop_stress()
    cores = os.cpu_count() or 1
    state["stress_procs"] = [
        subprocess.Popen([sys.executable, "-c", CPU_BURN, str(seconds)]) for _ in range(cores)
    ]
    state["stress_until"] = time.time() + seconds
    return reply(
        "/stress",
        "CPU stress started",
        {"Instance": served_by(), "CPU cores busy": cores, "Duration": f"{seconds} s"},
        "Only this one instance is stressed. The Auto Scaling Group looks at the AVERAGE CPU "
        "of all its instances. It stops by itself when the time is up.",
    )


async def cmd_unstress(admin_key: str, **_):
    check_admin(admin_key)
    stopped = stop_stress()
    text = (
        "Stress stopped on this instance."
        if stopped
        else "No stress was running on this instance. The load balancer may have sent this "
        "command to a different instance than /stress. Try again, or wait for it to end by itself."
    )
    return reply("/unstress", "Unstress", {"Instance": served_by()}, text)


COMMANDS = {
    "/help": cmd_help,
    "/whoami": cmd_whoami,
    "/server": cmd_server,
    "/slow": cmd_slow,
    "/stress": cmd_stress,
    "/unstress": cmd_unstress,
}


# ---------- routes ----------
router = APIRouter(prefix="/api/bot")  # the ALB forwards the full path


@router.get("/health")
def health():
    healthy = time.time() >= state["unhealthy_until"]
    body = {"service": SERVICE, "status": "ok" if healthy else "unhealthy", "instance": INSTANCE}
    return JSONResponse(body, status_code=200 if healthy else 503)


@router.get("/instance")
def instance():
    return {"service": SERVICE, "instance": INSTANCE}


class UnhealthyRequest(BaseModel):
    seconds: int = 120


@router.post("/admin/unhealthy")
def make_unhealthy(body: UnhealthyRequest | None = None, x_admin_key: str = Header(default="")):
    check_admin(x_admin_key)
    seconds = min(max((body or UnhealthyRequest()).seconds, 10), 900)
    state["unhealthy_until"] = time.time() + seconds
    until = datetime.fromtimestamp(state["unhealthy_until"], timezone.utc).isoformat()
    return {"service": SERVICE, "instance": INSTANCE, "unhealthyUntil": until}


class CommandRequest(BaseModel):
    text: str


@router.post("/command")
async def run_command(
    body: CommandRequest,
    request: Request,
    user: dict = Depends(current_user),
    x_admin_key: str = Header(default=""),
):
    parts = body.text.strip().split()
    if not parts or not parts[0].startswith("/"):
        raise HTTPException(400, "Commands start with /. Try /help")
    name, args = parts[0].lower(), parts[1:]
    handler = COMMANDS.get(name)
    if handler is None:
        return reply(name, "Unknown command", text=f"I don't know {name}. Type /help to see what I can do.")
    return await handler(args=args, request=request, user=user, admin_key=x_admin_key)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    yield
    stop_stress()


app = FastAPI(title="Relay bot-service", lifespan=lifespan)
app.include_router(router)
