require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const stripeSecretKey = process.env.STRIPE_SECRET_KEY || '';
const stripe = stripeSecretKey ? require('stripe')(stripeSecretKey) : null;
const session = require('express-session');
const MongoStore = require('connect-mongo');
const bcrypt = require('bcryptjs');
const nodemailer = require('nodemailer');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

let Member = require('./models/Member');
let WebhookLog = require('./models/WebhookLog');
let ContactMessage = require('./models/ContactMessage');
let BlogPost = require('./models/BlogPost');
let SiteContent = require('./models/SiteContent');
let AdminUser = require('./models/AdminUser');
let MediaAsset = require('./models/MediaAsset');
let PageView = require('./models/PageView');

const app = express();
const siteBrand = 'Ironline Athletics';
const siteOwner = 'Saram Khan';
const isProduction = process.env.NODE_ENV === 'production';
const configuredUploadDir = String(process.env.UPLOAD_DIR || '').trim();
const uploadDir = path.resolve(configuredUploadDir || path.join(__dirname, 'public', 'uploads'));
const uploadPersistent = process.env.UPLOAD_PERSISTENT === '1';

if (isProduction || process.env.TRUST_PROXY === '1') {
  app.set('trust proxy', 1);
}

app.locals.siteBrand = siteBrand;
app.locals.siteOwner = siteOwner;
app.locals.siteOwnershipLine = `Owned and created by ${siteOwner}`;

let dbMode = 'mongo';

const memoryDb = {
  members: [],
  webhookLogs: [],
  contactMessages: [],
  blogPosts: [],
  siteContents: [],
  adminUsers: [],
  mediaAssets: [],
  pageViews: [],
};

let memoryIdCounter = 1;

const nextId = () => `mem_${memoryIdCounter++}`;

const clone = (value) => JSON.parse(JSON.stringify(value));

const isLikelyPlaceholder = (value = '') => /^(your_|change_me|example)/i.test(String(value).trim());
const isStripeSecretConfigured = () =>
  Boolean(stripe && /^sk_(test|live)_/i.test(String(stripeSecretKey || '').trim()) && !isLikelyPlaceholder(stripeSecretKey));
const isLiveStripeSecretConfigured = () =>
  Boolean(stripe && /^sk_live_/i.test(String(stripeSecretKey || '').trim()) && !isLikelyPlaceholder(stripeSecretKey));
const isStripeWebhookConfigured = () =>
  Boolean(/^whsec_/i.test(String(process.env.STRIPE_WEBHOOK_SECRET || '').trim()) && !isLikelyPlaceholder(process.env.STRIPE_WEBHOOK_SECRET));
const isStripePriceConfigured = (value) =>
  Boolean(/^price_/i.test(String(value || '').trim()) && !isLikelyPlaceholder(value));
const isEmailValid = (value = '') => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value).trim());
const sanitizeText = (value, maxLength = 5000) =>
  String(value || '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
const sanitizeEmail = (value) => sanitizeText(value, 320).toLowerCase();
const getPasswordValidationError = (value) => {
  const password = String(value || '');
  if (password.length < 10) return 'Password must be at least 10 characters long.';
  if (!/[a-z]/i.test(password) || !/\d/.test(password)) {
    return 'Password must include both letters and numbers.';
  }
  return '';
};
const normalizeLocalMongoUri = (value = '') => {
  try {
    const uri = new URL(value);
    if (uri.hostname === 'localhost') {
      uri.hostname = '127.0.0.1';
    }
    return uri.toString();
  } catch (err) {
    return value;
  }
};
const getMongoUriCandidates = (value = '') => {
  const trimmed = String(value || '').trim();
  if (!trimmed) return [];
  const normalized = normalizeLocalMongoUri(trimmed);
  return [...new Set([normalized, trimmed].filter(Boolean))];
};
const createCsrfToken = () => crypto.randomBytes(24).toString('hex');

app.disable('x-powered-by');

const matchesFilter = (doc, filter = {}) =>
  Object.entries(filter).every(([key, expected]) => {
    if (expected && typeof expected === 'object' && !Array.isArray(expected)) {
      return false;
    }
    const actual = doc[key];
    if (Array.isArray(actual)) {
      return actual.includes(expected);
    }
    return actual === expected;
  });

const wrapDoc = (doc) => {
  if (!doc) return null;
  if (!doc._id) doc._id = nextId();
  doc.toObject = () => clone(doc);
  return doc;
};

const createQuery = (items, single = false) => {
  let current = single ? (items ? wrapDoc(items) : null) : items.map((item) => wrapDoc(item));
  return {
    sort(spec = {}) {
      if (!Array.isArray(current)) return this;
      const [[field, direction]] = Object.entries(spec);
      current = [...current].sort((a, b) => {
        const av = a && a[field] ? new Date(a[field]).getTime() || a[field] : a && a[field];
        const bv = b && b[field] ? new Date(b[field]).getTime() || b[field] : b && b[field];
        if (av === bv) return 0;
        return av > bv ? direction : -direction;
      });
      return this;
    },
    limit(count) {
      if (!Array.isArray(current)) return this;
      const size = Number(count);
      if (!Number.isFinite(size) || size < 0) return this;
      current = current.slice(0, size);
      return this;
    },
    lean() {
      return Promise.resolve(clone(current));
    },
    then(resolve, reject) {
      return Promise.resolve(current).then(resolve, reject);
    },
    catch(reject) {
      return Promise.resolve(current).catch(reject);
    },
  };
};

const applyUpdate = (doc, update = {}) => {
  const next = update.$set ? { ...doc, ...update.$set } : { ...doc, ...update };
  if (!next._id) next._id = doc && doc._id ? doc._id : nextId();
  return wrapDoc(next);
};

const makeCollectionModel = (key, { unique = [] } = {}) => {
  const collection = memoryDb[key];
  return {
    findOne(filter = {}) {
      const doc = collection.find((item) => matchesFilter(item, filter)) || null;
      return createQuery(doc, true);
    },
    find(filter = {}) {
      const docs = collection.filter((item) => matchesFilter(item, filter));
      return createQuery(docs, false);
    },
    findById(id) {
      const doc = collection.find((item) => item._id && item._id.toString() === id.toString()) || null;
      return createQuery(doc, true);
    },
    countDocuments(filter = {}) {
      return Promise.resolve(collection.filter((item) => matchesFilter(item, filter)).length);
    },
    distinct(field) {
      return Promise.resolve([...new Set(collection.map((item) => item[field]).filter(Boolean))]);
    },
    async create(doc) {
      const prepared = wrapDoc({ ...doc, _id: doc._id || nextId() });
      for (const field of unique) {
        if (prepared[field] && collection.some((item) => item[field] === prepared[field])) {
          const err = new Error(`Duplicate value for ${field}`);
          err.code = 11000;
          throw err;
        }
      }
      collection.push(prepared);
      return wrapDoc(prepared);
    },
    async insertMany(docs) {
      const inserted = [];
      for (const doc of docs) {
        inserted.push(await this.create(doc));
      }
      return inserted;
    },
    async updateOne(filter = {}, update = {}, options = {}) {
      const index = collection.findIndex((item) => matchesFilter(item, filter));
      if (index >= 0) {
        const candidate = applyUpdate(collection[index], update);
        for (const field of unique) {
          if (
            candidate[field] &&
            collection.some((item, itemIndex) => itemIndex !== index && item[field] === candidate[field])
          ) {
            const err = new Error(`Duplicate value for ${field}`);
            err.code = 11000;
            throw err;
          }
        }
        collection[index] = candidate;
        return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
      }
      if (options.upsert) {
        const base = update.$set ? { ...filter, ...update.$set } : { ...filter, ...update };
        await this.create(base);
        return { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
      }
      return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
    },
    async deleteOne(filter = {}) {
      const index = collection.findIndex((item) => matchesFilter(item, filter));
      if (index >= 0) {
        collection.splice(index, 1);
        return { acknowledged: true, deletedCount: 1 };
      }
      return { acknowledged: true, deletedCount: 0 };
    },
  };
};

const useMemoryModels = () => {
  dbMode = 'memory';
  Member = makeCollectionModel('members', { unique: ['email'] });
  WebhookLog = makeCollectionModel('webhookLogs', { unique: ['eventId'] });
  ContactMessage = makeCollectionModel('contactMessages');
  BlogPost = makeCollectionModel('blogPosts', { unique: ['slug'] });
  SiteContent = makeCollectionModel('siteContents');
  AdminUser = makeCollectionModel('adminUsers', { unique: ['email'] });
  MediaAsset = makeCollectionModel('mediaAssets', { unique: ['filename'] });
  PageView = makeCollectionModel('pageViews');
};

fs.mkdirSync(uploadDir, { recursive: true });

const storage = multer.diskStorage({
  destination: uploadDir,
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname) || '';
    const safe = file.fieldname.replace(/[^a-z0-9_-]/gi, '');
    cb(null, `${Date.now()}-${safe}${ext}`);
  },
});
const upload = multer({
  storage,
  limits: {
    fileSize: 5 * 1024 * 1024,
    files: 20,
  },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (file.mimetype && file.mimetype.startsWith('image/') && ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg'].includes(ext)) {
      cb(null, true);
    } else {
      cb(new Error('Only image uploads are allowed.'));
    }
  },
});

const gmailUser = process.env.GMAIL_USER;
const gmailPass = process.env.GMAIL_APP_PASSWORD;
const mailer =
  gmailUser && gmailPass
    ? nodemailer.createTransport({
        service: 'gmail',
        auth: { user: gmailUser, pass: gmailPass },
      })
    : null;

const sendEmailIfConfigured = async ({ to, subject, text, replyTo }) => {
  if (!mailer || !to) return false;

  try {
    await mailer.sendMail({
      to,
      from: process.env.CONTACT_EMAIL_FROM || gmailUser,
      replyTo: replyTo || undefined,
      subject,
      text,
    });
    return true;
  } catch (err) {
    console.warn('Email delivery failed:', err.message);
    return false;
  }
};

const notifySupportTeam = async ({ name, email, message, source }) => {
  await sendEmailIfConfigured({
    to: process.env.CONTACT_EMAIL_TO,
    replyTo: email,
    subject: `New ${source} message from ${name}`,
    text: `Source: ${source}\nName: ${name}\nEmail: ${email}\n\n${message}`,
  });
};

const notifyMemberSupportReply = async ({ name, email, message }) => {
  await sendEmailIfConfigured({
    to: email,
    replyTo: process.env.CONTACT_EMAIL_TO || process.env.CONTACT_EMAIL_FROM || gmailUser,
    subject: 'New reply from Ironline Athletics',
    text: `Hi ${name || 'there'},\n\nThe Ironline team sent you a new message:\n\n${message}\n\nYou can also log in to your account to continue the conversation.`,
  });
};

