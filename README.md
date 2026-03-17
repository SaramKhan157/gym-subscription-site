# Gym Subscription Site (MongoDB)

A simple gym membership signup flow using Stripe Checkout and MongoDB.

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

## Stripe CLI (Local Webhook Testing)
1. Install Stripe CLI:
   ```bash
   brew install stripe/stripe-cli/stripe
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

## Admin Roles
- `owner`: full access, including admin user management
- `editor`: content, blog, and contact access (no admin user management)
- `blog`: blog + media only
- `content`: homepage content + media only

## DB Check
```bash
npm run db:check
```
