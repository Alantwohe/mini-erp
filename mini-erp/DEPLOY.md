# Mini ERP — Deployment Guide

## Architecture

```
Internet → [AWS EC2] → Docker → Node.js + SQLite
                              → nginx (SSL termination)
```

---

## Prerequisites

- An AWS EC2 instance (Ubuntu 22.04 or Amazon Linux 2023 recommended)
- Minimum: t3.small (2 vCPU, 2 GB RAM) — sufficient for POC
- A Security Group allowing inbound ports **22** (SSH), **80** (HTTP), **443** (HTTPS)
- SSH access to the instance
- (Optional) A domain name pointed to the EC2 Elastic IP

---

## Step 1 — Connect to Your EC2 Instance

```bash
ssh -i your-key.pem ubuntu@YOUR_EC2_PUBLIC_IP
```

---

## Step 2 — Install Docker & Docker Compose

**Ubuntu 22.04 / 24.04:**
```bash
# Update system
sudo apt update && sudo apt upgrade -y

# Install Docker
curl -fsSL https://get.docker.com | sudo sh

# Add your user to docker group (avoids using sudo)
sudo usermod -aG docker $USER

# Install Docker Compose plugin
sudo apt install -y docker-compose-plugin

# Apply group change (or log out and back in)
newgrp docker

# Verify
docker --version
docker compose version
```

**Amazon Linux 2023:**
```bash
sudo yum update -y
sudo yum install -y docker
sudo systemctl start docker
sudo systemctl enable docker
sudo usermod -aG docker $USER

# Install Docker Compose
sudo curl -L "https://github.com/docker/compose/releases/latest/download/docker-compose-$(uname -s)-$(uname -m)" -o /usr/local/bin/docker-compose
sudo chmod +x /usr/local/bin/docker-compose

newgrp docker
```

---

## Step 3 — Upload the Project

**Option A: SCP from your local machine** (run this from YOUR local terminal):
```bash
scp -i your-key.pem -r ./mini-erp ubuntu@YOUR_EC2_PUBLIC_IP:~/
```

**Option B: Git clone** (if you push to a repo first):
```bash
git clone https://github.com/YOUR_USER/mini-erp.git
cd mini-erp
```

**Option C: Create files directly** — paste each file from this package.

---

## Step 4 — Configure Environment

```bash
cd ~/mini-erp

# Create .env file
cat > .env << 'EOF'
PORT=3000
JWT_SECRET=$(openssl rand -hex 32)
NODE_ENV=production
EOF

# Verify
cat .env
```

> **Important:** The JWT_SECRET should be a long random string. The command
> above auto-generates one.

---

## Step 5 — Build & Launch

```bash
# Build the Docker image and start the container
docker compose up -d --build

# Check it's running
docker compose ps
docker compose logs -f app
```

You should see:
```
╔══════════════════════════════════════════════╗
║          Mini ERP - POC Server               ║
║  Running on http://0.0.0.0:3000             ║
╚══════════════════════════════════════════════╝
```

---

## Step 6 — Test Access

Open in your browser:
```
http://YOUR_EC2_PUBLIC_IP:3000
```

You should see the Mini ERP login/register page.

> **Security Group check:** Make sure your EC2 Security Group allows
> inbound TCP on port 3000 (or 80/443 if using nginx).

---

## Step 7 — (Optional) Add a Domain & SSL

### 7a. Point your domain to the EC2 IP
In your DNS provider, create an **A record**:
```
Type: A
Name: erp (or @ for root)
Value: YOUR_EC2_ELASTIC_IP
TTL: 300
```

### 7b. Update nginx.conf
```bash
# Replace YOUR_DOMAIN.com with your actual domain
sed -i 's/YOUR_DOMAIN.com/erp.yourdomain.com/g' nginx.conf
```

### 7c. Uncomment nginx in docker-compose.yml
Edit `docker-compose.yml` and uncomment the nginx service block.

### 7d. Get SSL certificate with Certbot
```bash
# Create certbot directories
mkdir -p certbot/conf certbot/www

# First, start with just HTTP (comment out the SSL server block in nginx.conf temporarily)
# Or use standalone certbot:
docker run --rm -p 80:80 -v $(pwd)/certbot/conf:/etc/letsencrypt \
  certbot/certbot certonly --standalone -d erp.yourdomain.com

# Then restart everything
docker compose up -d --build
```