const buildContentSecurityPolicy = (nonce) =>
  [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}'`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: https: blob:",
    "connect-src 'self'",
    "frame-src 'self' https://www.google.com https://maps.google.com https://www.youtube.com https://player.vimeo.com",
    "media-src 'self' https: blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    "form-action 'self' https://checkout.stripe.com",
  ].join('; ');

app.use((req, res, next) => {
  const nonce = crypto.randomBytes(16).toString('base64');
  res.locals.cspNonce = nonce;
  res.setHeader('Content-Security-Policy', buildContentSecurityPolicy(nonce));
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (isProduction) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

app.post('/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  if (!isStripeSecretConfigured() || !isStripeWebhookConfigured()) {
    return res.status(503).send('Stripe webhook is not configured.');
  }

  const sig = req.headers['stripe-signature'];
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

  if (!webhookSecret) {
    return res.status(500).send('Webhook secret not configured.');
  }

  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, sig, webhookSecret);
  } catch (err) {
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  const logWebhook = async (status, errorMessage) => {
    await WebhookLog.updateOne(
      { eventId: event.id },
      {
        eventId: event.id,
        eventType: event.type,
        status,
        payload: event,
        errorMessage: errorMessage || null,
      },
      { upsert: true }
    );
  };

  const mapStripeSubscriptionStatus = (status) => {
    const normalized = String(status || '').toLowerCase();
    if (['active', 'trialing'].includes(normalized)) return 'active';
    if (['past_due', 'unpaid', 'incomplete'].includes(normalized)) return 'past_due';
    if (['canceled', 'incomplete_expired'].includes(normalized)) return 'canceled';
    return normalized || 'pending';
  };

  await logWebhook('received', null);

  const updateStatus = async ({ email, customerId, subscriptionId, status }) => {
    const filter = email
      ? { email: email.toLowerCase() }
      : customerId
        ? { stripeCustomerId: customerId }
        : null;

    if (!filter) return;

    await Member.updateOne(
      filter,
      {
        $set: {
          status,
          subscriptionId: subscriptionId || undefined,
          stripeCustomerId: customerId || undefined,
        },
      },
      { upsert: false }
    );
  };

  try {
    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object;
        const email = session.customer_details && session.customer_details.email;
        const name = session.customer_details && session.customer_details.name;
        const customerId = session.customer;
        const subscriptionId = session.subscription;

        if (email) {
          await Member.updateOne(
            { email: email.toLowerCase() },
            {
              $set: {
                name: name || 'Member',
                email: email.toLowerCase(),
                stripeCustomerId: customerId,
                subscriptionId,
                status: 'active',
              },
            },
            { upsert: false }
          );
        }
        break;
      }
      case 'invoice.payment_failed': {
        const invoice = event.data.object;
        await updateStatus({
          email: invoice.customer_email,
          customerId: invoice.customer,
          subscriptionId: invoice.subscription,
          status: 'past_due',
        });
        break;
      }
      case 'invoice.paid': {
        const invoice = event.data.object;
        await updateStatus({
          email: invoice.customer_email,
          customerId: invoice.customer,
          subscriptionId: invoice.subscription,
          status: 'active',
        });
        break;
      }
      case 'customer.subscription.updated': {
        const subscription = event.data.object;
        await updateStatus({
          customerId: subscription.customer,
          subscriptionId: subscription.id,
          status: mapStripeSubscriptionStatus(subscription.status),
        });
        break;
      }
      case 'customer.subscription.deleted': {
        const subscription = event.data.object;
        await updateStatus({
          customerId: subscription.customer,
          subscriptionId: subscription.id,
          status: 'canceled',
        });
        break;
      }
      default:
        break;
    }

    await logWebhook('processed', null);
    return res.json({ received: true });
  } catch (err) {
    await logWebhook('error', err.message);
    return res.status(500).send('Webhook processing error.');
  }
});

app.use('/uploads', express.static(uploadDir));
app.use(express.static('public'));
app.use(express.urlencoded({ extended: true, limit: '100kb' }));
app.use(express.json({ limit: '100kb' }));
app.set('view engine', 'ejs');

const configuredSessionSecret = (process.env.SESSION_SECRET || '').trim();
const sessionSecret =
  configuredSessionSecret && configuredSessionSecret.length >= 32 && !isLikelyPlaceholder(configuredSessionSecret)
    ? configuredSessionSecret
    : crypto.randomBytes(32).toString('hex');
let sessionMiddleware = buildSessionMiddleware();

if (!configuredSessionSecret || configuredSessionSecret.length < 32 || isLikelyPlaceholder(configuredSessionSecret)) {
  console.warn('SESSION_SECRET is missing or too weak. Using an ephemeral session secret until .env is updated.');
}

app.use((req, res, next) => sessionMiddleware(req, res, next));

app.use((req, res, next) => {
  req.session.csrfToken = req.session.csrfToken || createCsrfToken();
  res.locals.csrfToken = req.session.csrfToken;
  res.locals.currentYear = new Date().getFullYear();
  next();
});

const rateLimitBuckets = new Map();

const createRateLimiter = ({ key, windowMs, max }) => (req, res, next) => {
  const ip = getClientIp(req) || 'unknown';
  const bucketKey = `${key}:${ip}`;
  const now = Date.now();
  const cutoff = now - windowMs;
  const recent = (rateLimitBuckets.get(bucketKey) || []).filter((timestamp) => timestamp > cutoff);

  if (recent.length >= max) {
    res.setHeader('Retry-After', Math.ceil(windowMs / 1000));
    return res.status(429).send('Too many requests. Please wait a moment and try again.');
  }

  recent.push(now);
  rateLimitBuckets.set(bucketKey, recent);

  if (rateLimitBuckets.size > 5000) {
    for (const [storedKey, timestamps] of rateLimitBuckets.entries()) {
      const stillRecent = timestamps.filter((timestamp) => timestamp > cutoff);
      if (stillRecent.length) {
        rateLimitBuckets.set(storedKey, stillRecent);
      } else {
        rateLimitBuckets.delete(storedKey);
      }
    }
  }

  next();
};

app.use((req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req.path === '/webhook') {
    return next();
  }

  const headerToken = req.get('x-csrf-token');
  const bodyToken = req.body && typeof req.body === 'object' ? req.body._csrf : '';
  const submittedToken = headerToken || bodyToken;

  if (!submittedToken || submittedToken !== req.session.csrfToken) {
    return res.status(403).send('Security check failed. Please refresh the page and try again.');
  }

  next();
});

app.use((req, res, next) => {
  if (req.session.admin || req.session.memberId) {
    res.setHeader('Cache-Control', 'no-store');
  }
  next();
});

app.use((req, res, next) => {
  console.log(`${new Date().toISOString()} ${req.method} ${req.url}`);
  next();
});

const normalizePath = (pathname) => {
  if (!pathname || pathname === '/') return '/';
  return pathname.replace(/\/+$/, '') || '/';
};

const getClientIp = (req) => {
  const forwarded = req.headers['x-forwarded-for'];
  const raw = Array.isArray(forwarded) ? forwarded[0] : (forwarded || req.ip || req.socket.remoteAddress || '');
  return raw.split(',')[0].trim();
};

const detectDeviceType = (userAgent) => {
  const agent = (userAgent || '').toLowerCase();
  if (!agent) return 'desktop';
  if (/(bot|crawl|spider|slurp|preview)/.test(agent)) return 'bot';
  if (/(ipad|tablet|kindle)/.test(agent)) return 'tablet';
  if (/(mobile|iphone|android)/.test(agent)) return 'mobile';
  return 'desktop';
};

const inferPageType = (pathname) => {
  if (pathname === '/') return 'home';
  if (pathname === '/signup') return 'signup';
  if (pathname === '/login') return 'login';
  if (pathname === '/account') return 'account';
  if (pathname === '/blog') return 'blog';
  if (pathname.startsWith('/blog/')) return 'blog-detail';
  if (pathname === '/success') return 'success';
  if (pathname === '/cancel') return 'cancel';
  return 'page';
};

const getReferrerHost = (referrer) => {
  if (!referrer) return 'Direct';
  try {
    return new URL(referrer).hostname || 'Direct';
  } catch (err) {
    return 'Direct';
  }
};

const buildVisitorId = (req) => {
  const source = `${getClientIp(req)}|${req.headers['user-agent'] || ''}`;
  return crypto.createHash('sha256').update(source).digest('hex').slice(0, 16);
};

const isTrackableRequest = (req) => {
  if (req.method !== 'GET') return false;
  const pathname = normalizePath(req.path || req.url || '/');
  if (
    pathname.startsWith('/admin') ||
    pathname.startsWith('/api') ||
    pathname === '/health' ||
    pathname === '/ready' ||
    pathname === '/webhook' ||
    pathname.startsWith('/uploads')
  ) {
    return false;
  }
  if (/\.[a-z0-9]+$/i.test(pathname)) return false;
  const accept = req.headers.accept || '';
  return accept.includes('text/html') || accept.includes('*/*');
};

const recordPageView = async (req) => {
  const pathname = normalizePath(req.path || req.url || '/');
  const now = new Date();
  await PageView.create({
    path: pathname,
    pageType: inferPageType(pathname),
    referrer: req.get('referer') || '',
    referrerHost: getReferrerHost(req.get('referer') || ''),
    visitorId: buildVisitorId(req),
    deviceType: detectDeviceType(req.get('user-agent') || ''),
    userAgent: req.get('user-agent') || '',
    createdAt: now,
    updatedAt: now,
  });
};

app.use((req, res, next) => {
  if (!isTrackableRequest(req)) {
    return next();
  }

  res.on('finish', () => {
    if (![200, 304].includes(res.statusCode)) return;
    recordPageView(req).catch((err) => {
      console.warn('Analytics tracking failed:', err.message);
    });
  });

  next();
});

const fallbackChatbotContent = {
  classes: { items: ['HIIT Circuit', 'Strength Lab', 'Power Yoga', 'Mobility Reset'] },
  trainers: {
    items: [
      { name: 'Camila Reyes', role: 'Strength & conditioning coach' },
      { name: 'Jordan Pike', role: 'Mobility & recovery specialist' },
      { name: 'Riley Chen', role: 'Performance & endurance coach' },
    ],
  },
  pricing: {
    tiers: [
      { name: 'Essential', price: 'GBP 29', period: '/mo' },
      { name: 'Performance', price: 'GBP 49', period: '/mo' },
      { name: 'Elite', price: 'GBP 79', period: '/mo' },
    ],
  },
  faq: {
    items: [
      { question: 'Can I cancel anytime?', answer: 'Yes. Memberships are month-to-month with no hidden fees.' },
      { question: 'Do you offer a free trial?', answer: 'We offer a 3-day guest pass at the front desk.' },
      { question: "What if I'm new to training?", answer: 'We start you with a personalized onboarding session to set goals safely.' },
    ],
  },
  contact: {
    addressLine1: '210 Forge Street, Suite 4B',
    addressLine2: 'Mon-Fri: 5am-10pm',
    hours: 'Sat-Sun: 7am-8pm',
    email: 'hello@ironline.com',
  },
};

