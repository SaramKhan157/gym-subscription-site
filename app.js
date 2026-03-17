require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const session = require('express-session');
const MongoStore = require('connect-mongo');
const bcrypt = require('bcryptjs');
const nodemailer = require('nodemailer');
const multer = require('multer');
const path = require('path');
const fs = require('fs');

const Member = require('./models/Member');
const WebhookLog = require('./models/WebhookLog');
const ContactMessage = require('./models/ContactMessage');
const BlogPost = require('./models/BlogPost');
const SiteContent = require('./models/SiteContent');
const AdminUser = require('./models/AdminUser');
const MediaAsset = require('./models/MediaAsset');

const app = express();

const uploadDir = path.join(__dirname, 'public', 'uploads');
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
  fileFilter: (req, file, cb) => {
    if (file.mimetype && file.mimetype.startsWith('image/')) {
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

app.post('/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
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

app.use(express.static('public'));
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.set('view engine', 'ejs');

app.use(
  session({
    secret: process.env.SESSION_SECRET || 'change_me',
    resave: false,
    saveUninitialized: false,
    store: MongoStore.create({
      mongoUrl: process.env.MONGODB_URI,
      collectionName: 'sessions',
    }),
    cookie: {
      httpOnly: true,
      maxAge: 1000 * 60 * 60 * 24 * 7,
    },
  })
);

app.use((req, res, next) => {
  console.log(`${new Date().toISOString()} ${req.method} ${req.url}`);
  next();
});

const renderHome = async (req, res) => {
  const content = await SiteContent.findOne().lean();
  res.render('home', {
    priceText: process.env.STRIPE_PRICE_TEXT || '$29/month',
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
  res.render('signup', {
    priceText: process.env.STRIPE_PRICE_TEXT || '$29/month',
    canceled: req.query.canceled === '1',
  });
});

app.get('/login', (req, res) => {
  if (req.session.memberId) {
    return res.redirect('/account');
  }
  res.render('login', { error: null });
});

app.post('/login', async (req, res) => {
  const email = (req.body.email || '').trim().toLowerCase();
  const password = (req.body.password || '').trim();

  if (!email || !password) {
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

  req.session.memberId = member._id.toString();
  return res.redirect('/account');
});

app.post('/logout', (req, res) => {
  req.session.destroy(() => {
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
      res.clearCookie('connect.sid');
      res.redirect('/login');
    });
    return;
  }
  res.render('account', { member });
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

app.get('/health', (req, res) => {
  res.status(200).send('ok');
});

app.post('/create-checkout-session', async (req, res) => {
  const name = (req.body.name || '').trim();
  const email = (req.body.email || '').trim().toLowerCase();
  const password = (req.body.password || '').trim();

  if (!name || !email || !password) {
    return res.status(400).send('Please enter your full name, email, and password.');
  }
  if (password.length < 8) {
    return res.status(400).send('Password must be at least 8 characters long.');
  }

  try {
    const existing = await Member.findOne({ email });
    if (existing) {
      return res
        .status(409)
        .send('An account with this email already exists. Please sign in or use a different email.');
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const member = await Member.create({
      name,
      email,
      passwordHash,
      status: 'pending',
    });

    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      line_items: [{ price: process.env.STRIPE_PRICE_ID, quantity: 1 }],
      customer_email: email,
      client_reference_id: email,
      metadata: { name },
      success_url: `${req.protocol}://${req.get('host')}/success`,
      cancel_url: `${req.protocol}://${req.get('host')}/cancel?canceled=1`,
    });

    req.session.memberId = member._id.toString();
    return res.json({ url: session.url });
  } catch (err) {
    if (err && err.code === 11000) {
      return res
        .status(409)
        .send('An account with this email already exists. Please sign in or use a different email.');
    }
    return res.status(500).send('Error creating subscription: ' + err.message);
  }
});

app.post('/contact', async (req, res) => {
  const name = (req.body.name || '').trim();
  const email = (req.body.email || '').trim().toLowerCase();
  const message = (req.body.message || '').trim();

  if (!name || !email || !message) {
    return res.status(400).send('Please fill out all fields.');
  }
  if (message.length < 10) {
    return res.status(400).send('Message should be at least 10 characters.');
  }

  try {
    await ContactMessage.create({ name, email, message });

    if (mailer && process.env.CONTACT_EMAIL_TO) {
      try {
        await mailer.sendMail({
          to: process.env.CONTACT_EMAIL_TO,
          from: process.env.CONTACT_EMAIL_FROM || gmailUser,
          replyTo: email,
          subject: `New contact form message from ${name}`,
          text: `Name: ${name}\nEmail: ${email}\n\n${message}`,
        });
      } catch (mailError) {
        console.warn('Contact email failed:', mailError.message);
      }
    }
    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).send('Unable to send message right now.');
  }
});

const PORT = process.env.PORT || 3000;
const MONGODB_URI = process.env.MONGODB_URI;

const slugify = (value) =>
  value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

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
        { name: 'Essential', price: '$29', period: '/mo', featured: false, features: ['24/7 gym access', '2 classes per week', 'Starter program'] },
        { name: 'Performance', price: '$49', period: '/mo', featured: true, features: ['Unlimited classes', 'Coaching check-ins', 'Recovery zone access'] },
        { name: 'Elite', price: '$79', period: '/mo', featured: false, features: ['Personal training session', 'Nutrition guidance', 'Unlimited guest passes'] },
      ],
    },
    testimonials: {
      title: 'What members say',
      text: 'Real feedback from people who train with us every week.',
      items: [
        '"I finally feel consistent. The coaches are always around and the programming is solid."',
        '"Best gym culture in the city. The classes keep me motivated every time."',
        '"Recovery zone is a game changer. Worth every dollar."',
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
      addressLine2: 'Mon–Fri: 5am–10pm',
      hours: 'Sat–Sun: 7am–8pm',
      email: 'hello@ironline.com',
    },
    footer: { copyright: '© 2026 Ironline Athletics. All rights reserved.' },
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

const permissionsByRole = {
  owner: ['content', 'blog', 'media', 'contact', 'users'],
  editor: ['content', 'blog', 'media', 'contact'],
  blog: ['blog', 'media'],
  content: ['content', 'media'],
};

const getPermissions = (role) => permissionsByRole[role] || [];

const hasPermission = (req, perm) => {
  const role = req.session.admin && req.session.admin.role;
  return role && getPermissions(role).includes(perm);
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

app.post('/admin/login', async (req, res) => {
  const email = (req.body.email || '').trim().toLowerCase();
  const password = (req.body.password || '').trim();

  if (!email || !password) {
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

  req.session.admin = { id: admin._id.toString(), email: admin.email, role: admin.role || 'editor' };
  return res.redirect('/admin');
});

app.post('/admin/logout', (req, res) => {
  req.session.admin = null;
  res.redirect('/admin/login');
});

app.get('/admin', requireAdmin, async (req, res) => {
  const perms = getPermissions(req.session.admin.role);
  const content = perms.includes('content') ? await SiteContent.findOne().lean() : null;
  const posts = perms.includes('blog') ? await BlogPost.find().sort({ createdAt: -1 }).lean() : [];
  const messages = perms.includes('contact') ? await ContactMessage.find().sort({ createdAt: -1 }).lean() : [];
  const admins = perms.includes('users') ? await AdminUser.find().lean() : [];
  res.render('admin', { content, posts, messages, admins, perms, currentAdmin: req.session.admin, info: null, error: null });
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
  res.render('admin-media', { files, assets, folders, filter });
});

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
  const email = (req.body.email || '').trim().toLowerCase();
  const password = (req.body.password || '').trim();
  const role = ['owner', 'editor', 'blog', 'content'].includes(req.body.role) ? req.body.role : 'editor';

  if (!email || !password) {
    return res.redirect('/admin');
  }

  const passwordHash = await bcrypt.hash(password, 10);
  try {
    await AdminUser.create({ email, passwordHash, role });
  } catch (err) {
    // ignore duplicate errors for now
  }
  res.redirect('/admin');
});

app.post('/admin/users/:id', requireOwner, async (req, res) => {
  const user = await AdminUser.findById(req.params.id);
  if (!user) return res.redirect('/admin');

  const role = ['owner', 'editor', 'blog', 'content'].includes(req.body.role) ? req.body.role : 'editor';
  const password = (req.body.password || '').trim();

  const update = { role };
  if (password) {
    update.passwordHash = await bcrypt.hash(password, 10);
  }

  await AdminUser.updateOne({ _id: user._id }, update);
  res.redirect('/admin');
});

app.post('/admin/users/:id/delete', requireOwner, async (req, res) => {
  const user = await AdminUser.findById(req.params.id);
  if (!user) return res.redirect('/admin');

  const owners = await AdminUser.countDocuments({ role: 'owner' });
  if (user.role === 'owner' && owners <= 1) {
    return res.redirect('/admin');
  }

  await AdminUser.deleteOne({ _id: user._id });
  res.redirect('/admin');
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
              featured: req.body.tier_featured_1 === 'on',
              features: (req.body.tier_features_1 || '').split('\n').map((v) => v.trim()).filter(Boolean),
            },
            {
              name: req.body.tier_name_2 || '',
              price: req.body.tier_price_2 || '',
              period: req.body.tier_period_2 || '',
              featured: req.body.tier_featured_2 === 'on',
              features: (req.body.tier_features_2 || '').split('\n').map((v) => v.trim()).filter(Boolean),
            },
            {
              name: req.body.tier_name_3 || '',
              price: req.body.tier_price_3 || '',
              period: req.body.tier_period_3 || '',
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
          email: req.body.contact_email || '',
        },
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
      const posts = await BlogPost.find().sort({ createdAt: -1 }).lean();
      const messages = await ContactMessage.find().sort({ createdAt: -1 }).lean();
      return res.status(400).render('admin', { content, posts, messages, info: null, error: 'Unable to save content.' });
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

const start = async () => {
  if (!MONGODB_URI) {
    console.error('MONGODB_URI is not set.');
    process.exit(1);
  }

  try {
    await mongoose.connect(MONGODB_URI);
    console.log('MongoDB Connected');

    await ensureSiteContent();
    await ensureBlogSeed();
    await ensureAdminUser();

    app.listen(PORT, () => {
      console.log(`Server running on http://localhost:${PORT}`);
    });
  } catch (err) {
    console.error('MongoDB connection error:', err.message);
    process.exit(1);
  }
};

start();
