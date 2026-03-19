# Gym Subscription Site (MongoDB)

A gym membership and admin portal built with Express, Stripe Checkout, and MongoDB.

## Setup
1. Install dependencies:
   ```bash
   npm install
   ```
2. Configure environment variables in `.env`.
3. Start MongoDB locally (or point `MONGODB_URI` to your hosted instance).
4. Run the server:
   ```bash
   npm start
   ```

Visit `http://localhost:3000`.

## Run Locally On macOS
```bash
cd /Users/saramrathore/gym-subscription-site
cp .env.example .env
npm install
npm run db:start
npm start
```

Open:
```text
http://localhost:3000
```

Stop local MongoDB started by the project:
```bash
npm run db:stop
```

If you prefer Docker for MongoDB on macOS:
```bash
docker compose up -d
npm start
```

## Run Locally On Windows (PowerShell)
```powershell
cd C:\path\to\gym-subscription-site
Copy-Item .env.example .env
npm install
docker compose up -d
npm start
```

Open:
```text
http://localhost:3000
```

Stop Docker MongoDB:
```powershell
docker compose down
```

If MongoDB is installed as a Windows service instead of Docker:
```powershell
net start MongoDB
npm start
```

## Quick Commands
macOS / Linux:
```bash
npm start
npm run db:check
npm run deploy:check
```

Windows PowerShell:
```powershell
npm start
npm run db:check
npm run deploy:check
```

## Deployment Cost Guide
Typical costs for this stack, as of March 18, 2026:

### Core hosting
- Render `Starter` web service: about `$7/month`
- Render persistent disk: about `$0.25/GB/month`
- MongoDB Atlas `M2`: about `$9/month`
- MongoDB Atlas `M5`: about `$25/month`
- MongoDB Atlas `Dedicated` starts around `$56.94/month`

### Domain examples
- `.com`: about `$11.28` first year, about `$18.48` renewal
- `.uk`: about `$6.98` first year, about `$9.98` renewal
- `.co.uk`: about `$5.18` first year, about `$9.98` renewal

### Payment fees
- Stripe UK standard cards: `1.5% + 20p` per successful payment

### Realistic total
- Lean launch: about `$19.50 to $39.50/month` plus domain and Stripe fees
- Stronger production setup: about `$66.44+/month` plus domain and Stripe fees

Suggested providers:
- App hosting: Render
- Database: MongoDB Atlas
- Domain: Namecheap or Cloudflare Registrar
- Payments: Stripe

## Production Readiness Check
Run this before deploying:

```bash
npm run deploy:check
```

It validates:
- production-safe `PUBLIC_BASE_URL`
- persistent MongoDB connectivity
- admin account availability
- Stripe live/webhook configuration
- durable upload storage settings
- email notification configuration

The app also exposes:
- `/health` for a general environment/health summary
- `/ready` for a strict production-readiness check

`/ready` returns:
- `200` when production blockers are cleared
- `503` when deployment blockers still exist

## MongoDB with Docker
```bash
docker compose up -d
```

## Stripe Webhook
Set your Stripe webhook endpoint to:
```
POST http://localhost:3000/webhook
```
Use the signing secret from Stripe in `STRIPE_WEBHOOK_SECRET`.

For production, use your live HTTPS domain instead of localhost.

Required live webhook events:
- `checkout.session.completed`
- `invoice.paid`
- `invoice.payment_failed`
- `customer.subscription.updated`
- `customer.subscription.deleted`

## Stripe CLI (Local Webhook Testing)
1. Install Stripe CLI:
   macOS:
   ```bash
   brew install stripe/stripe-cli/stripe
   ```
   Windows with Scoop:
   ```powershell
   scoop bucket add stripe https://github.com/stripe/scoop-stripe-cli.git
   scoop install stripe
   ```
2. Login:
   ```bash
   stripe login
   ```
3. Forward webhooks to your local server:
   ```bash
   stripe listen --forward-to http://localhost:3000/webhook
   ```
4. Use the displayed `whsec_...` value for `STRIPE_WEBHOOK_SECRET`.

## Contact Form Email (Gmail)
Set these variables to enable emails via Gmail:
- `GMAIL_USER`
- `GMAIL_APP_PASSWORD` (use a Google App Password for your Gmail account)
- `CONTACT_EMAIL_FROM`
- `CONTACT_EMAIL_TO`

## Admin Access
Set admin credentials in `.env`:
- `ADMIN_EMAIL`
- `ADMIN_PASSWORD` (or use `ADMIN_PASSWORD_HASH` instead)

Admin login: `http://localhost:3000/admin/login`

The admin dashboard lets you edit homepage content, manage blog posts, and view contact messages.
The admin dashboard now provides a field-based editor and supports image uploads.

Uploaded images are stored in `public/uploads` and served from `/uploads/...`.
Blog content uses a built-in rich-text editor (HTML is stored).
Media library: `http://localhost:3000/admin/media`
Media assets support folders and tags.