const getChatbotContent = async () => {
  try {
    const content = await SiteContent.findOne().lean();
    return content || fallbackChatbotContent;
  } catch (err) {
    return fallbackChatbotContent;
  }
};

const formatCurrencyFromPence = (value) =>
  new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' }).format((value || 0) / 100);

const parsePriceToPence = (value) => {
  const numeric = parseFloat(String(value || '').replace(/[^0-9.]/g, ''));
  return Number.isFinite(numeric) ? Math.round(numeric * 100) : 0;
};

const getPricingTiers = (content) =>
  (((content || {}).pricing || {}).tiers || []).filter((tier) => tier && tier.name);

const normalizePriceSignature = (value) =>
  String(value || '')
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace('/month', '/mo');

const getDefaultTierIndex = (content) => {
  const tiers = getPricingTiers(content);
  if (!tiers.length) return -1;

  const envPriceText = normalizePriceSignature(process.env.STRIPE_PRICE_TEXT || '');
  const featuredWithStripe = tiers.findIndex((tier) => tier.featured && tier.stripePriceId);
  const matchingEnvPrice = envPriceText
    ? tiers.findIndex((tier) => normalizePriceSignature(`${tier.price || ''}${tier.period || ''}`) === envPriceText)
    : -1;
  const anyWithStripe = tiers.findIndex((tier) => tier.stripePriceId);
  const featured = tiers.findIndex((tier) => tier.featured);

  return [featuredWithStripe, matchingEnvPrice, anyWithStripe, featured, 0].find((index) => index >= 0);
};

const getDefaultTier = (content) => {
  const tiers = getPricingTiers(content);
  const index = getDefaultTierIndex(content);
  return index >= 0 ? tiers[index] : null;
};

const getDisplayedPriceText = (content) => {
  const tier = getDefaultTier(content);
  if (tier && tier.price) {
    return `${tier.price}${tier.period || ''}`;
  }
  return process.env.STRIPE_PRICE_TEXT || 'GBP 29/month';
};

const formatTier = (tier) => `${tier.name}: ${tier.price}${tier.period || ''}`;

const findFaqAnswer = (faqItems, message) => {
  const lower = message.toLowerCase();
  return faqItems.find((item) => {
    const haystack = `${item.question || ''} ${item.answer || ''}`.toLowerCase();
    return lower.split(/\s+/).some((word) => word.length > 3 && haystack.includes(word));
  });
};

const buildChatbotResponse = async (message) => {
  const text = (message || '').trim();
  const lower = text.toLowerCase();
  const content = await getChatbotContent();
  const pricingTiers = ((content.pricing && content.pricing.tiers) || []).filter((tier) => tier && tier.name);
  const classItems = ((content.classes && content.classes.items) || []).filter(Boolean);
  const trainerItems = ((content.trainers && content.trainers.items) || []).filter((trainer) => trainer && trainer.name);
  const faqItems = ((content.faq && content.faq.items) || []).filter((item) => item && item.question && item.answer);
  const contact = content.contact || {};
  const suggestions = ['Memberships', 'Classes', 'Hours', 'Contact'];

  if (!text) {
    return {
      reply: 'Ask me about memberships, classes, hours, guest passes, cancellations, or how to sign up.',
      suggestions,
    };
  }

  if (/(price|pricing|cost|membership|plan|plans|join fee|monthly)/.test(lower)) {
    const summary = pricingTiers.length
      ? pricingTiers.map(formatTier).join(' | ')
      : 'Memberships currently start from GBP 29/month.';
    return {
      reply: `Our memberships are ${summary}. You can compare the plans on the homepage pricing section, then join from /signup.`,
      suggestions: ['How do I sign up?', 'Can I cancel anytime?', 'Do you offer a free trial?'],
    };
  }

  if (/(class|classes|hiit|yoga|mobility|strength)/.test(lower)) {
    const summary = classItems.length ? classItems.join(', ') : 'HIIT Circuit, Strength Lab, Power Yoga, and Mobility Reset.';
    return {
      reply: `We currently run ${summary}. If you are new, the coaching team can help you choose the best starting point.`,
      suggestions: ['What if I am new?', 'Who are the trainers?', 'Memberships'],
    };
  }

  if (/(trainer|coach|coaches|staff)/.test(lower)) {
    const summary = trainerItems.length
      ? trainerItems.map((trainer) => `${trainer.name} (${trainer.role})`).join(', ')
      : 'our coaching team across strength, mobility, and endurance.';
    return {
      reply: `Our coaches include ${summary}. They support onboarding, classes, and day-to-day training on the floor.`,
      suggestions: ['Classes', 'What if I am new?', 'Contact'],
    };
  }

  if (/(open|opening|hours|time|close|when)/.test(lower)) {
    return {
      reply: `Our current hours are ${contact.addressLine2 || 'Mon-Fri: 5am-10pm'} and ${contact.hours || 'Sat-Sun: 7am-8pm'}.`,
      suggestions: ['Where are you located?', 'Contact', 'Memberships'],
    };
  }

  if (/(where|location|address|find you|located)/.test(lower)) {
    return {
      reply: `You can find us at ${contact.addressLine1 || '210 Forge Street, Suite 4B'}. ${contact.addressLine2 || ''} ${contact.hours || ''}`.trim(),
      suggestions: ['Hours', 'Contact', 'Sign up'],
    };
  }

  if (/(free trial|trial|guest|guest pass|day pass)/.test(lower)) {
    const trialFaq = faqItems.find((item) => /free trial|guest pass/i.test(item.question));
    return {
      reply: trialFaq ? trialFaq.answer : 'We offer a 3-day guest pass at the front desk.',
      suggestions: ['Memberships', 'Contact', 'Where are you located?'],
    };
  }

  if (/(cancel|cancellation|refund|refunded|stop membership)/.test(lower)) {
    const cancelFaq = faqItems.find((item) => /cancel/i.test(item.question));
    return {
      reply: cancelFaq ? cancelFaq.answer : 'Memberships are month-to-month with no hidden fees.',
      suggestions: ['Memberships', 'How do I sign up?', 'Contact'],
    };
  }

  if (/(new|beginner|starting out|first time)/.test(lower)) {
    const beginnerFaq = faqItems.find((item) => /new to training/i.test(item.question));
    return {
      reply: beginnerFaq
        ? beginnerFaq.answer
        : 'We start new members with an onboarding session so you can train safely and confidently from day one.',
      suggestions: ['Classes', 'Memberships', 'Who are the trainers?'],
    };
  }

  if (/(sign up|signup|join|checkout|subscribe)/.test(lower)) {
    return {
      reply: 'To join, head to /signup, create your account, and you will be redirected to secure Stripe checkout to start your membership.',
      suggestions: ['Memberships', 'Can I cancel anytime?', 'Contact'],
    };
  }

  if (/(login|log in|account|password)/.test(lower)) {
    return {
      reply: 'Members can sign in at /login. If you have trouble accessing your account, send us a message through the contact form and we will help.',
      suggestions: ['Contact', 'Sign up', 'Memberships'],
    };
  }

  if (/(contact|email|call|phone|human|person|staff|support|help me)/.test(lower)) {
    return {
      reply: `You can reach the team through the contact form on the homepage or by email at ${contact.email || 'hello@ironline.com'}. If you leave your question and best contact details, someone can follow up directly.`,
      suggestions: ['Hours', 'Where are you located?', 'Memberships'],
    };
  }

  if (/(blog|journal|article|post|news)/.test(lower)) {
    return {
      reply: 'You can browse coaching articles and updates in the Journal at /blog.',
      suggestions: ['Classes', 'Memberships', 'Contact'],
    };
  }

  const faqMatch = findFaqAnswer(faqItems, lower);
  if (faqMatch) {
    return {
      reply: faqMatch.answer,
      suggestions,
    };
  }

  return {
    reply:
      'I can help with memberships, classes, opening hours, guest passes, signup, login, and contact details. If your question is more specific, send a message through the contact form and the team can reply personally.',
    suggestions,
  };
};

const renderHome = async (req, res) => {
  const content = await SiteContent.findOne().lean();
  res.render('home', {
    priceText: getDisplayedPriceText(content),
    member: req.session.memberId ? true : false,
    content,
  });
};

app.get('/', renderHome);
app.get('/home', renderHome);

app.get('/signup', (req, res) => {
  if (req.session.memberId) {
    return res.redirect('/account');
  }
  SiteContent.findOne()
    .lean()
    .then((content) => {
      const tiers = getPricingTiers(content);
      res.render('signup', {
        priceText: getDisplayedPriceText(content),
        canceled: req.query.canceled === '1',
        tiers,
        defaultTierIndex: getDefaultTierIndex(content),
      });
    })
    .catch(() =>
      res.render('signup', {
        priceText: process.env.STRIPE_PRICE_TEXT || 'GBP 29/month',
        canceled: req.query.canceled === '1',
        tiers: [],
        defaultTierIndex: 0,
      })
    );
});

app.get('/login', (req, res) => {
  if (req.session.memberId) {
    return res.redirect('/account');
  }
  res.render('login', { error: null });
});

const regenerateSession = (req) =>
  new Promise((resolve, reject) => {
    req.session.regenerate((err) => {
      if (err) return reject(err);
      req.session.csrfToken = createCsrfToken();
      resolve();
    });
  });

app.post('/login', createRateLimiter({ key: 'member-login', windowMs: 15 * 60 * 1000, max: 10 }), async (req, res) => {
  const email = sanitizeEmail(req.body.email);
  const password = String(req.body.password || '').trim();

  if (!email || !password || !isEmailValid(email)) {
    return res.status(400).render('login', { error: 'Please enter your email and password.' });
  }

  const member = await Member.findOne({ email });
  if (!member) {
    return res.status(401).render('login', { error: 'Invalid email or password.' });
  }

  const match = await bcrypt.compare(password, member.passwordHash);
  if (!match) {
    return res.status(401).render('login', { error: 'Invalid email or password.' });
  }

  await regenerateSession(req);
  req.session.memberId = member._id.toString();
  req.session.admin = null;
  return res.redirect('/account');
});

app.post('/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('ironline.sid');
    res.clearCookie('connect.sid');
    res.redirect('/');
  });
});

const requireAuth = async (req, res, next) => {
  if (!req.session.memberId) {
    return res.redirect('/login');
  }
  next();
};