### 7e. Auto-renew SSL
```bash
# Add to crontab
(crontab -l 2>/dev/null; echo "0 3 * * * cd ~/mini-erp && docker run --rm -v $(pwd)/certbot/conf:/etc/letsencrypt -v $(pwd)/certbot/www:/var/www/certbot certbot/certbot renew --quiet && docker compose restart nginx") | crontab -
```

---

## Step 8 — Using Your Mini ERP

### First-time setup:
1. Open the app in your browser
2. Click **Register** — enter your email and password
3. **Upload an invoice** (PDF) — the system will scan it and extract company info
4. Review and adjust the extracted data
5. Choose your industry and fiscal year
6. Click **Launch My ERP** 🚀

### Day-to-day operations:
| Task | How |
|------|-----|
| Add customers | Sidebar → Customers → + New Customer |
| Add products | Sidebar → Products → + New Product |
| Create sales order | Sidebar → Sales Orders → + New Sales Order → select customer & add line items |
| Create purchase order | Sidebar → Purchase Orders → + New Purchase Order |
| Invoice a customer | Sidebar → Invoices → + New Invoice → Customer tab |
| Post vendor invoice | Sidebar → Invoices → + New Invoice → Vendor tab |
| View receivables | Sidebar → Reports → Accounts Receivable |
| View payables | Sidebar → Reports → Accounts Payable |
| Trial balance | Sidebar → Reports → Trial Balance |
| Balance sheet | Sidebar → Reports → Balance Sheet |
| See journal entries | Sidebar → Journal Entries (auto-posted from invoices) |

---

## Operations & Maintenance

### View logs
```bash
docker compose logs -f app
```

### Restart the app
```bash
docker compose restart app
```

### Rebuild after code changes
```bash
docker compose up -d --build
```

### Backup the database
```bash
# SQLite DB is in a Docker volume
docker compose exec app cp /app/data/mini-erp.db /app/data/backup-$(date +%Y%m%d).db

# Copy to host
docker cp mini-erp-app:/app/data/mini-erp.db ./backup-$(date +%Y%m%d).db
```

### Stop everything
```bash
docker compose down        # Stop containers (data preserved in volumes)
docker compose down -v     # Stop and DELETE all data (careful!)
```

---

## Troubleshooting

| Issue | Solution |
|-------|----------|
| Can't access port 3000 | Check EC2 Security Group — add inbound rule for TCP 3000 |
| "Cannot find module" error | Run `docker compose build --no-cache` |
| PDF upload fails | Check file size < 10MB, format is PDF/PNG/JPG |
| Database locked errors | This is normal under high concurrency with SQLite — for production, migrate to PostgreSQL |
| Container keeps restarting | Check logs: `docker compose logs app` |

---

## Project Structure

```
mini-erp/
├── server/
│   ├── index.js              ← Express server entry point
│   ├── db.js                 ← SQLite database & schema
│   ├── auth.js               ← JWT authentication
│   ├── routes/
│   │   ├── auth.js           ← Register, login, /me
│   │   ├── onboarding.js     ← Invoice upload, setup wizard
│   │   ├── master-data.js    ← Customers, suppliers, products, GL
│   │   ├── sales-orders.js   ← Sales order CRUD
│   │   ├── purchase-orders.js← Purchase order CRUD
│   │   └── accounting.js     ← Invoices, journal entries, reports
│   └── services/
│       └── invoice-scanner.js← PDF text extraction & parsing
├── public/
│   └── index.html            ← Full React SPA (single file)
├── Dockerfile
├── docker-compose.yml
├── nginx.conf
├── .env.example
└── DEPLOY.md                 ← This file
```

---

## Next Steps (Beyond POC)

- **Database:** Migrate from SQLite → PostgreSQL (RDS) for multi-user concurrency
- **Auth:** Add email verification via AWS SES, password reset flow
- **OCR:** Replace pdf-parse with AWS Textract for better invoice scanning
- **PDF generation:** Add outbound invoice PDF generation (e.g., with puppeteer or pdfkit)
- **File storage:** Move uploads from local disk to S3
- **Monitoring:** Add CloudWatch alarms, health check endpoint
- **CI/CD:** GitHub Actions → ECR → ECS Fargate
- **Multi-user:** Add user invitations and role-based permissions per tenant