## Upload Storage For Production
This app now supports a custom upload path with:
- `UPLOAD_DIR`
- `UPLOAD_PERSISTENT=1`

For production, mount uploads to durable storage and point `UPLOAD_DIR` there. If uploads are not marked persistent, `npm run deploy:check` will fail.

## Admin Roles
- `owner`: full access, including admin user management
- `editor`: content, blog, and contact access (no admin user management)
- `blog`: blog + media only
- `content`: homepage content + media only

## DB Check
```bash
npm run db:check
```

## Suggested Production Environment
```env
NODE_ENV=production
TRUST_PROXY=1
PUBLIC_BASE_URL=https://your-domain.com
MONGODB_URI=mongodb+srv://USERNAME:PASSWORD@YOUR-CLUSTER.mongodb.net/gym_subscriptions?retryWrites=true&w=majority
SESSION_SECRET=replace_with_a_long_random_secret
UPLOAD_DIR=/absolute/path/to/persistent/uploads
UPLOAD_PERSISTENT=1
ADMIN_EMAIL=admin@your-domain.com
ADMIN_PASSWORD_HASH=$2a$12$replace_with_bcrypt_hash
STRIPE_SECRET_KEY=sk_live_...
STRIPE_PRICE_ID=price_...
STRIPE_WEBHOOK_SECRET=whsec_...
STRIPE_PRICE_TEXT=GBP 29/month
GMAIL_USER=
GMAIL_APP_PASSWORD=
CONTACT_EMAIL_FROM=
CONTACT_EMAIL_TO=
```

## Remaining Steps To Be Production Ready
If `npm run deploy:check` fails, finish these steps:

1. Move MongoDB off localhost
   - Create a production MongoDB Atlas cluster
   - Replace `MONGODB_URI` with the Atlas connection string

2. Set your real public domain
   - Buy a domain such as `.com`, `.uk`, or `.co.uk`
   - Set `PUBLIC_BASE_URL=https://your-domain.com`

3. Switch Stripe from test mode to live mode
   - Replace `STRIPE_SECRET_KEY` with `sk_live_...`
   - Replace `STRIPE_PRICE_ID` with your live `price_...`

4. Add the live Stripe webhook signing secret
   - In Stripe, create the production webhook endpoint:
     - `https://your-domain.com/webhook`
   - Copy the real `whsec_...` secret into `STRIPE_WEBHOOK_SECRET`

5. Use persistent upload storage
   - Mount durable storage on your host
   - Set `UPLOAD_DIR` to that path
   - Set `UPLOAD_PERSISTENT=1`

6. Configure admin access safely
   - Use `ADMIN_PASSWORD_HASH`
   - Do not keep `ADMIN_PASSWORD` in production

7. Configure support email notifications if needed
   - Fill in `GMAIL_USER`
   - Fill in `GMAIL_APP_PASSWORD`
   - Fill in `CONTACT_EMAIL_FROM`
   - Fill in `CONTACT_EMAIL_TO`

8. Re-run readiness checks
   - `npm run deploy:check`
   - check `https://your-domain.com/ready`

9. Run a final live smoke test
   - homepage
   - signup
   - Stripe checkout
   - success page
   - admin login
   - member login
   - media upload
   - webhook delivery

## Render Deployment Steps
One simple production path is Render + MongoDB Atlas.

1. Push this project to GitHub
2. Create a MongoDB Atlas cluster
3. Create a Render Web Service from the repository
4. On Render, use:
   - Build Command: `npm install`
   - Start Command: `npm start`
5. Add all production env vars from the section above
6. Add a persistent disk and point `UPLOAD_DIR` to it
7. Deploy the service
8. Add your custom domain in Render
9. Point DNS from your domain registrar to Render
10. Create the live Stripe webhook using the final domain
11. Re-run `npm run deploy:check`

## Helpful Links
- Render pricing: [https://render.com/pricing/](https://render.com/pricing/)
- Render persistent disks: [https://render.com/docs/disks](https://render.com/docs/disks)
- Render outbound bandwidth: [https://render.com/docs/outbound-bandwidth](https://render.com/docs/outbound-bandwidth)
- MongoDB Atlas pricing: [https://www.mongodb.com/pricing](https://www.mongodb.com/pricing)
- MongoDB Atlas connection guide: [https://www.mongodb.com/docs/atlas/driver-connection/](https://www.mongodb.com/docs/atlas/driver-connection/)
- Stripe UK pricing: [https://stripe.com/gb/pricing](https://stripe.com/gb/pricing)
- Stripe webhooks: [https://docs.stripe.com/workbench/webhooks](https://docs.stripe.com/workbench/webhooks)
- Namecheap domains: [https://www.namecheap.com/domains/](https://www.namecheap.com/domains/)
- Cloudflare Registrar: [https://blog.cloudflare.com/cloudflare-registrar/](https://blog.cloudflare.com/cloudflare-registrar/)