app.get('/account', requireAuth, async (req, res) => {
  const member = await Member.findById(req.session.memberId).lean();
  if (!member) {
    req.session.destroy(() => {
      res.clearCookie('ironline.sid');
      res.clearCookie('connect.sid');
      res.redirect('/login');
    });
    return;
  }
  const supportEntries = await getSupportEntriesForEmail(member.email);
  res.render('account', {
    member,
    supportEntries,
    supportNotice: req.query.support === 'sent' ? 'Your message has been sent to the team.' : '',
    supportError: req.query.supportError || '',
  });
});

app.post('/account/support', createRateLimiter({ key: 'member-support', windowMs: 10 * 60 * 1000, max: 8 }), requireAuth, async (req, res) => {
  const member = await Member.findById(req.session.memberId).lean();
  if (!member) {
    return res.redirect('/login');
  }

  const message = sanitizeText(req.body.message, 2000);
  if (!message) {
    return res.redirect('/account?supportError=Please%20enter%20a%20message.#support');
  }

  await ContactMessage.create({
    name: member.name,
    email: member.email,
    message,
    status: 'member-reply',
  });

  await notifySupportTeam({
    name: member.name,
    email: member.email,
    message,
    source: 'member support',
  });

  res.redirect('/account?support=sent#support');
});

app.get('/success', (req, res) => {
  res.render('success');
});

app.get('/cancel', (req, res) => {
  res.render('cancel', { canceled: req.query.canceled === '1' });
});

app.get('/blog', (req, res) => {
  BlogPost.find({ status: 'published' })
    .sort({ publishedAt: -1 })
    .lean()
    .then((posts) => res.render('blog', { posts }))
    .catch(() => res.render('blog', { posts: [] }));
});

app.get('/blog/:slug', async (req, res) => {
  const post = await BlogPost.findOne({ slug: req.params.slug, status: 'published' }).lean();
  if (!post) {
    return res.status(404).render('blog-detail', { post: null });
  }
  return res.render('blog-detail', { post });
});

app.get('/health', async (req, res) => {
  const deployment = await buildDeploymentReport();
  res.status(200).json({
    ok: true,
    dbMode,
    mongoConnected: dbMode === 'mongo',
    stripe: deployment.details.stripe,
    deployment,
  });
});

app.get('/ready', async (req, res) => {
  const deployment = await buildDeploymentReport();
  res.status(deployment.ok ? 200 : 503).json(deployment);
});

app.post('/api/chatbot', async (req, res) => {
  const message = (req.body.message || '').trim();

  try {
    const payload = await buildChatbotResponse(message);
    return res.json(payload);
  } catch (err) {
    return res.json({
      reply:
        'I am having trouble checking the latest site details right now, but you can still use the contact form and a team member will follow up.',
      suggestions: ['Memberships', 'Contact', 'Hours'],
    });
  }
});

app.post('/create-checkout-session', createRateLimiter({ key: 'checkout', windowMs: 15 * 60 * 1000, max: 8 }), async (req, res) => {
  const name = sanitizeText(req.body.name, 120);
  const email = sanitizeEmail(req.body.email);
  const password = String(req.body.password || '').trim();
  const selectedTierIndex = Number.parseInt(req.body.selectedTierIndex, 10);

  if (!name || !email || !password) {
    return res.status(400).send('Please enter your full name, email, and password.');
  }
  if (!isEmailValid(email)) {
    return res.status(400).send('Please enter a valid email address.');
  }
  const passwordError = getPasswordValidationError(password);
  if (passwordError) {
    return res.status(400).send(passwordError);
  }

  try {
    const content = await SiteContent.findOne().lean();
    const tiers = getPricingTiers(content);
    const selectedTier =
      Number.isInteger(selectedTierIndex) && selectedTierIndex >= 0 && selectedTierIndex < tiers.length
        ? tiers[selectedTierIndex]
        : getDefaultTier(content);
    const stripePriceId = (selectedTier && selectedTier.stripePriceId) || process.env.STRIPE_PRICE_ID;

    if (!isStripeSecretConfigured()) {
      return res
        .status(500)
        .send('Membership checkout is not configured yet. Please add a valid Stripe secret key before accepting payments.');
    }

    if (!isStripePriceConfigured(stripePriceId)) {
      return res
        .status(500)
        .send('Membership checkout is not configured yet. Please add a Stripe Price ID in the admin pricing settings.');
    }

    const existing = await Member.findOne({ email });
    if (existing) {
      return res
        .status(409)
        .send('An account with this email already exists. Please sign in or use a different email.');
    }

    const passwordHash = await bcrypt.hash(password, 10);
    let member;

    try {
      member = await Member.create({
        name,
        email,
        passwordHash,
        planName: (selectedTier && selectedTier.name) || 'Membership',
        planPrice: (selectedTier && selectedTier.price) || 'GBP 29',
        planPeriod: (selectedTier && selectedTier.period) || '/month',
        planAmountPence: parsePriceToPence(selectedTier && selectedTier.price),
        stripePriceId,
        status: 'pending',
      });

      const session = await stripe.checkout.sessions.create({
        mode: 'subscription',
        line_items: [{ price: stripePriceId, quantity: 1 }],
        customer_email: email,
        client_reference_id: email,
        metadata: {
          name,
          planName: (selectedTier && selectedTier.name) || 'Membership',
          planPrice: (selectedTier && selectedTier.price) || '',
        },
        success_url: `${getAppBaseUrl(req)}/success`,
        cancel_url: `${getAppBaseUrl(req)}/cancel?canceled=1`,
      });

      await regenerateSession(req);
      req.session.memberId = member._id.toString();
      return res.json({ url: session.url });
    } catch (err) {
      if (member && member._id) {
        await Member.deleteOne({ _id: member._id });
      }

      if (err && err.code === 11000) {
        return res
          .status(409)
          .send('An account with this email already exists. Please sign in or use a different email.');
      }

      if (err && /invalid api key|no such price|api key provided/i.test(err.message || '')) {
        return res
          .status(500)
          .send('Payment setup needs attention before checkout can go live. Please review the Stripe key and price settings.');
      }

      return res.status(500).send('Error creating subscription: ' + err.message);
    }
  } catch (err) {
    if (err && err.code === 11000) {
      return res
        .status(409)
        .send('An account with this email already exists. Please sign in or use a different email.');
    }
    return res.status(500).send('Unable to start checkout right now. Please try again.');
  }
});

app.post('/contact', createRateLimiter({ key: 'contact', windowMs: 15 * 60 * 1000, max: 6 }), async (req, res) => {
  const name = sanitizeText(req.body.name, 120);
  const email = sanitizeEmail(req.body.email);
  const message = sanitizeText(req.body.message, 2000);

  if (!name || !email || !message) {
    return res.status(400).send('Please fill out all fields.');
  }
  if (!isEmailValid(email)) {
    return res.status(400).send('Please enter a valid email address.');
  }
  if (message.length < 10) {
    return res.status(400).send('Message should be at least 10 characters.');
  }

  try {
    await ContactMessage.create({ name, email, message, status: 'member-reply' });
    await notifySupportTeam({ name, email, message, source: 'website contact' });
    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).send('Unable to send message right now.');
  }
});

const PORT = process.env.PORT || 3000;
const MONGODB_URI = process.env.MONGODB_URI;
let activeServer = null;
let connectedMongoUri = null;

const slugify = (value) =>
  value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

const formatShortDate = (date) =>
  date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
  });

const getAnalyticsSummary = async () => {
  const pageViews = await PageView.find().sort({ createdAt: 1 }).lean();
  const now = new Date();
  const last30Days = [];
  const dailyMap = new Map();

  for (let offset = 29; offset >= 0; offset -= 1) {
    const day = new Date(now);
    day.setHours(0, 0, 0, 0);
    day.setDate(day.getDate() - offset);
    const key = day.toISOString().slice(0, 10);
    dailyMap.set(key, { label: formatShortDate(day), views: 0, visitors: new Set() });
    last30Days.push(key);
  }

  const pageCount = new Map();
  const referrerCount = new Map();
  const deviceCount = new Map();
  const pageTypeCount = new Map();
  const uniqueVisitorsAll = new Set();
  const uniqueVisitors30 = new Set();
  let viewsToday = 0;

  pageViews.forEach((view) => {
    const createdAt = view.createdAt ? new Date(view.createdAt) : now;
    const dayKey = createdAt.toISOString().slice(0, 10);
    uniqueVisitorsAll.add(view.visitorId);
    pageCount.set(view.path, (pageCount.get(view.path) || 0) + 1);
    referrerCount.set(view.referrerHost || 'Direct', (referrerCount.get(view.referrerHost || 'Direct') || 0) + 1);
    deviceCount.set(view.deviceType || 'desktop', (deviceCount.get(view.deviceType || 'desktop') || 0) + 1);
    pageTypeCount.set(view.pageType || 'page', (pageTypeCount.get(view.pageType || 'page') || 0) + 1);

    if (dailyMap.has(dayKey)) {
      const entry = dailyMap.get(dayKey);
      entry.views += 1;
      entry.visitors.add(view.visitorId);
      uniqueVisitors30.add(view.visitorId);
    }

    if (dayKey === now.toISOString().slice(0, 10)) {
      viewsToday += 1;
    }
  });

  const topEntries = (map, limit = 5) =>
    Array.from(map.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([label, value]) => ({ label, value }));

  const dailySeries = last30Days.map((key) => {
    const entry = dailyMap.get(key);
    return {
      label: entry.label,
      views: entry.views,
      visitors: entry.visitors.size,
    };
  });

  const previous30Total = dailySeries.slice(0, 15).reduce((sum, item) => sum + item.views, 0);
  const recent15Total = dailySeries.slice(15).reduce((sum, item) => sum + item.views, 0);

  return {
    totals: {
      totalViews: pageViews.length,
      uniqueVisitors: uniqueVisitorsAll.size,
      viewsToday,
      viewsLast30Days: dailySeries.reduce((sum, item) => sum + item.views, 0),
      uniqueVisitorsLast30Days: uniqueVisitors30.size,
      trendDelta: previous30Total ? Math.round(((recent15Total - previous30Total) / previous30Total) * 100) : 0,
    },
    charts: {
      dailyViews: dailySeries,
      topPages: topEntries(pageCount, 6),
      topReferrers: topEntries(referrerCount, 5),
      devices: topEntries(deviceCount, 5),
      pageTypes: topEntries(pageTypeCount, 6),
    },
  };
};

