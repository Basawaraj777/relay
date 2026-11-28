# Chapter 1 labs: High Availability & Scalability (ELB & ASG)

These labs put Relay on AWS behind an **Application Load Balancer** and an **Auto Scaling Group**, then use the app to *see* every concept from the chapter.

Each lab is small and has the same parts: **Goal**, **Steps**, **What you should see**, and **Notes file** (which file in your `AWS-CSA/01-...` notes explains it).

| # | Lab | Notes file |
|---|-----|-----------|
| 0 | Run Relay on your laptop (free) | 02, 03, 08 |
| 1 | Put the code on GitHub | – |
| 2 | Create 3 security groups | 02 |
| 3 | Start the data node (MongoDB + Redis) | 01 |
| 4 | Create 4 target groups | 02, 03 |
| 5 | Create the ALB and its path rules | 03, 04 |
| 6 | Create the launch template | 12 |
| 7 | Create the Auto Scaling Group | 12 |
| 8 | Use the app: load balancing, cross-zone, `X-Forwarded-For` | 03, 09 |
| 9 | Lock down the app security group | 02, 04 |
| 10 | Listener rules: `/error` and a maintenance switch | 04 |
| 11 | Sticky sessions (Socket.IO really needs them) | 08 |
| 12 | Deregistration delay (connection draining) | 11 |
| 13 | Health checks and self-healing | 02, 12 |
| 14 | Target tracking scaling with `/stress` | 13, 14 |
| 15 | Ready-to-use AMI: faster scale-out | 13 |
| 16 | NLB in front of the ALB (static IPs) | 05, 06 |
| – | [Clean up](#clean-up-do-not-skip) | – |

---

## Before you start on AWS: cost and region

> ⚠️ **Load balancers and EC2 instances cost money every hour they exist**, even when nobody uses them. A full session of these labs costs well under $1 **if you clean up at the end**. An ALB left running all month costs around $16–20. AWS also charges a small hourly fee for every public IPv4 address.

- Check **Billing → Free tier / Credits** to see what your account includes.
- Pick **one Region** and do every lab in it (e.g. `eu-west-1` like the course, or one near you like `ap-south-1`). Resources in different Regions can't see each other.
- **Instance type**: use `t3.micro` (or `t2.micro` if that's the free-tier type in your Region). `t3` instances may charge a few cents if you run the CPU at 100% for long (Lab 14), so keep `/stress` short.
- At the end of every session, do the **[Clean up](#clean-up-do-not-skip)** or the **[Pause](#pausing-between-study-sessions)** steps.

### The secrets you'll choose (write them down)

| Name | Example | Used in |
|---|---|---|
| `DB_PASSWORD` | `RelayDb2026` | data node + app node user data |
| `JWT_SECRET` | 40+ random letters and numbers | app node user data |
| `ADMIN_KEY` | `MyAdminKey42` | app node user data + the app's Infra panel |

Use **only letters and numbers**, because these go into connection URLs.

---

## Lab 0: Run Relay on your laptop (free)

**Goal**: understand the app and see load balancing and the sticky-session problem before paying for anything.

**Steps**
1. Start everything:
   ```bash
   cd ~/Desktop/relay
   docker compose up --build
   ```
2. Open **http://localhost:8080** and sign up. Open a **private window**, sign up as a second user, and chat between the two windows.
3. Type `/help`, `/whoami` and `/server` in a channel. Bot replies are "only visible to you".
4. Run **2 copies** of chat-service and bot-service. In a second terminal:
   ```bash
   docker compose up -d --scale chat-service=2 --scale bot-service=2
   docker compose restart gateway
   ```
5. Click **Infra** (top right). Under **Load balancing test**, pick `chat-service` and click **Send 20 requests**.
6. In the Infra panel, choose the transport **"Polling first, then WebSocket"** and watch the **Reconnect attempts** number for 30 seconds.
7. Now choose **"WebSocket only"** and watch again.

**What you should see**
- Step 5: two different container IDs share the 20 requests (about 10 each). That's round-robin load balancing.
- Step 6: Status keeps flipping, reconnect attempts keep climbing, and the last error says `xhr post error`. **This is the sticky-session problem** (Lab 11 explains it).
- Step 7: stable. One long WebSocket connection doesn't need stickiness.
- Messages say "saved by `<container>`", and both copies' messages reach everyone. That's Redis passing messages between copies.

**Optional**: in `gateway/nginx.conf`, write `ip_hash;` before `server` in the `chat_service` upstream, then `docker compose restart gateway`. Now the default transport works too. That's local "stickiness".

**Stop it**: `docker compose down` (add `-v` to also delete the local database).

---

## Lab 1: Put the code on GitHub

**Goal**: new EC2 instances download the code from GitHub when they start.

> ✅ **Already done**: the code is at **https://github.com/Basawaraj777/relay** and `REPO_URL` in the app node user data is already set. After you change the code, run `git add . && git commit -m "..." && git push`.

If you ever need to do it again from scratch:

**Steps**
1. Create a **public** repository named `relay` on GitHub. There are no secrets in the code: you type them into the user data in Lab 6.
2. Push the project:
   ```bash
   cd ~/Desktop/relay
   git init && git add . && git commit -m "Relay: chapter 1"
   git branch -M main
   git remote add origin https://github.com/<your-username>/relay.git
   git push -u origin main
   ```
3. Your `REPO_URL` for Lab 6 is `https://github.com/<your-username>/relay.git`.

---

## Lab 2: Create 3 security groups

**Goal**: three firewalls. The internet can only reach the ALB, and only the app instances can reach the database.

**Steps**: EC2 → **Security Groups** → **Create security group** (default VPC). Create them **in this order**, because later ones refer to earlier ones.

**1. `relay-alb-sg`** (for the load balancer)

| Type | Port | Source |
|---|---|---|
| HTTP | 80 | Anywhere-IPv4 `0.0.0.0/0` |

**2. `relay-app-sg`** (for the EC2 instances in the ASG)

| Type | Port | Source | Why |
|---|---|---|---|
| HTTP | 80 | Anywhere-IPv4 `0.0.0.0/0` | ⚠️ **Temporary**, so you can see the "direct access" problem in Lab 8. Fixed in Lab 9 |
| Custom TCP | 3001 | `relay-alb-sg` | auth-service, only from the ALB |
| Custom TCP | 3002 | `relay-alb-sg` | chat-service, only from the ALB |
| Custom TCP | 8000 | `relay-alb-sg` | bot-service, only from the ALB |

**3. `relay-data-sg`** (for the data node)

| Type | Port | Source | Why |
|---|---|---|---|
| Custom TCP | 27017 | `relay-app-sg` | MongoDB, only from app instances |
| Custom TCP | 6379 | `relay-app-sg` | Redis, only from app instances |

**What you should see**: three security groups. No inbound rule allows SSH, because these labs don't need it.

**Notes file 02, section 8**: choosing a **security group as the source** = "allow anyone wearing this badge".

---

## Lab 3: Start the data node (MongoDB + Redis)

**Goal**: one instance that stores messages (MongoDB) and passes real-time messages between app instances (Redis).

> This instance is a **single point of failure on purpose**: it is not highly available. Later chapters replace it with managed services (ElastiCache, a managed database), and only the connection strings change.

**Steps**: EC2 → **Launch instance**
1. Name: `relay-data`. AMI: **Amazon Linux 2023**. Type: `t3.micro`.
2. Key pair: **Proceed without a key pair**.
3. Network settings → **Edit**: default VPC, **Auto-assign public IP: Enable** (it needs the internet to download MongoDB and Redis). Firewall: **Select existing security group** → `relay-data-sg`.
4. **Advanced details → User data**: paste [`deploy/data-node/user-data.sh`](../deploy/data-node/user-data.sh) and change `DB_PASSWORD`.
5. **Launch instance**.

**What you should see**
- After 2–3 minutes: select the instance → **Actions → Monitor and troubleshoot → Get system log** (the log can take a few minutes to appear). Near the end: `== Done. MongoDB on port 27017, Redis on port 6379`.
- Copy its **Private IPv4 address** (e.g. `172.31.12.34`). That is your `DATA_NODE_IP` for Lab 6.

---

## Lab 4: Create 4 target groups

**Goal**: one target group per microservice, each with its own port and health check.

**Steps**: EC2 → **Target groups** → **Create target group**. For each row below:
- Target type: **Instances**. Protocol: **HTTP**. VPC: default.
- **Health checks**: protocol HTTP, path from the table.
- Click **Next**, then **Create target group** **without registering any instances**. The ASG will register them.

| Name | Port | Health check path |
|---|---|---|
| `tg-web` | 80 | `/health` |
| `tg-auth` | 3001 | `/api/auth/health` |
| `tg-chat` | 3002 | `/api/chat/health` |
| `tg-bot` | 8000 | `/api/bot/health` |

**Notes file 03, section 3**: health checks are configured **per target group**.

---

## Lab 5: Create the ALB and its path rules

**Goal**: one address for users. The ALB reads the URL path and sends each request to the right microservice.

**Steps**
1. EC2 → **Load balancers → Create load balancer → Application Load Balancer**.
2. Name `relay-alb`, **Internet-facing**, **IPv4**.
3. Network mapping: default VPC, **select all Availability Zones** (at least 2 are required).
4. Security groups: remove `default`, select **`relay-alb-sg`**.
5. Listeners and routing: **HTTP : 80** → default action **Forward to `tg-web`**.
6. **Create load balancer**.
7. Open `relay-alb` → **Listeners and rules** → click **HTTP:80** → **Add rule**. Add these 3 rules:

| Priority | Condition: Path is | Action: Forward to |
|---|---|---|
| 10 | `/api/auth/*` | `tg-auth` |
| 20 | `/api/chat/*` **and** `/socket.io/*` (two values in one Path condition) | `tg-chat` |
| 30 | `/api/bot/*` | `tg-bot` |
| Default (last) | anything else | `tg-web` |

8. Copy the ALB's **DNS name** (e.g. `relay-alb-123456789.eu-west-1.elb.amazonaws.com`).

**What you should see**: opening the DNS name now gives **503 Service Temporarily Unavailable**. That's correct: the target groups are still empty.

**Why `/socket.io/*` goes to chat-service**: the browser's live connection is handled by chat-service. Without this rule, it would go to `tg-web` and fail.

**Notes file 03, section 4**: path-based routing to different target groups = microservices behind **one** ALB.

---

## Lab 6: Create the launch template

**Goal**: the "recipe" the ASG uses for every new instance.

**Steps**: EC2 → **Launch templates → Create launch template**
1. Name: `relay-app-lt`. Tick **"Provide guidance to help me set up a template that I can use with EC2 Auto Scaling"**.
2. AMI: **Amazon Linux 2023**. Instance type: `t3.micro`. Key pair: **Don't include in launch template**.
3. Network settings: Subnet **Don't include in launch template**. Security group: **`relay-app-sg`**.
4. **Advanced details → User data**: paste [`deploy/app-node/user-data.sh`](../deploy/app-node/user-data.sh) and fill in the values at the top: `DATA_NODE_IP`, `DB_PASSWORD`, `JWT_SECRET`, `ADMIN_KEY` (`REPO_URL` is already set to your repo).
5. **Create launch template**.

**What the user data does** on each new instance: installs Docker, downloads your code from GitHub, builds the 4 images, asks the EC2 metadata service "which instance am I?", and starts the 4 containers. Read the script, it's short.

**Notes file 12, section 6**: launch template = AMI + instance type + security groups + user data...

---

## Lab 7: Create the Auto Scaling Group

**Goal**: AWS starts and maintains the app instances, across AZs, and registers them in all 4 target groups.

**Steps**: EC2 → **Auto Scaling groups → Create Auto Scaling group**
1. Name `relay-asg`, launch template `relay-app-lt`. **Next**.
2. Network: default VPC. Select subnets in **2 or 3 AZs** (the same AZs as the ALB). **Next**.
3. Load balancing: **Attach to an existing load balancer** → **Choose from your load balancer target groups** → select **all 4**: `tg-web`, `tg-auth`, `tg-chat`, `tg-bot`.
4. Health checks: leave **"Turn on Elastic Load Balancing health checks" OFF** for now (Lab 13). **Health check grace period: 600 seconds**, because the first boot builds the app and is slow.
5. Group size: **Desired 2**, **Min 1**, **Max 3**. Scaling: **No scaling policies** (Lab 14). Then **Next** until **Create Auto Scaling group**.

**What you should see**
- 2 new instances in **different AZs**.
- For the first 5–10 minutes the targets are **unhealthy**. That's normal, because the instances are still building the app. Watch progress with **Get system log** (look for `== [5/6]`, then `== Done`).
- Then all 4 target groups show **2 healthy** targets.

**If something is wrong**, open `http://<ALB-DNS>/api/chat/health`:
- `"mongo":"disconnected"` → wrong `DATA_NODE_IP` or `DB_PASSWORD`, or `relay-data-sg` is missing a rule.
- The system log shows `git clone` failing → your repo is private or `REPO_URL` is wrong.

To fix the user data, edit the launch template (**Actions → Modify template**, then set the ASG to the new version) and terminate the broken instances. The ASG replaces them.

---

## Lab 8: Use the app through the ALB

**Goal**: see load balancing, cross-zone, and connection termination with your own eyes.

**Steps**
1. Open `http://<ALB-DNS>`, sign up, and chat. Use a private window for a second user.
   > If the badge in the top right keeps saying **Reconnecting…**, open **Infra** and choose **WebSocket only** for now. Lab 11 explains why.
2. **Infra → Load balancing test** → `auth-service` → **Send 20 requests**. Repeat for `chat-service` and `bot-service`.
3. Look at the "saved by `i-…` · `<az>`" text on messages.
4. Type `/whoami`.
5. EC2 → Instances → copy one app instance's **Public IPv4 address**, then open `http://<that-ip>` in the browser.

**What you should see**
- Step 2: two **instance IDs** in **two AZs**, about 10 requests each. Cross-zone load balancing is **on by default for the ALB** (notes file 09).
- Step 3: your messages are saved by different instances, yet everyone receives them live (through Redis).
- Step 4: **Connection came from** = a `172.31.x.x` address (the ALB's private IP). **X-Forwarded-For** = your real public IP (notes file 03, section 6).
- Step 5: Relay works **directly from the instance**, skipping the ALB. (Each instance's web container can forward API calls by itself, so one EC2 is a complete app.) Users skipping the load balancer is the problem fixed in the next lab.

---

## Lab 9: Lock down the app security group

**Goal**: users can only reach the instances **through** the ALB (notes file 04, Part 2).

**Steps**
1. EC2 → Security Groups → **`relay-app-sg`** → **Edit inbound rules**.
2. On the **HTTP 80** rule, change the source from `0.0.0.0/0` to **`relay-alb-sg`**. **Save**.

**What you should see**
- `http://<instance-public-ip>` now **keeps loading and times out**. Security groups drop blocked traffic silently.
- `http://<ALB-DNS>` still works.

---

## Lab 10: Listener rules, a custom `/error` page and a maintenance switch

**Goal**: the ALB answers some requests **itself**, and **priority** decides which rule wins.

**Steps**
1. `relay-alb` → Listeners and rules → **HTTP:80** → **Add rule**:
   - Condition **Path is** `/error`
   - Action **Return fixed response**: code **404**, content type **text/plain**, body `Not found, custom error!`
   - Priority **5**
2. Open `http://<ALB-DNS>/error`.
3. Add a **maintenance switch** rule:
   - Condition **Path is** `/*`
   - Action **Return fixed response**: code **503**, body `Relay is down for maintenance. Back soon!`
   - Priority **1**
4. Reload Relay, and open `/error` again.
5. **Delete** the priority-1 rule.

**What you should see**
- Step 2: your custom 404 text. The request never reached an EC2 instance.
- Step 4: **everything** shows the maintenance text, even `/error`, because priority **1** is checked **before** priority 5 (lower number = checked first).
- Step 5: Relay works again.

---

## Lab 11: Sticky sessions (Socket.IO really needs them)

**Goal**: see a **real** reason for stickiness, and fix it (notes file 08).

**Steps**
1. Make sure 2 instances are healthy in `tg-chat`.
2. In Relay: **Infra** → transport **"Polling first, then WebSocket"**. Watch the panel for a minute. Open browser **DevTools → Network** and filter for `socket.io`.
3. Fix it: EC2 → Target groups → **`tg-chat`** → **Attributes** → **Edit** → turn on **Stickiness** → type **Load balancer generated cookie**, duration **1 day** → **Save**.
4. Reload Relay (keep the default transport).
5. **DevTools → Application → Cookies** → your ALB address.
6. **Infra → Load balancing test** → `chat-service`, then `auth-service`.

**What you should see**
- Step 2: Status flips between connected and error, **Reconnect attempts** keeps climbing, and the error is `xhr post error`. In Network you see **400** responses on `/socket.io/` requests.
  **Why**: Socket.IO's default starts with several HTTP "polling" requests that belong to **one** session, and that session lives **in one server's memory**. The ALB sends those requests to **different** instances, and the other instance answers "Session ID unknown" (400).
- Step 4: stays connected, and the transport upgrades to `websocket`.
- Step 5: an **`AWSALB`** cookie. That's the duration-based stickiness cookie.
- Step 6: `chat-service` now gets **20/0** (all on one instance: the imbalance trade-off). `auth-service` is still spread, because only `tg-chat` is sticky.

> The other fix is **"WebSocket only"**: one long-lived connection never moves between servers, so it needs no stickiness.

---

## Lab 12: Deregistration delay (connection draining)

**Goal**: watch an instance **finish** its open connections before it leaves (notes file 11).

**Steps**
1. `tg-chat` → **Attributes** → **Edit** → **Deregistration delay: 60 seconds** → Save. (Default is 300.)
2. In Relay's **Infra** panel, note the **Instance** your live connection is on (say `i-AAA`).
3. `tg-chat` → **Targets** → select `i-AAA` → **Deregister**.
4. During the next minute: keep sending messages, and watch the target status and the Infra panel.
5. Put it back: **Register targets** → select `i-AAA` → port **3002** → **Include as pending below** → **Register pending targets**.

**What you should see**
- Step 4: the target shows **Draining**. Your live connection **stays up** on `i-AAA`, but **new** requests go to the other instance (new messages say "saved by" the other one) and still reach you live.
- After about 60 s the ALB closes the connection. The panel shows a **reconnect**, and you're now on the **other instance**.

**Optional with `/slow`**: in a channel, quickly type `/slow 50` three times, then deregister one `tg-bot` target. The replies still arrive, including from the draining instance, because it was allowed to finish them. (`/slow` is capped at 55 s because the ALB closes idle connections after 60 s by default.)

---

## Lab 13: Health checks and self-healing

**Goal**: the ALB stops sending traffic to an unhealthy target, and the ASG can replace the instance (notes files 02 and 12).

**Part A: the ALB reacts**
1. In Relay's **Infra** panel, type your **Admin key**.
2. Click **chat-service** under Admin tools. The message says which instance (say `i-BBB`) is now "unhealthy until …" (for 2 minutes).
3. Watch `tg-chat` → **Targets**.
4. Run the **Load balancing test** for `chat-service` (turn stickiness off first if you want to see the split clearly).

**What you should see (A)**: after about a minute `i-BBB` becomes **Unhealthy** (health checks got **503**). The test shows **all requests on the other instance**. After the 2 minutes it heals itself and becomes **healthy** again a few minutes later.

**Part B: the ASG reacts**
1. `relay-asg` → **Details** → **Health checks** → **Edit** → turn on **Elastic Load Balancing health checks** → Update.
2. Repeat Part A, steps 2–3.
3. Watch `relay-asg` → **Activity**.

**What you should see (B)**: this time the ASG **terminates** `i-BBB` and **launches a replacement** ("an ELB health check failed"). The new instance takes 5–10 minutes to build, and Lab 15 makes that faster.

> With ELB health checks on, an instance that is unhealthy in **any** of its target groups gets replaced.

---

## Lab 14: Target tracking scaling with `/stress`

**Goal**: make the ASG add an instance by itself when CPU is high (notes files 13 and 14).

**Steps**
1. `relay-asg` → **Automatic scaling** → **Create dynamic scaling policy** → **Target tracking scaling** → metric **Average CPU utilization**, target value **40** → Create.
2. Check `relay-asg` → **Details**: Desired **2**, Max **3**.
3. In Relay, type `/stress 600` (the admin key must be set in the Infra panel). Then type `/server` a few times to see the load.
4. Watch **CloudWatch → Alarms** (the `TargetTracking-relay-asg-AlarmHigh-…` alarm) and `relay-asg` → **Activity**.

**What you should see**
- The bot says which **one** instance is now at 100% CPU.
- After a few minutes the **AlarmHigh** alarm goes to **In alarm**, and Activity shows **"Launching a new EC2 instance"**. Desired goes from 2 to 3.
- **The math**: (100% + ~0%) ÷ 2 = **50%**, above 40%, so add one. Then (100 + 0 + 0) ÷ 3 ≈ **33%**, below 40%, so it stops.
- After the stress ends (10 min), the **AlarmLow** alarm eventually scales back in to 2. That's slower on purpose.

> `/unstress` stops stress only on the instance that receives it, and the ALB may send it elsewhere. Just let `/stress` time out.

---

## Lab 15: Ready-to-use AMI, faster scale-out

**Goal**: new instances become ready much faster when the software is already inside the AMI (notes file 13, section 7).

**Steps**
1. Note how long a new instance took in Lab 13 or 14, from "Launching" in Activity to **healthy** in `tg-web`.
2. EC2 → Instances → select a healthy `relay-asg` instance → **Actions → Image and templates → Create image**. Name `relay-app-ami`. **Untick "Reboot instance"** (older consoles: tick "No reboot"), so the ASG doesn't replace it while it reboots → Create image.
3. **AMIs**: wait until `relay-app-ami` is **Available**.
4. **Launch templates** → `relay-app-lt` → **Actions → Modify template (Create new version)** → AMI: **My AMIs** → `relay-app-ami`. Keep the same user data → **Create template version**.
5. `relay-asg` → **Details** → Launch template → **Edit** → Version **Latest** → Update.
6. Change Desired to **3** and time the new instance again.

**What you should see**
- The new instance becomes healthy in **a few minutes instead of 10+**. In its system log, steps 1, 4 and 5 finish instantly: Docker, the code and the images are already in the AMI.
- **The trade-off**: when you change the code, you must bake a new AMI.

> The AMI contains your secrets in `/etc/relay.env`. Keep it **private** (the default).

---

## Lab 16: NLB in front of the ALB (static IPs)

**Goal**: get fixed IP addresses while keeping the ALB's path routing (notes file 05, section 9).

**Steps**
1. **Target groups → Create**: target type **Application Load Balancer**, name `tg-alb`, protocol **TCP**, port **80**, health check HTTP path `/health` → register **`relay-alb`** → Create.
2. Create a security group `relay-nlb-sg`: inbound **TCP 80 from `0.0.0.0/0`**.
3. **Load balancers → Create → Network Load Balancer**: name `relay-nlb`, **Internet-facing**, IPv4, the **same AZs** as the ALB (IPv4 address: **Assigned by AWS**), security group `relay-nlb-sg`, listener **TCP 80 → `tg-alb`** → Create.
4. When it's **Active** and `tg-alb` is healthy, open `http://<NLB-DNS>`.
5. `relay-nlb` → **Network mapping**: copy one AZ's **IPv4 address** and open `http://<that-ip>`.
6. In a terminal, run `nslookup <NLB-DNS>` a few times, then `nslookup <ALB-DNS>`.

**What you should see**
- Relay works through the NLB, including chat and the live connection. The ALB behind it still does path routing and stickiness.
- The NLB's IP addresses are **fixed**: one per AZ, always the same. A partner could allowlist them. The ALB's IPs can change over time.

**Delete the NLB and `tg-alb` when done.**

---

## Clean up (do not skip)

Delete in this order (later items depend on earlier ones being gone):

1. **Auto Scaling group** `relay-asg` → Delete (this terminates its instances and removes the scaling alarms).
2. **Load balancers** `relay-nlb` and `relay-alb` → Delete.
3. **Target groups** `tg-web`, `tg-auth`, `tg-chat`, `tg-bot`, `tg-alb` → Delete.
4. **Instance** `relay-data` → Terminate.
5. **AMI** `relay-app-ami` → Deregister, then **Snapshots** → delete its snapshot.
6. **Launch template** `relay-app-lt` → Delete.
7. **Security groups** `relay-nlb-sg`, `relay-data-sg`, `relay-app-sg`, `relay-alb-sg` → Delete (in this order).
8. **CloudWatch → Alarms**: check nothing `relay` is left.

The next day, check **Billing** to make sure nothing is still charging.

## Pausing between study sessions

If you'll continue in a day or two instead of deleting everything:
- `relay-asg` → Edit → **Desired 0, Min 0**. The instances terminate, and your messages are safe on the data node.
- `relay-data` → **Stop instance**. Its private IP stays the same, so the launch template still works.
- **Load balancers can't be stopped.** Delete them (and recreate them with Labs 5 and 16 next time), or accept the hourly cost.