const getMembershipRevenueSummary = async () => {
  const members = await Member.find().lean();
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const activeStatuses = new Set(['active', 'trialing']);
  const defaultPlanPence = parsePriceToPence(process.env.STRIPE_PRICE_TEXT || 'GBP 29');

  const totals = {
    totalMembers: members.length,
    activeMembers: 0,
    pendingMembers: 0,
    canceledMembers: 0,
    newMembersThisMonth: 0,
    monthlyRecurringRevenuePence: 0,
  };

  const planMap = new Map();
  const statusMap = new Map();

  members.forEach((member) => {
    const status = member.status || 'pending';
    statusMap.set(status, (statusMap.get(status) || 0) + 1);

    if (new Date(member.createdAt || now) >= monthStart) {
      totals.newMembersThisMonth += 1;
    }

    if (status === 'pending') totals.pendingMembers += 1;
    if (status === 'canceled') totals.canceledMembers += 1;

    if (!activeStatuses.has(status)) return;

    totals.activeMembers += 1;
    const monthlyPence = member.planAmountPence || defaultPlanPence;
    totals.monthlyRecurringRevenuePence += monthlyPence;

    const planName = member.planName || 'Membership';
    const current = planMap.get(planName) || { label: planName, members: 0, revenuePence: 0 };
    current.members += 1;
    current.revenuePence += monthlyPence;
    planMap.set(planName, current);
  });

  const averagePence = totals.activeMembers ? Math.round(totals.monthlyRecurringRevenuePence / totals.activeMembers) : 0;
  const planBreakdown = Array.from(planMap.values()).sort((a, b) => b.revenuePence - a.revenuePence);
  const statusBreakdown = Array.from(statusMap.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([label, value]) => ({ label, value }));

  return {
    totals: {
      ...totals,
      projectedAnnualRevenuePence: totals.monthlyRecurringRevenuePence * 12,
      averageRevenuePerActiveMemberPence: averagePence,
      monthlyRecurringRevenue: formatCurrencyFromPence(totals.monthlyRecurringRevenuePence),
      projectedAnnualRevenue: formatCurrencyFromPence(totals.monthlyRecurringRevenuePence * 12),
      averageRevenuePerActiveMember: formatCurrencyFromPence(averagePence),
    },
    charts: {
      plansByMembers: planBreakdown.map((plan) => ({ label: plan.label, value: plan.members })),
      plansByRevenue: planBreakdown.map((plan) => ({ label: plan.label, value: plan.revenuePence })),
      memberStatuses: statusBreakdown,
    },
    planBreakdown: planBreakdown.map((plan) => ({
      ...plan,
      revenueLabel: formatCurrencyFromPence(plan.revenuePence),
    })),
  };
};

const makeSupportEntry = ({ role, name, email, body, createdAt }) => ({
  role,
  name,
  email,
  body,
  createdAt: createdAt || new Date(),
});

const toSupportEntry = (row) => {
  const isAdmin = row.status === 'admin-reply' || row.status === 'admin-outreach' || row.name === 'Ironline Team';
  const role = isAdmin ? 'admin' : 'member';
  const body = role === 'admin' ? row.message.replace(/^\[ADMIN\]\s*/i, '') : row.message;
  return makeSupportEntry({
    role,
    name: role === 'admin' ? 'Ironline Team' : row.name,
    email: row.email,
    body,
    createdAt: row.createdAt,
  });
};

const groupSupportThreads = (rows = []) => {
  const threads = new Map();

  rows
    .slice()
    .sort((a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0))
    .forEach((row) => {
      const email = (row.email || '').toLowerCase();
      if (!email) return;
      const existing = threads.get(email) || {
        email,
        memberName: row.status === 'admin-reply' || row.status === 'admin-outreach' ? 'Member' : row.name,
        entries: [],
        lastMessageAt: row.createdAt,
      };
      if (existing.memberName === 'Member' && row.name && row.name !== 'Ironline Team') {
        existing.memberName = row.name;
      }
      existing.entries.push(toSupportEntry(row));
      existing.lastMessageAt = row.createdAt || existing.lastMessageAt;
      threads.set(email, existing);
    });

  return Array.from(threads.values()).sort((a, b) => new Date(b.lastMessageAt || 0) - new Date(a.lastMessageAt || 0));
};

const getSupportEntriesForEmail = async (email) => {
  const rows = await ContactMessage.find({ email: email.toLowerCase() }).sort({ createdAt: 1 }).lean();
  return rows.map(toSupportEntry);
};

const ensureSiteContent = async () => {
  const exists = await SiteContent.findOne();
  if (exists) return;

  await SiteContent.create({
    hero: {
      pill: 'Open 24/7 · Coaching included',
      headline: 'Forge strength. Find flow. Train with purpose.',
      subhead:
        'Ironline is a performance-first gym with expert-led classes, custom programming, and the calm you need to stay consistent.',
      ctaPrimary: 'Start your membership',
      ctaSecondary: 'View plans',
    },
    stats: [
      { value: '4.9', label: 'Member rating' },
      { value: '120+', label: 'Weekly classes' },
      { value: '15k', label: 'Sessions logged' },
    ],
    about: {
      title: 'Built for real progress',
      text:
        "We combine elite-level programming with a welcoming culture. Whether you're just getting started or chasing performance goals, we'll meet you where you are.",
      cards: [
        { title: 'Personalized plans', text: 'Strength, conditioning, and recovery plans that evolve with your goals.' },
        { title: 'Coaching on the floor', text: 'Get real-time form cues and programming adjustments.' },
        { title: 'Community that sticks', text: 'We host weekly challenges, events, and accountability pods.' },
      ],
    },
    classes: {
      title: 'Classes that keep you consistent',
      text: 'Train across strength, cardio, and recovery with expert programming built for progression.',
      items: ['HIIT Circuit', 'Strength Lab', 'Power Yoga', 'Mobility Reset'],
    },
    trainers: {
      title: 'Coaches who keep you moving',
      text: 'Certified, experienced, and invested in your progress.',
      items: [
        {
          name: 'Camila Reyes',
          role: 'Strength & conditioning coach',
          photoUrl: 'https://images.unsplash.com/photo-1544717305-996b815c338c?auto=format&fit=crop&w=800&q=80',
        },
        {
          name: 'Jordan Pike',
          role: 'Mobility & recovery specialist',
          photoUrl: 'https://images.unsplash.com/photo-1524504388940-b1c1722653e1?auto=format&fit=crop&w=800&q=80',
        },
        {
          name: 'Riley Chen',
          role: 'Performance & endurance coach',
          photoUrl: 'https://images.unsplash.com/photo-1506794778202-cad84cf45f1d?auto=format&fit=crop&w=800&q=80',
        },
      ],
    },
    facility: {
      title: 'Inside the facility',
      text: 'Purpose-built zones for strength, conditioning, and recovery.',
      images: [
        'https://images.unsplash.com/photo-1534438327276-14e5300c3a48?auto=format&fit=crop&w=1200&q=80',
        'https://images.unsplash.com/photo-1550345332-09e3ac987658?auto=format&fit=crop&w=1200&q=80',
      ],
    },
    pricing: {
      title: 'Memberships built for momentum',
      text: 'Pick the plan that matches your training pace.',
      tiers: [
        {
          name: 'Essential',
          price: 'GBP 29',
          period: '/mo',
          stripePriceId: process.env.STRIPE_PRICE_ID || '',
          featured: false,
          features: ['24/7 gym access', '2 classes per week', 'Starter program'],
        },
        {
          name: 'Performance',
          price: 'GBP 49',
          period: '/mo',
          stripePriceId: '',
          featured: true,
          features: ['Unlimited classes', 'Coaching check-ins', 'Recovery zone access'],
        },
        {
          name: 'Elite',
          price: 'GBP 79',
          period: '/mo',
          stripePriceId: '',
          featured: false,
          features: ['Personal training session', 'Nutrition guidance', 'Unlimited guest passes'],
        },
      ],
    },
    testimonials: {
      title: 'What members say',
      text: 'Real feedback from people who train with us every week.',
      items: [
        '"I finally feel consistent. The coaches are always around and the programming is solid."',
        '"Best gym culture in the city. The classes keep me motivated every time."',
        '"Recovery zone is a game changer. Worth every pound."',
      ],
    },
    faq: {
      title: 'Frequently asked questions',
      items: [
        { question: 'Can I cancel anytime?', answer: 'Yes. Memberships are month-to-month with no hidden fees.' },
        { question: 'Do you offer a free trial?', answer: 'We offer a 3-day guest pass at the front desk.' },
        { question: "What if I'm new to training?", answer: 'We start you with a personalized onboarding session to set goals safely.' },
      ],
    },
    contact: {
      title: 'Visit us',
      text: "We're located in the downtown district. Drop in or send us a message.",
      addressLine1: '210 Forge Street, Suite 4B',
      addressLine2: 'Manchester, M1 4FG',
      hours: 'Mon–Fri: 5am–10pm · Sat–Sun: 7am–8pm',
      phone: '+44 161 555 0198',
      email: 'hello@ironline.com',
      mapEnabled: false,
      mapEmbedUrl: '',
      mapLink: '',
    },
    social: [
      { label: 'Instagram', url: 'https://instagram.com/ironlineathletics' },
      { label: 'Facebook', url: 'https://facebook.com/ironlineathletics' },
    ],
    footer: { copyright: '© 2026 Ironline Athletics. Owned and created by Saram Khan.' },
  });
};

const ensureBlogSeed = async () => {
  const count = await BlogPost.countDocuments();
  if (count > 0) return;

  await BlogPost.insertMany([
    {
      title: 'The 20-minute strength routine that compounds fast',
      slug: '20-minute-strength-routine',
      excerpt:
        'Short, focused sessions done consistently beat long sessions done rarely. Here is the weekly split we use with new members.',
      content:
        '<p>Consistency beats intensity when you are starting out. Our 20-minute routine focuses on compound lifts, 2-3 sets, and minimal rest.</p><p>Keep the weights moderate, track your reps, and focus on perfect form.</p>',
      tag: 'Training',
      coverImage: 'https://images.unsplash.com/photo-1517836357463-d25dfeac3438?auto=format&fit=crop&w=1200&q=80',
      status: 'published',
      publishedAt: new Date('2026-03-12T09:00:00Z'),
    },
    {
      title: 'Mobility resets that keep your joints happy',
      slug: 'mobility-resets',
      excerpt:
        'If you sit all day, you need a daily mobility reset. These five moves take under 10 minutes and unlock your hips and shoulders.',
      content:
        '<p>Mobility is the gateway to consistent training. Add these five moves to your warm-up to feel looser and stronger right away.</p><p>Focus on slow, controlled reps and deep breathing.</p>',
      tag: 'Recovery',
      coverImage: 'https://images.unsplash.com/photo-1549576490-b0b4831ef60a?auto=format&fit=crop&w=1200&q=80',
      status: 'published',
      publishedAt: new Date('2026-03-04T09:00:00Z'),
    },
    {
      title: 'Fueling for performance without overthinking',
      slug: 'fueling-for-performance',
      excerpt:
        'We focus on simple nutrition guardrails that keep energy high without tracking every gram. Here is our template.',
      content:
        '<p>Energy, recovery, and focus come from the basics: hydration, protein, and consistent meals. We keep it simple and sustainable.</p><p>Build meals around protein, add color, and keep a water bottle nearby.</p>',
      tag: 'Nutrition',
      coverImage: 'https://images.unsplash.com/photo-1490645935967-10de6ba17061?auto=format&fit=crop&w=1200&q=80',
      status: 'published',
      publishedAt: new Date('2026-02-21T09:00:00Z'),
    },
  ]);
};

const ensureAdminUser = async () => {
  const count = await AdminUser.countDocuments();
  if (count > 0) return;

  const email = (process.env.ADMIN_EMAIL || '').toLowerCase();
  const plain = process.env.ADMIN_PASSWORD;
  const hash = process.env.ADMIN_PASSWORD_HASH;
  if (!email || (!plain && !hash)) return;

  const passwordHash = hash || (await bcrypt.hash(plain, 10));
  await AdminUser.create({ email, passwordHash, role: 'owner' });
};

const allPermissionKeys = ['content', 'blog', 'media', 'contact', 'analytics', 'users'];

const permissionsByRole = {
  owner: [...allPermissionKeys],
  editor: ['content', 'blog', 'media', 'contact', 'analytics'],
  blog: ['blog', 'media', 'analytics'],
  content: ['content', 'media', 'analytics'],
  support: ['contact', 'analytics'],
  analyst: ['analytics'],
  custom: [],
};

const roleOptions = [
  { value: 'owner', label: 'Owner' },
  { value: 'editor', label: 'Editor' },
  { value: 'blog', label: 'Blog only' },
  { value: 'content', label: 'Content only' },
  { value: 'support', label: 'Support only' },
  { value: 'analyst', label: 'Analytics only' },
  { value: 'custom', label: 'Custom access' },
];

const permissionOptions = [
  { value: 'content', label: 'Homepage content' },
  { value: 'blog', label: 'Blog posts' },
  { value: 'media', label: 'Media library' },
  { value: 'contact', label: 'Support inbox' },
  { value: 'analytics', label: 'Traffic and revenue analytics' },
  { value: 'users', label: 'Staff management' },
];

const normalizePermissions = (permissions = []) =>
  [...new Set((Array.isArray(permissions) ? permissions : [permissions]).filter((perm) => allPermissionKeys.includes(perm)))];

const toArray = (value) => {
  if (Array.isArray(value)) return value;
  if (value === undefined || value === null) return [];
  return [value];
};

const formatSocialLabel = (value = '') => {
  const normalized = value
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase();
  if (!normalized) return '';
  return normalized.replace(/\b\w/g, (char) => char.toUpperCase());
};

const fallbackSocialLabelFromUrl = (url = '') => {
  try {
    const hostname = new URL(url).hostname.replace(/^www\./i, '');
    const [rawName] = hostname.split('.');
    return formatSocialLabel(rawName);
  } catch (error) {
    return 'Social link';
  }
};

const getAppBaseUrl = (req) => {
  const configured = String(process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
  if (/^https?:\/\//i.test(configured)) {
    return configured;
  }
  return `${req.protocol}://${req.get('host')}`;
};

const isPublicHttpsUrl = (value = '') => {
  try {
    const url = new URL(String(value || '').trim());
    return url.protocol === 'https:' && !/^(localhost|127\.0\.0\.1|0\.0\.0\.0)$/i.test(url.hostname);
  } catch (error) {
    return false;
  }
};

const isLocalMongoUri = (value = '') => /mongodb:\/\/(127\.0\.0\.1|localhost)(?::\d+)?\//i.test(String(value || '').trim());

const buildDeploymentReport = async () => {
  const blockers = [];
  const warnings = [];
  const publicBaseUrl = String(process.env.PUBLIC_BASE_URL || '').trim();
  const adminEmail = String(process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const adminPasswordHash = String(process.env.ADMIN_PASSWORD_HASH || '').trim();
  const adminPassword = String(process.env.ADMIN_PASSWORD || '').trim();
  const adminUserCount = await AdminUser.countDocuments().catch(() => 0);
  const emailConfigured = Boolean(
    String(process.env.GMAIL_USER || '').trim() &&
      String(process.env.GMAIL_APP_PASSWORD || '').trim() &&
      String(process.env.CONTACT_EMAIL_FROM || '').trim() &&
      String(process.env.CONTACT_EMAIL_TO || '').trim()
  );

  if (!isProduction) {
    warnings.push('NODE_ENV is not set to production.');
  }
  if (!MONGODB_URI) {
    blockers.push('MONGODB_URI is missing.');
  } else if (isLocalMongoUri(MONGODB_URI)) {
    blockers.push('MONGODB_URI still points to localhost. Use a hosted production MongoDB URI.');
  }
  if (dbMode !== 'mongo') {
    blockers.push('MongoDB is not connected in persistent mode.');
  }
  if (!configuredSessionSecret || configuredSessionSecret.length < 32 || isLikelyPlaceholder(configuredSessionSecret)) {
    blockers.push('SESSION_SECRET is missing or too weak.');
  }
  if (!isPublicHttpsUrl(publicBaseUrl)) {
    blockers.push('PUBLIC_BASE_URL must be your real public HTTPS domain.');
  }
  if (!isLiveStripeSecretConfigured()) {
    blockers.push('STRIPE_SECRET_KEY must be a live Stripe secret key (sk_live_...).');
  }
  if (!isStripePriceConfigured(process.env.STRIPE_PRICE_ID)) {
    blockers.push('STRIPE_PRICE_ID is missing or invalid.');
  }
  if (!isStripeWebhookConfigured()) {
    blockers.push('STRIPE_WEBHOOK_SECRET is missing or invalid.');
  }
  if (!uploadPersistent) {
    blockers.push('Upload storage is not marked persistent. Set UPLOAD_DIR to durable storage and UPLOAD_PERSISTENT=1.');
  }
  if (!adminUserCount && !(adminEmail && (adminPasswordHash || adminPassword))) {
    blockers.push('No admin account is configured.');
  }
  if (adminPassword && !adminPasswordHash) {
    warnings.push('Use ADMIN_PASSWORD_HASH instead of ADMIN_PASSWORD in production.');
  }
  if (!emailConfigured) {
    warnings.push('Support email notifications are not fully configured.');
  }

  return {
    ok: blockers.length === 0,
    blockers,
    warnings,
    details: {
      dbMode,
      mongoConnected: dbMode === 'mongo',
      publicBaseUrl,
      uploadDir,
      uploadPersistent,
      adminUsers: adminUserCount,
      emailConfigured,
      stripe: {
        checkoutReady: isStripeSecretConfigured() && isStripePriceConfigured(process.env.STRIPE_PRICE_ID),
        liveModeReady: isLiveStripeSecretConfigured() && isStripePriceConfigured(process.env.STRIPE_PRICE_ID),
        webhookReady: isStripeSecretConfigured() && isStripeWebhookConfigured(),
      },
    },
  };
};

const normalizeSocialLinks = (social = []) => {
  if (Array.isArray(social)) {
    return social
      .map((item) => ({
        label: formatSocialLabel(item && item.label ? item.label : '') || fallbackSocialLabelFromUrl(item && item.url ? item.url : ''),
        url: item && item.url ? String(item.url).trim() : '',
      }))
      .filter((item) => item.label || item.url);
  }

  if (social && typeof social === 'object') {
    return Object.entries(social)
      .map(([label, url]) => ({
        label: formatSocialLabel(label),
        url: typeof url === 'string' ? url.trim() : '',
      }))
      .filter((item) => item.label || item.url);
  }

  return [];
};

const parseSocialLinksFromBody = (body = {}) => {
  const labels = toArray(body.social_label).map((value) => String(value || '').trim());
  const urls = toArray(body.social_url).map((value) => String(value || '').trim());
  const length = Math.max(labels.length, urls.length);

  return Array.from({ length }, (_, index) => {
    const label = formatSocialLabel(labels[index] || '');
    const url = urls[index] || '';
    if (!label && !url) return null;
    return {
      label: label || fallbackSocialLabelFromUrl(url),
      url,
    };
  }).filter(Boolean);
};

const getPermissions = (role, customPermissions = []) => {
  if (role === 'custom') {
    return normalizePermissions(customPermissions);
  }
  if (customPermissions && customPermissions.length) {
    return normalizePermissions(customPermissions);
  }
  return permissionsByRole[role] || [];
};

const getAdminPermissions = (admin) => getPermissions(admin && admin.role, (admin && admin.permissions) || []);

const enrichAdminUser = (admin) => ({
  ...admin,
  permissions: normalizePermissions(admin.permissions || []),
  resolvedPermissions: getAdminPermissions(admin),
});

const hasPermission = (req, perm) => {
  const admin = req.session.admin;
  return admin && getAdminPermissions(admin).includes(perm);
};

const requireAdmin = (req, res, next) => {
  if (!req.session.admin) {
    return res.redirect('/admin/login');
  }
  next();
};

const requirePermission = (perm) => (req, res, next) => {
  if (!hasPermission(req, perm)) {
    return res.status(403).send('Forbidden');
  }
  next();
};

const requireOwner = (req, res, next) => {
  if (!req.session.admin || req.session.admin.role !== 'owner') {
    return res.status(403).send('Forbidden');
  }
  next();
};

app.get('/admin/login', (req, res) => {
  res.render('admin-login', { error: null });
});

app.post('/admin/login', createRateLimiter({ key: 'admin-login', windowMs: 15 * 60 * 1000, max: 6 }), async (req, res) => {
  const email = sanitizeEmail(req.body.email);
  const password = String(req.body.password || '').trim();

  if (!email || !password || !isEmailValid(email)) {
    return res.status(400).render('admin-login', { error: 'Enter email and password.' });
  }

  let admin = await AdminUser.findOne({ email });
  if (!admin) {
    const fallbackEmail = (process.env.ADMIN_EMAIL || '').toLowerCase();
    const fallbackPassword = process.env.ADMIN_PASSWORD;
    const fallbackHash = process.env.ADMIN_PASSWORD_HASH;
    if (email !== fallbackEmail || (!fallbackPassword && !fallbackHash)) {
      return res.status(401).render('admin-login', { error: 'Invalid credentials.' });
    }
    if (fallbackHash) {
      const match = await bcrypt.compare(password, fallbackHash);
      if (!match) {
        return res.status(401).render('admin-login', { error: 'Invalid credentials.' });
      }
    } else if (fallbackPassword && password !== fallbackPassword) {
      return res.status(401).render('admin-login', { error: 'Invalid credentials.' });
    }
    admin = { _id: 'env', email, role: 'owner' };
  } else {
    const match = await bcrypt.compare(password, admin.passwordHash);
    if (!match) {
      return res.status(401).render('admin-login', { error: 'Invalid credentials.' });
    }
  }

  await regenerateSession(req);
  req.session.memberId = null;
  req.session.admin = {
    id: admin._id.toString(),
    email: admin.email,
    role: admin.role || 'editor',
    permissions: normalizePermissions(admin.permissions || []),
  };
  return res.redirect('/admin');
});

app.post('/admin/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('ironline.sid');
    res.clearCookie('connect.sid');
    res.redirect('/');
  });
});

app.get('/admin', requireAdmin, async (req, res) => {
  const perms = getAdminPermissions(req.session.admin);
  const content = perms.includes('content') ? await SiteContent.findOne().lean() : null;
  const posts = perms.includes('blog') ? await BlogPost.find().sort({ createdAt: -1 }).lean() : [];
  const revenue = perms.includes('analytics') ? await getMembershipRevenueSummary() : null;
  const messages = perms.includes('contact') ? await ContactMessage.find().sort({ createdAt: -1 }).limit(100).lean() : [];
  res.render('admin', {
    content,
    posts,
    messages,
    supportThreads: [],
    admins: [],
    revenue,
    roleOptions,
    permissionOptions,
    perms,
    currentAdmin: req.session.admin,
    info: null,
    error: null,
  });
});

app.get('/admin/support', requirePermission('contact'), async (req, res) => {
  const supportThreads = groupSupportThreads(await ContactMessage.find().sort({ createdAt: -1 }).lean());
  res.render('admin-support', {
    supportThreads,
    currentAdmin: req.session.admin,
    perms: getAdminPermissions(req.session.admin),
  });
});

app.get('/admin/users', requireOwner, async (req, res) => {
  const admins = (await AdminUser.find().lean()).map(enrichAdminUser);
  res.render('admin-users', {
    admins,
    currentAdmin: req.session.admin,
    perms: getAdminPermissions(req.session.admin),
    roleOptions,
    permissionOptions,
  });
});

app.get('/admin/analytics', requirePermission('analytics'), async (req, res) => {
  const analytics = await getAnalyticsSummary();
  const revenue = await getMembershipRevenueSummary();
  res.render('admin-analytics', {
    analytics,
    revenue,
    currentAdmin: req.session.admin,
    perms: getAdminPermissions(req.session.admin),
  });
});

app.get('/admin/media', requirePermission('media'), async (req, res) => {
  const files = fs
    .readdirSync(uploadDir)
    .filter((name) => name.match(/\.(png|jpg|jpeg|gif|webp|svg)$/i))
    .map((name) => ({ name, url: `/uploads/${name}` }));

  for (const file of files) {
    await MediaAsset.updateOne(
      { filename: file.name },
      { filename: file.name, url: file.url },
      { upsert: true }
    );
  }

  const filter = {};
  if (req.query.folder) filter.folder = req.query.folder;
  if (req.query.tag) filter.tags = req.query.tag;

  const assets = await MediaAsset.find(filter).sort({ createdAt: -1 }).lean();
  const folders = await MediaAsset.distinct('folder');
  res.render('admin-media', {
    files,
    assets,
    folders,
    filter,
    currentAdmin: req.session.admin,
    perms: getAdminPermissions(req.session.admin),
  });
});

app.post(
  '/admin/support/send',
  createRateLimiter({ key: 'admin-support', windowMs: 10 * 60 * 1000, max: 20 }),
  requirePermission('contact'),
  async (req, res) => {
    const memberEmail = sanitizeEmail(req.body.memberEmail);
    const memberName = sanitizeText(req.body.memberName, 120) || 'Member';
    const message = sanitizeText(req.body.message, 2000);

    if (!memberEmail || !message || !isEmailValid(memberEmail)) {
      return res.redirect('/admin/support');
    }

    await ContactMessage.create({
      name: 'Ironline Team',
      email: memberEmail,
      message: `[ADMIN] ${message}`,
      status: 'admin-reply',
    });

    await notifyMemberSupportReply({
      name: memberName,
      email: memberEmail,
      message,
    });

    res.redirect('/admin/support');
  }
);

app.post('/admin/media/upload', requirePermission('media'), upload.single('file'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No file uploaded.' });
  }
  const folder = (req.body.folder || 'Blog').trim() || 'Blog';
  const tags = (req.body.tags || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  const url = `/uploads/${req.file.filename}`;
  await MediaAsset.updateOne(
    { filename: req.file.filename },
    { filename: req.file.filename, url, folder, tags },
    { upsert: true }
  );
  return res.json({ url });
});

app.post('/admin/media/upload-batch', requirePermission('media'), upload.array('files', 20), async (req, res) => {
  const folder = (req.body.folder || 'General').trim() || 'General';
  const tags = (req.body.tags || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  if (req.files && req.files.length) {
    const docs = req.files.map((file) => ({
      filename: file.filename,
      url: `/uploads/${file.filename}`,
      folder,
      tags,
    }));
    await MediaAsset.insertMany(docs);
  }
  return res.redirect('/admin/media');
});

app.post('/admin/media/update', requirePermission('media'), async (req, res) => {
  const id = req.body.id;
  const folder = (req.body.folder || 'General').trim() || 'General';
  const tags = (req.body.tags || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  if (id) {
    await MediaAsset.updateOne({ _id: id }, { folder, tags });
  }
  res.redirect('/admin/media');
});

app.post('/admin/media/delete', requirePermission('media'), async (req, res) => {
  const filename = path.basename(req.body.filename || '');
  if (!filename) return res.redirect('/admin/media');
  const target = path.join(uploadDir, filename);
  if (target.startsWith(uploadDir) && fs.existsSync(target)) {
    fs.unlinkSync(target);
  }
  await MediaAsset.deleteOne({ filename });
  res.redirect('/admin/media');
});

app.post('/admin/users', requireOwner, async (req, res) => {
  const email = sanitizeEmail(req.body.email);
  const password = String(req.body.password || '').trim();
  const role = roleOptions.some((option) => option.value === req.body.role) ? req.body.role : 'editor';
  const permissions = normalizePermissions(req.body.permissions || []);

  if (!email || !password || !isEmailValid(email)) {
    return res.redirect('/admin/users');
  }

  const passwordError = getPasswordValidationError(password);
  if (passwordError) {
    return res.redirect('/admin/users');
  }

  const passwordHash = await bcrypt.hash(password, 10);
  try {
    await AdminUser.create({ email, passwordHash, role, permissions });
  } catch (err) {
    // ignore duplicate errors for now
  }
  res.redirect('/admin/users');
});

app.post('/admin/users/:id', requireOwner, async (req, res) => {
  const user = await AdminUser.findById(req.params.id);
  if (!user) return res.redirect('/admin/users');

  const role = roleOptions.some((option) => option.value === req.body.role) ? req.body.role : 'editor';
  const permissions = normalizePermissions(req.body.permissions || []);
  const password = String(req.body.password || '').trim();

  const update = { role, permissions };
  if (password) {
    const passwordError = getPasswordValidationError(password);
    if (passwordError) {
      return res.redirect('/admin/users');
    }
    update.passwordHash = await bcrypt.hash(password, 10);
  }

  await AdminUser.updateOne({ _id: user._id }, update);
  if (req.session.admin && req.session.admin.id === user._id.toString()) {
    req.session.admin.role = role;
    req.session.admin.permissions = permissions;
  }
  res.redirect('/admin/users');
});

app.post('/admin/users/:id/revoke-access', requireOwner, async (req, res) => {
  const user = await AdminUser.findById(req.params.id);
  if (!user) return res.redirect('/admin/users');

  if (user.role === 'owner') {
    return res.redirect('/admin/users');
  }

  await AdminUser.updateOne(
    { _id: user._id },
    {
      role: 'custom',
      permissions: [],
    }
  );

  if (req.session.admin && req.session.admin.id === user._id.toString()) {
    req.session.admin.role = 'custom';
    req.session.admin.permissions = [];
  }

  res.redirect('/admin/users');
});

app.post('/admin/users/:id/delete', requireOwner, async (req, res) => {
  const user = await AdminUser.findById(req.params.id);
  if (!user) return res.redirect('/admin/users');

  const owners = await AdminUser.countDocuments({ role: 'owner' });
  if (user.role === 'owner' && owners <= 1) {
    return res.redirect('/admin/users');
  }

  await AdminUser.deleteOne({ _id: user._id });
  if (req.session.admin && req.session.admin.id === user._id.toString()) {
    req.session.admin = null;
    res.clearCookie('ironline.sid');
    res.clearCookie('connect.sid');
    return res.redirect('/');
  }
  res.redirect('/admin/users');
});

app.post(
  '/admin/content',
  requirePermission('content'),
  upload.fields([
    { name: 'trainer_photo_1_file', maxCount: 1 },
    { name: 'trainer_photo_2_file', maxCount: 1 },
    { name: 'trainer_photo_3_file', maxCount: 1 },
    { name: 'facility_images_files', maxCount: 10 },
  ]),
  async (req, res) => {
    try {
      const existing = await SiteContent.findOne().lean();
      const pickFile = (field) =>
        req.files && req.files[field] && req.files[field][0]
          ? `/uploads/${req.files[field][0].filename}`
          : '';

      const trainerPhoto1 =
        pickFile('trainer_photo_1_file') ||
        (req.body.trainer_photo_1_url || '').trim() ||
        (existing && existing.trainers && existing.trainers.items[0] ? existing.trainers.items[0].photoUrl : '');
      const trainerPhoto2 =
        pickFile('trainer_photo_2_file') ||
        (req.body.trainer_photo_2_url || '').trim() ||
        (existing && existing.trainers && existing.trainers.items[1] ? existing.trainers.items[1].photoUrl : '');
      const trainerPhoto3 =
        pickFile('trainer_photo_3_file') ||
        (req.body.trainer_photo_3_url || '').trim() ||
        (existing && existing.trainers && existing.trainers.items[2] ? existing.trainers.items[2].photoUrl : '');
      const uploadedGallery =
        req.files && req.files.facility_images_files
          ? req.files.facility_images_files.map((file) => `/uploads/${file.filename}`)
          : [];
      const urlList = (req.body.facility_images_urls || '')
        .split('\n')
        .map((value) => value.trim())
        .filter(Boolean);
      const existingImages = existing && existing.facility && existing.facility.images ? existing.facility.images : [];
      const facilityImages = (urlList.length ? urlList : existingImages).concat(uploadedGallery);

      const payload = {
        hero: {
          pill: req.body.hero_pill || '',
          headline: req.body.hero_headline || '',
          subhead: req.body.hero_subhead || '',
          ctaPrimary: req.body.hero_cta_primary || '',
          ctaSecondary: req.body.hero_cta_secondary || '',
        },
        stats: [
          { value: req.body.stat_value_1 || '', label: req.body.stat_label_1 || '' },
          { value: req.body.stat_value_2 || '', label: req.body.stat_label_2 || '' },
          { value: req.body.stat_value_3 || '', label: req.body.stat_label_3 || '' },
        ],
        about: {
          title: req.body.about_title || '',
          text: req.body.about_text || '',
          cards: [
            { title: req.body.about_card_title_1 || '', text: req.body.about_card_text_1 || '' },
            { title: req.body.about_card_title_2 || '', text: req.body.about_card_text_2 || '' },
            { title: req.body.about_card_title_3 || '', text: req.body.about_card_text_3 || '' },
          ],
        },
        classes: {
          title: req.body.classes_title || '',
          text: req.body.classes_text || '',
          items: [
            req.body.classes_item_1 || '',
            req.body.classes_item_2 || '',
            req.body.classes_item_3 || '',
            req.body.classes_item_4 || '',
          ],
        },
        trainers: {
          title: req.body.trainers_title || '',
          text: req.body.trainers_text || '',
          items: [
            { name: req.body.trainer_name_1 || '', role: req.body.trainer_role_1 || '', photoUrl: trainerPhoto1 },
            { name: req.body.trainer_name_2 || '', role: req.body.trainer_role_2 || '', photoUrl: trainerPhoto2 },
            { name: req.body.trainer_name_3 || '', role: req.body.trainer_role_3 || '', photoUrl: trainerPhoto3 },
          ],
        },
        facility: {
          title: req.body.facility_title || '',
          text: req.body.facility_text || '',
          images: facilityImages,
        },
        pricing: {
          title: req.body.pricing_title || '',
          text: req.body.pricing_text || '',
          tiers: [
            {
              name: req.body.tier_name_1 || '',
              price: req.body.tier_price_1 || '',
              period: req.body.tier_period_1 || '',
              stripePriceId: req.body.tier_stripe_price_1 || '',
              featured: req.body.tier_featured_1 === 'on',
              features: (req.body.tier_features_1 || '').split('\n').map((v) => v.trim()).filter(Boolean),
            },
            {
              name: req.body.tier_name_2 || '',
              price: req.body.tier_price_2 || '',
              period: req.body.tier_period_2 || '',
              stripePriceId: req.body.tier_stripe_price_2 || '',
              featured: req.body.tier_featured_2 === 'on',
              features: (req.body.tier_features_2 || '').split('\n').map((v) => v.trim()).filter(Boolean),
            },
            {
              name: req.body.tier_name_3 || '',
              price: req.body.tier_price_3 || '',
              period: req.body.tier_period_3 || '',
              stripePriceId: req.body.tier_stripe_price_3 || '',
              featured: req.body.tier_featured_3 === 'on',
              features: (req.body.tier_features_3 || '').split('\n').map((v) => v.trim()).filter(Boolean),
            },
          ],
        },
        testimonials: {
          title: req.body.testimonials_title || '',
          text: req.body.testimonials_text || '',
          items: [req.body.testimonial_1 || '', req.body.testimonial_2 || '', req.body.testimonial_3 || ''],
        },
        faq: {
          title: req.body.faq_title || '',
          items: [
            { question: req.body.faq_q_1 || '', answer: req.body.faq_a_1 || '' },
            { question: req.body.faq_q_2 || '', answer: req.body.faq_a_2 || '' },
            { question: req.body.faq_q_3 || '', answer: req.body.faq_a_3 || '' },
          ],
        },
        contact: {
          title: req.body.contact_title || '',
          text: req.body.contact_text || '',
          addressLine1: req.body.contact_address_1 || '',
          addressLine2: req.body.contact_address_2 || '',
          hours: req.body.contact_hours || '',
          phone: req.body.contact_phone || '',
          email: req.body.contact_email || '',
          mapEnabled: req.body.contact_map_enabled === 'on',
          mapEmbedUrl: req.body.contact_map_embed || '',
          mapLink: req.body.contact_map_link || '',
        },
        social: normalizeSocialLinks(parseSocialLinksFromBody(req.body)),
        footer: {
          copyright: req.body.footer_copyright || '',
        },
      };

      const content = await SiteContent.findOne();
      if (content) {
        await SiteContent.updateOne({ _id: content._id }, payload);
      } else {
        await SiteContent.create(payload);
      }
      return res.redirect('/admin');
    } catch (err) {
      const content = await SiteContent.findOne().lean();
      const perms = getAdminPermissions(req.session.admin);
      const posts = perms.includes('blog') ? await BlogPost.find().sort({ createdAt: -1 }).lean() : [];
      const messages = perms.includes('contact') ? await ContactMessage.find().sort({ createdAt: -1 }).lean() : [];
      const supportThreads = perms.includes('contact') ? groupSupportThreads(messages) : [];
      const admins = perms.includes('users') ? (await AdminUser.find().lean()).map(enrichAdminUser) : [];
      const revenue = perms.includes('analytics') ? await getMembershipRevenueSummary() : null;
      return res
        .status(400)
        .render('admin', {
          content,
          posts,
          messages,
          supportThreads,
          admins,
          revenue,
          roleOptions,
          permissionOptions,
          perms,
          currentAdmin: req.session.admin,
          info: null,
          error: 'Unable to save content.',
        });
    }
  }
);

app.post('/admin/posts', requirePermission('blog'), upload.single('coverImageFile'), async (req, res) => {
  const title = (req.body.title || '').trim();
  const excerpt = (req.body.excerpt || '').trim();
  const content = (req.body.content || '').trim();
  const tag = (req.body.tag || '').trim();
  const coverImage = req.file ? `/uploads/${req.file.filename}` : (req.body.coverImage || '').trim();
  const status = req.body.status === 'published' ? 'published' : 'draft';
  const slugInput = (req.body.slug || '').trim();

  if (!title || !excerpt || !content) {
    return res.redirect('/admin');
  }

  let slug = slugInput ? slugify(slugInput) : slugify(title);
  const existing = await BlogPost.findOne({ slug });
  if (existing) {
    slug = `${slug}-${Date.now().toString().slice(-4)}`;
  }

  await BlogPost.create({
    title,
    slug,
    excerpt,
    content,
    tag: tag || 'Training',
    coverImage,
    status,
    publishedAt: status === 'published' ? new Date() : null,
  });

  res.redirect('/admin');
});

app.post('/admin/posts/:id', requirePermission('blog'), upload.single('coverImageFile'), async (req, res) => {
  const post = await BlogPost.findById(req.params.id);
  if (!post) return res.redirect('/admin');

  const title = (req.body.title || '').trim();
  const excerpt = (req.body.excerpt || '').trim();
  const content = (req.body.content || '').trim();
  const tag = (req.body.tag || '').trim();
  const coverImage = req.file ? `/uploads/${req.file.filename}` : (req.body.coverImage || '').trim() || post.coverImage;
  const status = req.body.status === 'published' ? 'published' : 'draft';
  const slugInput = (req.body.slug || '').trim();

  let slug = slugInput ? slugify(slugInput) : slugify(title);
  if (slug !== post.slug) {
    const existing = await BlogPost.findOne({ slug });
    if (existing) {
      slug = `${slug}-${Date.now().toString().slice(-4)}`;
    }
  }

  await BlogPost.updateOne(
    { _id: post._id },
    {
      title,
      slug,
      excerpt,
      content,
      tag: tag || 'Training',
      coverImage,
      status,
      publishedAt: status === 'published' ? post.publishedAt || new Date() : null,
    }
  );

  res.redirect('/admin');
});

app.post('/admin/posts/:id/delete', requirePermission('blog'), async (req, res) => {
  await BlogPost.deleteOne({ _id: req.params.id });
  res.redirect('/admin');
});

const listen = (port, mode) =>
  new Promise((resolve) => {
    activeServer = app.listen(port, () => {
      console.log(`Server running on http://localhost:${port}`);
      console.log(`Database mode: ${mode}`);
      resolve(activeServer);
    });
  });

function buildSessionMiddleware(mongoUrl = '') {
  return session({
    name: 'ironline.sid',
    secret: sessionSecret,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    proxy: isProduction,
    store: mongoUrl
      ? MongoStore.create({
          mongoUrl,
          ttl: 60 * 60 * 24 * 7,
          touchAfter: 24 * 3600,
          autoRemove: 'native',
        })
      : undefined,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: isProduction,
      maxAge: 1000 * 60 * 60 * 24 * 7,
    },
  });
}

const connectMongoWithFallbacks = async () => {
  const candidates = getMongoUriCandidates(MONGODB_URI);
  let lastError = null;

  for (const candidate of candidates) {
    try {
      await mongoose.connect(candidate, {
        serverSelectionTimeoutMS: 3000,
      });
      connectedMongoUri = candidate;
      return candidate;
    } catch (err) {
      lastError = err;
      if (mongoose.connection.readyState !== 0) {
        try {
          await mongoose.disconnect();
        } catch (disconnectError) {
          // Ignore disconnect errors during fallback attempts.
        }
      }
    }
  }

  throw lastError || new Error('Unable to connect to MongoDB.');
};

const start = async (port = PORT) => {
  if (activeServer && activeServer.listening) {
    return activeServer;
  }

  const logReadiness = async () => {
    const deployment = await buildDeploymentReport();
    deployment.blockers.forEach((issue) => console.warn(`Deployment blocker: ${issue}`));
    deployment.warnings.forEach((issue) => console.warn(`Deployment warning: ${issue}`));
    if (isProduction && !deployment.ok) {
      throw new Error(`Production readiness check failed:\n- ${deployment.blockers.join('\n- ')}`);
    }
  };

  if (!MONGODB_URI) {
    console.warn('MONGODB_URI is not set. Starting in memory mode.');
    useMemoryModels();
    await ensureSiteContent();
    await ensureBlogSeed();
    await ensureAdminUser();
    await logReadiness();
    return listen(port, 'memory');
  }

  try {
    const mongoUrl = await connectMongoWithFallbacks();
    sessionMiddleware = buildSessionMiddleware(mongoUrl);
    console.log(`MongoDB Connected (${mongoUrl.replace(/\/\/.*@/, '//***:***@')})`);

    await ensureSiteContent();
    await ensureBlogSeed();
    await ensureAdminUser();
    await logReadiness();

    return listen(port, 'mongo');
  } catch (err) {
    console.warn(`MongoDB connection failed (${err.message}). Starting in memory mode.`);
    useMemoryModels();
    await ensureSiteContent();
    await ensureBlogSeed();
    await ensureAdminUser();
    await logReadiness();
    return listen(port, 'memory');
  }
};

if (require.main === module) {
  start();
}

module.exports = { app, start, buildDeploymentReport };
