const express = require('express');
const session = require('express-session');
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const mongoose = require('mongoose');
try { require('dotenv').config(); } catch (_err) {}

const app = express();
const PORT = process.env.PORT || 3000;
const IS_VERCEL = !!process.env.VERCEL;
const REQUESTED_PERSIST_ROOT = process.env.PERSIST_ROOT || (IS_VERCEL ? '/tmp/itstime4tech' : __dirname);

function pickWritableRoot() {
  const candidates = [
    REQUESTED_PERSIST_ROOT,
    path.join(REQUESTED_PERSIST_ROOT, 'itstime4tech'),
    (IS_VERCEL ? '/tmp/itstime4tech' : __dirname),
    __dirname
  ];
  for (const root of candidates) {
    try {
      fs.mkdirSync(root, { recursive: true });
      fs.accessSync(root, fs.constants.W_OK);
      return root;
    } catch (_err) {}
  }
  return __dirname;
}

const PERSIST_ROOT = pickWritableRoot();
const DATA_DIR = path.join(PERSIST_ROOT, 'data');
const DB_PATH = path.join(DATA_DIR, 'db.json');
const UPLOADS_DIR = path.join(PERSIST_ROOT, 'uploads');
console.log('[storage] data =', DATA_DIR);
console.log('[storage] uploads =', UPLOADS_DIR);

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });


const OTP_TTL_MS = Number(process.env.OTP_TTL_MS || 10 * 60 * 1000);
const OTP_RESEND_COOLDOWN_MS = Number(process.env.OTP_RESEND_COOLDOWN_MS || 30 * 1000);
const OTP_MAX_ATTEMPTS = Number(process.env.OTP_MAX_ATTEMPTS || 5);
const OTP_EXPIRES_MS = Number(process.env.OTP_EXPIRES_MS || 10 * 60 * 1000);


function isStrongPassword(password) {
  const value = String(password || '');
  return /^(?=.*[A-Za-z])(?=.*\d)(?=.*[@#$])[A-Za-z\d@#$]{6,}$/.test(value);
}

function generateOtp() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

function maskEmail(email = '') {
  const value = String(email || '').trim();
  const at = value.indexOf('@');
  if (at <= 1) return value ? value[0] + '***' : '';
  return value.slice(0, 2) + '***' + value.slice(at);
}

function maskPhone(phone = '') {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length < 4) return '***';
  return '*'.repeat(Math.max(0, digits.length - 4)) + digits.slice(-4);
}



function getEmailDeliveryConfig() {
  return {
    brevoReady: !!process.env.BREVO_API_KEY,
    fromEmail: process.env.BREVO_FROM_EMAIL || process.env.BREVO_FROM_EMAIL || 'itstime4tech.org@gmail.com',
    fromName: process.env.BREVO_FROM_NAME || 'Itstime4Tech'
  };
}

async function sendBrevoEmail({ to, subject, text, html }) {
  const cfg = getEmailDeliveryConfig();
  if (!cfg.brevoReady) {
    throw new Error('Brevo API key is missing');
  }

  console.log('[email] sending via brevo to =', to);

  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'api-key': process.env.BREVO_API_KEY,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      sender: { email: cfg.fromEmail, name: cfg.fromName },
      to: [{ email: to }],
      subject,
      textContent: text,
      htmlContent: html
    })
  });

  const raw = await res.text();
  let data = {};
  try { data = raw ? JSON.parse(raw) : {}; } catch (_err) {}

  if (!res.ok) {
    console.error('[email] brevo error =', data || raw);
    throw new Error(data.message || raw || `Brevo request failed with status ${res.status}`);
  }

  console.log('[email] brevo sent ok');
  return { mode: 'brevo', data };
}

function getOtpDeliveryConfig() {
  const cfg = getEmailDeliveryConfig();
  return { smtpReady: cfg.brevoReady };
}

function isLocalOtpPreviewAllowed() {
  return false;
}

async function sendPurchaseAccessEmail(to, userName, productTitle, productType) {
  const cfg = getOtpDeliveryConfig();
  if (!cfg.smtpReady) {
    console.log(`[PURCHASE EMAIL][LOCAL TEST] ${to} -> ${productTitle}`);
    return { mode: 'console' };
  }

  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT),
    secure: String(process.env.SMTP_SECURE || '').toLowerCase() === 'true' || Number(process.env.SMTP_PORT) === 465,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS
    }
  });
  await transporter.sendMail({
    from: process.env.SMTP_FROM || process.env.SMTP_USER,
    to,
    subject: `Access granted for ${productTitle} | Itstime4Tech`,
    text: `Hi ${userName || 'Learner'}, your ${productType || 'product'} "${productTitle}" has been approved and added to your account. Open your dashboard to start learning with Itstime4Tech.`,
    html: `<div style="font-family:Arial,sans-serif;padding:20px"><h2>Itstime4Tech Access Granted 🎉</h2><p>Hi <b>${userName || 'Learner'}</b>,</p><p>Your <b>${productType || 'product'}</b> <b>${productTitle}</b> has been approved and added to your account.</p><p>You can now open your dashboard and start learning.</p><p><b>Keep learning. Keep growing. Build your future with Itstime4Tech 🚀</b></p></div>`
  });
  return { mode: 'smtp' };
}

async function sendAccountCreatedEmail(to, userName) {
  return sendBrevoEmail({
    to,
    subject: 'Your account has been created successfully | Itstime4Tech',
    text: `Hi ${userName || 'User'}, your Itstime4Tech account has been created successfully. Welcome aboard and keep building your future with confidence.`,
    html: `<div style="font-family:Arial,sans-serif;padding:20px"><h2>Account Created Successfully</h2><p>Hi <b>${userName || 'User'}</b>,</p><p>Your Itstime4Tech account has been created successfully.</p><p>Welcome aboard and keep building your future with confidence.</p></div>`
  });
}

async function sendPasswordResetOtpEmail(to, code) {
  return sendBrevoEmail({
    to,
    subject: 'Password reset OTP | Itstime4Tech',
    text: `Your Itstime4Tech password reset OTP is ${code}. It expires in 10 minutes.`,
    html: `<div style="font-family:Arial,sans-serif;padding:20px"><h2>Password Reset OTP</h2><p>Your password reset OTP is:</p><div style="font-size:32px;font-weight:700;letter-spacing:6px;margin:18px 0">${code}</div><p>This OTP expires in 10 minutes.</p></div>`
  });
}

async function sendPasswordResetSuccessEmail(to, userName) {
  return sendBrevoEmail({
    to,
    subject: 'Your password was changed successfully | Itstime4Tech',
    text: `Hi ${userName || 'User'}, your password has been changed successfully for your Itstime4Tech account. If this was not you, please contact support immediately.`,
    html: `<div style="font-family:Arial,sans-serif;padding:20px"><h2>Password Changed Successfully</h2><p>Hi <b>${userName || 'User'}</b>,</p><p>Your password has been changed successfully for your Itstime4Tech account.</p><p>If this was not you, please contact support immediately.</p></div>`
  });
}



function buildOtpMeta(code) {
  return {
    code,
    expires_at: Date.now() + OTP_TTL_MS,
    attempts_left: OTP_MAX_ATTEMPTS,
    last_sent_at: Date.now(),
    verified: false
  };
}

function pendingRegistrationResponse(pending) {
  const payload = {
    email_mask: maskEmail(pending.email),
    email_mode: pending.email_otp.delivery_mode,
    resend_cooldown_seconds: Math.ceil(OTP_RESEND_COOLDOWN_MS / 1000),
    expires_in_seconds: Math.ceil(Math.max(0, pending.email_otp.expires_at - Date.now()) / 1000)
  };
  return payload;
}


function normalizeProductType(type) {
  const t = String(type || '').trim().toLowerCase();
  if (t === 'tool' || t === 'tools') return 'tools';
  if (t === 'bundle') return 'bundle';
  if (t === 'course') return 'course';
  return 'course';
}

const DEFAULT_DB = {
  users: [],
  products: [
    {
      id: 1,
      type: 'course',
      title: 'Ethical Hacking Tools',
      slug: 'ethical-hacking-tools',
      description: 'Tools, workflows, recon basics and security research concepts in a premium hacker-style learning format.',
      price: 999,
      image: '/assets/bg.jpg',
      content_link: '#',
      status: 'active',
      created_at: '2026-04-08T00:00:00.000Z'
    },
    {
      id: 2,
      type: 'course',
      title: 'Python Programming',
      slug: 'python-programming',
      description: 'Python basics to automation projects with simple explanations and practical examples.',
      price: 699,
      image: '/assets/bg.jpg',
      content_link: '#',
      status: 'active',
      created_at: '2026-04-08T00:00:00.000Z'
    },
    {
      id: 3,
      type: 'bundle',
      title: 'Cyber Starter Bundle',
      slug: 'cyber-starter-bundle',
      description: 'Cyber, Linux and web basics together for a strong beginner-to-intermediate path.',
      price: 1499,
      image: '/assets/bg.jpg',
      content_link: '#',
      status: 'active',
      created_at: '2026-04-08T00:00:00.000Z'
    }
  ],
  payments: [],
  serial_requests: [],
  temp_register: []
};

let dbCache = null;
let dbInitPromise = null;
let AppStateModel = null;
let usingMongo = false;

const AppStateSchema = new mongoose.Schema({
  key: { type: String, unique: true, required: true },
  payload: { type: Object, required: true }
}, { minimize: false });

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function normalizeDb(current = {}) {
  const db = {
    users: Array.isArray(current.users) ? current.users : [],
    products: Array.isArray(current.products) ? current.products : clone(DEFAULT_DB.products),
    payments: Array.isArray(current.payments) ? current.payments : [],
    serial_requests: Array.isArray(current.serial_requests) ? current.serial_requests : [],
    temp_register: Array.isArray(current.temp_register) ? current.temp_register : []
  };

  db.serial_requests = db.serial_requests.map(item => ({
    price: 0,
    payment_status: '',
    payment_utr: '',
    payment_submitted_at: '',
    support_file_title: '',
    support_file_link: '',
    ...item
  }));

  db.users = db.users.map(user => ({
    security_question: '',
    security_answer_hash: '',
    email_verified: !!user.email_verified,
    mobile_verified: user.mobile_verified !== false,
    ...user
  }));

  return db;
}

function ensureDbFileLocal() {
  if (!fs.existsSync(DB_PATH)) {
    fs.writeFileSync(DB_PATH, JSON.stringify(DEFAULT_DB, null, 2));
    return;
  }
  try {
    const current = JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
    fs.writeFileSync(DB_PATH, JSON.stringify(normalizeDb(current), null, 2));
  } catch (_err) {
    fs.writeFileSync(DB_PATH, JSON.stringify(DEFAULT_DB, null, 2));
  }
}

function ensureAdminRecord(db) {
  const username = process.env.ADMIN_USERNAME || 'admin';
  const password = process.env.ADMIN_PASSWORD || 'admin123';
  let admin = db.users.find(u => u.username === username || u.is_admin);
  const hash = bcrypt.hashSync(password, 10);

  if (!admin) {
    admin = {
      id: nextId(db.users),
      name: 'Itstime4Tech Admin',
      mobile: '',
      email: `${username}@itstime4tech.local`,
      gender: 'Other',
      username,
      password_hash: hash,
      security_question: 'Admin access phrase',
      security_answer_hash: bcrypt.hashSync('itstime4tech', 10),
      is_admin: true,
      is_blocked: false,
      created_at: new Date().toISOString()
    };
    db.users.push(admin);
  } else {
    admin.username = username;
    admin.name = admin.name || 'Itstime4Tech Admin';
    admin.email = admin.email || `${username}@itstime4tech.local`;
    admin.is_admin = true;
    admin.is_blocked = false;
    admin.password_hash = hash;
    admin.security_question = admin.security_question || 'Admin access phrase';
    admin.security_answer_hash = admin.security_answer_hash || bcrypt.hashSync('itstime4tech', 10);
  }
}

async function initDb() {
  if (dbCache) return dbCache;
  if (dbInitPromise) return dbInitPromise;

  dbInitPromise = (async () => {
    let db = clone(DEFAULT_DB);

    if (process.env.MONGO_URI) {
      if (mongoose.connection.readyState === 0) {
        await mongoose.connect(process.env.MONGO_URI, {
          dbName: process.env.MONGO_DB_NAME || undefined
        });
      }
      AppStateModel = mongoose.models.AppState || mongoose.model('AppState', AppStateSchema);
      const existing = await AppStateModel.findOne({ key: 'main' }).lean();
      db = normalizeDb(existing && existing.payload ? existing.payload : DEFAULT_DB);
      ensureAdminRecord(db);
      await AppStateModel.findOneAndUpdate(
        { key: 'main' },
        { key: 'main', payload: db },
        { upsert: true, setDefaultsOnInsert: true }
      );
      usingMongo = true;
      console.log('[db] mongo mode enabled');
    } else {
      ensureDbFileLocal();
      db = normalizeDb(JSON.parse(fs.readFileSync(DB_PATH, 'utf8')));
      ensureAdminRecord(db);
      fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2));
      usingMongo = false;
      console.log('[db] local file mode enabled');
    }

    dbCache = db;
    return dbCache;
  })();

  try {
    return await dbInitPromise;
  } finally {
    dbInitPromise = null;
  }
}

function readDb() {
  return normalizeDb(clone(dbCache || DEFAULT_DB));
}

async function writeDb(db) {
  const normalized = normalizeDb(db);
  ensureAdminRecord(normalized);
  dbCache = normalized;

  if (usingMongo && AppStateModel) {
    await AppStateModel.findOneAndUpdate(
      { key: 'main' },
      { key: 'main', payload: normalized },
      { upsert: true, setDefaultsOnInsert: true }
    );
  } else {
    fs.writeFileSync(DB_PATH, JSON.stringify(normalized, null, 2));
  }
}


function cleanupTempRegisters(db) {
  db.temp_register = Array.isArray(db.temp_register) ? db.temp_register : [];
  const now = Date.now();
  db.temp_register = db.temp_register.filter(item => Number(item.expires_at || 0) > now);
}

function nextId(items) {
  return items.length ? Math.max(...items.map(item => Number(item.id) || 0)) + 1 : 1;
}

function slugify(text = '') {
  return text.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
}

function normalizeSecurityAnswer(value = '') {
  return String(value).trim().toLowerCase();
}


async function sendRegisterOtpEmail(to, code) {
  return sendBrevoEmail({
    to,
    subject: 'Account Verification OTP | Itstime4Tech',
    text: `Your account verification OTP is ${code}.`,
    html: `<div style="font-family:Arial,sans-serif;padding:20px"><h2>Account Verification OTP</h2><p>Your OTP is:</p><div style="font-size:32px;font-weight:700;letter-spacing:6px;margin:18px 0">${code}</div><p>Please enter this OTP to complete your account creation.</p></div>`
  });
}

async function sendLoginOtpEmail(to, code) {
  return sendBrevoEmail({
    to,
    subject: 'Login OTP | Itstime4Tech',
    text: `Your login OTP is ${code}.`,
    html: `<div style="font-family:Arial,sans-serif;padding:20px"><h2>Login OTP</h2><p>Your OTP is:</p><div style="font-size:32px;font-weight:700;letter-spacing:6px;margin:18px 0">${code}</div><p>Please enter this OTP to complete your sign-in.</p></div>`
  });
}

async function sendPasswordResetOtpEmail(to, code) {
  return sendBrevoEmail({
    to,
    subject: 'Password Reset OTP | Itstime4Tech',
    text: `Your password reset OTP is ${code}. It expires in 10 minutes.`,
    html: `<div style="font-family:Arial,sans-serif;padding:20px"><h2>Password Reset OTP</h2><p>Your password reset OTP is:</p><div style="font-size:32px;font-weight:700;letter-spacing:6px;margin:18px 0">${code}</div><p>This OTP expires in 10 minutes.</p></div>`
  });
}

async function sendPasswordResetSuccessEmail(to, userName) {
  return sendBrevoEmail({
    to,
    subject: 'Your Password Was Changed Successfully | Itstime4Tech',
    text: `Hi ${userName || 'User'}, your password has been changed successfully for your Itstime4Tech account.`,
    html: `<div style="font-family:Arial,sans-serif;padding:20px"><h2>Password Changed Successfully</h2><p>Hi <b>${userName || 'User'}</b>,</p><p>Your password has been changed successfully for your Itstime4Tech account.</p><p>If this was not you, please contact support immediately.</p></div>`
  });
}

async function sendAccountCreatedEmail(to, userName) {
  return sendBrevoEmail({
    to,
    subject: 'Your Account Has Been Created Successfully | Itstime4Tech',
    text: `Hi ${userName || 'User'}, your Itstime4Tech account has been created successfully.`,
    html: `<div style="font-family:Arial,sans-serif;padding:20px"><h2>Account Created Successfully</h2><p>Hi <b>${userName || 'User'}</b>,</p><p>Your Itstime4Tech account has been created successfully.</p><p>Welcome aboard and keep building your future with confidence.</p></div>`
  });
}

async function sendPurchaseSubmittedEmail(to, userName, productTitle, amount) {
  return sendBrevoEmail({
    to,
    subject: 'Your Purchase Request Was Submitted | Itstime4Tech',
    text: `Hi ${userName || 'User'}, your purchase request for ${productTitle} has been submitted successfully. Amount: ₹${amount}.`,
    html: `<div style="font-family:Arial,sans-serif;padding:20px"><h2>Purchase Request Submitted</h2><p>Hi <b>${userName || 'User'}</b>,</p><p>Your purchase request for <b>${productTitle}</b> has been submitted successfully.</p><p>Amount: <b>₹${amount}</b></p><p>We will review your payment shortly.</p></div>`
  });
}

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(session({
  secret: process.env.SESSION_SECRET || 'itstime4tech_secret_change_me',
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax' }
}));

app.use(async (_req, _res, next) => {
  try {
    await initDb();
    next();
  } catch (err) {
    console.error('[db] init failed', err);
    _res.status(500).json({ error: 'Database initialization failed' });
  }
});


const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }
});

function fileToDataUrl(file) {
  if (!file || !file.buffer) return '';
  const mime = file.mimetype || 'image/png';
  return `data:${mime};base64,${file.buffer.toString('base64')}`;
}

app.use('/uploads', express.static(UPLOADS_DIR));
app.use(express.static(path.join(__dirname, 'public')));

function requireAuth(req, res, next) {
  if (!req.session.user) return res.status(401).json({ error: 'Login required' });
  next();
}

function requireAdmin(req, res, next) {
  if (!req.session.admin) {
    return res.status(403).json({ error: 'Admin access required' });
  }
  next();
}

app.get('/api/session', async (req, res) => {
  res.json({ user: req.session.user || null, admin: !!req.session.admin });
});

app.post('/api/register/validate-field', async (req, res) => {
  const { field, value, username, email, mobile } = req.body || {};
  const db = readDb();

  if (field === 'email') {
    const normalizedEmail = String(value || '').trim().toLowerCase();
    if (!normalizedEmail) return res.status(400).json({ error: 'Enter your email address first' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) return res.status(400).json({ error: 'Enter a valid email address' });
    const exists = db.users.some(u => String(u.email || '').toLowerCase() === normalizedEmail);
    if (exists) return res.status(400).json({ error: 'This email address is already registered' });
    return res.json({ message: 'Email looks good and is available', valid: true });
  }

  if (field === 'mobile') {
    const normalizedMobile = String(value || '').trim();
    if (!normalizedMobile) return res.status(400).json({ error: 'Enter your mobile number first' });
    if (!/^\+?[0-9]{10,15}$/.test(normalizedMobile)) return res.status(400).json({ error: 'Enter a valid mobile number' });
    const exists = db.users.some(u => String(u.mobile || '').trim() === normalizedMobile);
    if (exists) return res.status(400).json({ error: 'This mobile number is already registered' });
    return res.json({ message: 'Mobile number looks good and is available', valid: true });
  }

  if (field === 'username') {
    const normalizedUser = String(value || '').trim();
    if (!normalizedUser) return res.status(400).json({ error: 'Enter your username first' });
    if (!/^[a-zA-Z0-9_]{3,20}$/.test(normalizedUser)) return res.status(400).json({ error: 'Username must be 3 to 20 characters and use only letters, numbers, or underscore' });
    const exists = db.users.some(u => String(u.username || '').toLowerCase() === normalizedUser.toLowerCase());
    if (exists) return res.status(400).json({ error: 'This username is already taken' });
    return res.json({ message: 'Username is available', valid: true });
  }

  const normalizedUser = String(username || '').trim();
  const normalizedEmail = String(email || '').trim().toLowerCase();
  const normalizedMobile = String(mobile || '').trim();
  if (!normalizedUser || !normalizedEmail || !normalizedMobile) {
    return res.status(400).json({ error: 'Username, email, and mobile number are required' });
  }
  if (!/^[a-zA-Z0-9_]{3,20}$/.test(normalizedUser)) return res.status(400).json({ error: 'Username must be 3 to 20 characters and use only letters, numbers, or underscore' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) return res.status(400).json({ error: 'Enter a valid email address' });
  if (!/^\+?[0-9]{10,15}$/.test(normalizedMobile)) return res.status(400).json({ error: 'Enter a valid mobile number' });

  const exists = db.users.find(u => String(u.username || '').toLowerCase() === normalizedUser.toLowerCase() || String(u.email || '').toLowerCase() === normalizedEmail || String(u.mobile || '').trim() === normalizedMobile);
  if (exists) return res.status(400).json({ error: 'Username, email, or mobile number already exists' });
  return res.json({ message: 'All registration details are valid', valid: true });
});

app.post('/api/register/otp/start', async (req, res) => {
  try {
    const {
      name = '',
      mobile = '',
      email = '',
      gender = '',
      username = '',
      password = '',
      security_question = '',
      security_answer = ''
    } = req.body || {};

    if (!name || !mobile || !email || !username || !password || !security_question || !security_answer) {
      return res.status(400).json({ error: 'Please fill all required fields, including email and password recovery details' });
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const normalizedUsername = String(username).trim().toLowerCase();
    const normalizedMobile = String(mobile).trim();

    const db = readDb();
    cleanupTempRegisters(db);

    if (db.users.some(u => String(u.email || '').trim().toLowerCase() === normalizedEmail)) {
      return res.status(400).json({ error: 'Email already exists' });
    }
    if (db.users.some(u => String(u.username || '').trim().toLowerCase() === normalizedUsername)) {
      return res.status(400).json({ error: 'Username already exists' });
    }
    if (db.users.some(u => String(u.mobile || '').trim() === normalizedMobile)) {
      return res.status(400).json({ error: 'Mobile number already exists' });
    }

    const emailCode = generateOtp();
    const expiresAt = Date.now() + OTP_EXPIRES_MS;

    db.temp_register = db.temp_register.filter(item =>
      String(item.email || '').trim().toLowerCase() !== normalizedEmail &&
      String(item.username || '').trim().toLowerCase() !== normalizedUsername
    );

    db.temp_register.push({
      name: String(name).trim(),
      mobile: normalizedMobile,
      email: normalizedEmail,
      gender: String(gender || '').trim(),
      username: String(username).trim(),
      password,
      security_question: String(security_question).trim(),
      security_answer: String(security_answer).trim(),
      email_otp: emailCode,
      expires_at: expiresAt,
      created_at: new Date().toISOString()
    });

    await writeDb(db);

    try {
      const result = await sendRegisterOtpEmail(normalizedEmail, emailCode);
      return res.json({
        message: 'OTP sent to your email. Please check your inbox.',
        email_mask: maskEmail(normalizedEmail),
        email_mode: result.mode,
        expires_in_seconds: Math.round((expiresAt - Date.now()) / 1000)
      });
    } catch (err) {
      console.error('OTP send error', err);
      return res.status(500).json({ error: `Unable to send the email OTP right now. Please check your Brevo email settings. ${err && err.message ? `(${err.message})` : ''}`.trim() });
    }
  } catch (err) {
    console.error('register otp start error', err);
    return res.status(500).json({ error: 'Unable to start registration right now' });
  }
});

app.post('/api/register/otp/resend', async (req, res) => {
  const db = readDb();
  cleanupTempRegisters(db);

  const { email } = req.body || {};
  const normalizedEmail = String(email || '').trim().toLowerCase();
  let pending = null;

  if (normalizedEmail) {
    pending = (db.temp_register || []).find(item => String(item.email || '').trim().toLowerCase() === normalizedEmail);
  } else if ((db.temp_register || []).length) {
    pending = db.temp_register[db.temp_register.length - 1];
  }

  if (!pending) {
    return res.status(400).json({ error: 'Registration session expired. Please register again.' });
  }

  pending.email_otp = generateOtp();
  pending.expires_at = Date.now() + OTP_EXPIRES_MS;
  await writeDb(db);

  try {
    const result = await sendRegisterOtpEmail(pending.email, pending.email_otp);
    return res.json({
      message: 'OTP resent successfully.',
      email_mask: maskEmail(pending.email),
      email_mode: result.mode,
      expires_in_seconds: Math.round((pending.expires_at - Date.now()) / 1000)
    });
  } catch (err) {
    console.error('OTP resend error', err);
    return res.status(500).json({ error: `Unable to resend the email OTP right now. Please check your Brevo email settings. ${err && err.message ? `(${err.message})` : ''}`.trim() });
  }
});

app.post('/api/register/otp/verify', async (req, res) => {
  try {
    const { email_otp, email } = req.body || {};
    const db = readDb();
    cleanupTempRegisters(db);

    const normalizedEmail = String(email || '').trim().toLowerCase();
    let pending = null;
    if (normalizedEmail) {
      pending = (db.temp_register || []).find(item => String(item.email || '').trim().toLowerCase() === normalizedEmail);
    }
    if (!pending && (db.temp_register || []).length) {
      pending = db.temp_register[db.temp_register.length - 1];
    }

    if (!pending) {
      return res.status(400).json({ error: 'Registration session expired. Please register again.' });
    }

    if (Date.now() > Number(pending.expires_at || 0)) {
      db.temp_register = db.temp_register.filter(item => String(item.email || '').trim().toLowerCase() !== String(pending.email || '').trim().toLowerCase());
      await writeDb(db);
      return res.status(400).json({ error: 'OTP expired. Please request a new one.' });
    }

    if (String(email_otp || '').trim() !== String(pending.email_otp || '').trim()) {
      return res.status(400).json({ error: 'Invalid email OTP' });
    }

    const normalizedPendingEmail = String(pending.email || '').trim().toLowerCase();
    const normalizedPendingUsername = String(pending.username || '').trim().toLowerCase();
    const normalizedPendingMobile = String(pending.mobile || '').trim();

    if (db.users.some(u => String(u.email || '').trim().toLowerCase() === normalizedPendingEmail)) {
      return res.status(400).json({ error: 'Email already exists' });
    }
    if (db.users.some(u => String(u.username || '').trim().toLowerCase() === normalizedPendingUsername)) {
      return res.status(400).json({ error: 'Username already exists' });
    }
    if (db.users.some(u => String(u.mobile || '').trim() === normalizedPendingMobile)) {
      return res.status(400).json({ error: 'Mobile number already exists' });
    }

    const user = {
      id: nextId(db.users),
      name: pending.name,
      mobile: pending.mobile,
      email: pending.email,
      gender: pending.gender || 'Other',
      username: pending.username,
      password_hash: bcrypt.hashSync(String(pending.password), 10),
      security_question: pending.security_question || '',
      security_answer_hash: bcrypt.hashSync(normalizeSecurityAnswer(pending.security_answer || ''), 10),
      is_admin: false,
      is_blocked: false,
      email_verified: true,
      mobile_verified: true,
      created_at: new Date().toISOString(),
      access_products: []
    };

    db.users.push(user);
    db.temp_register = db.temp_register.filter(item => String(item.email || '').trim().toLowerCase() !== normalizedPendingEmail);
    await writeDb(db);

    try {
      await sendAccountCreatedEmail(user.email, user.name || user.username);
    } catch (_err) {}

    req.session.user_id = user.id;
    return res.json({
      message: 'Registration successful',
      user: publicUser(user)
    });
  } catch (err) {
    console.error('register otp verify error', err);
    return res.status(500).json({ error: 'Unable to complete registration right now' });
  }
});

app.get('/api/register/otp/status', async (_req, res) => {
  const db = readDb();
  cleanupTempRegisters(db);
  await writeDb(db);
  const pending = (db.temp_register || []).length ? db.temp_register[db.temp_register.length - 1] : null;
  if (!pending) {
    return res.json({ pending: false });
  }
  return res.json({
    pending: true,
    email_mask: maskEmail(pending.email),
    email_mode: 'brevo'
  });
});

app.post('/api/register', async (req, res) => {
  return res.status(410).json({ error: 'Direct registration has been replaced with email OTP verification. Please use the updated register form.' });
});

app.post('/api/admin/login', async (req, res) => {
  const { username, password } = req.body || {};
  const inputUser = String(username || '').trim().toLowerCase();
  const inputPass = String(password || '');

  const envUser = String(process.env.ADMIN_USERNAME || 'admin').trim().toLowerCase();
  const envPass = String(process.env.ADMIN_PASSWORD || 'Sunita#2007');

  const db = readDb();
  const admin = db.users.find(u => u.is_admin && String(u.username || '').trim().toLowerCase() === inputUser);

  const envMatch = inputUser === envUser && inputPass === envPass;
  const dbMatch = !!(admin && admin.password_hash && bcrypt.compareSync(inputPass, admin.password_hash));

  if (!envMatch && !dbMatch) {
    return res.status(400).json({ error: 'Wrong admin username or password' });
  }

  const adminUser = admin || {
    id: 0,
    name: 'Itstime4Tech Admin',
    username: process.env.ADMIN_USERNAME || 'admin',
    email: `${process.env.ADMIN_USERNAME || 'admin'}@itstime4tech.local`,
    is_admin: true,
    is_blocked: false,
    mobile: '',
    gender: 'Other'
  };

  req.session.admin = true;
  req.session.admin_user = publicUser(adminUser);
  return res.json({ message: 'Admin login successful', admin: true });
});


// LOGIN OTP SYSTEM
const loginOtpStore = {};

function loginOtpResponse(meta, email) {
  return {
    email_mask: maskEmail(email),
    resend_cooldown_seconds: Math.ceil(OTP_RESEND_COOLDOWN_MS / 1000),
    expires_in_seconds: Math.ceil(Math.max(0, meta.expires_at - Date.now()) / 1000)
  };
}

app.post('/api/login/send-otp', async (req, res) => {
  const { username, password } = req.body || {};
  const db = readDb();
  const user = db.users.find(u => u.username.toLowerCase() === String(username || '').trim().toLowerCase());
  if (!user) return res.status(400).json({ error: 'User not found' });
  if (user.is_admin) return res.status(400).json({ error: 'Please use the separate admin login panel' });
  if (user.is_blocked) return res.status(403).json({ error: 'This account has been blocked by the admin' });

  const hash = user.password_hash || '';
  if (!hash || !bcrypt.compareSync(String(password || ''), hash)) {
    return res.status(400).json({ error: 'Wrong password' });
  }

  const existing = loginOtpStore[user.username];
  if (existing && Date.now() - Number(existing.last_sent_at || 0) < OTP_RESEND_COOLDOWN_MS) {
    return res.status(429).json({ error: `Please wait ${Math.ceil((OTP_RESEND_COOLDOWN_MS - (Date.now() - existing.last_sent_at)) / 1000)} seconds before requesting another login OTP` });
  }

  const otp = generateOtp();
  const meta = buildOtpMeta(otp);
  loginOtpStore[user.username] = { ...meta, email: user.email };

  try {
    await sendLoginOtpEmail(user.email, otp);
    return res.json({ message: 'Login OTP sent to your email', username: user.username, ...loginOtpResponse(meta, user.email) });
  } catch (err) {
    console.error('Login OTP send error', err);
    delete loginOtpStore[user.username];
    return res.status(500).json({ error: 'Unable to send login OTP right now. Please check SMTP settings.' });
  }
});

app.post('/api/login/resend-otp', async (req, res) => {
  const { username } = req.body || {};
  const db = readDb();
  const user = db.users.find(u => u.username.toLowerCase() === String(username || '').trim().toLowerCase());
  if (!user) return res.status(400).json({ error: 'User not found' });

  const existing = loginOtpStore[user.username];
  if (!existing) return res.status(400).json({ error: 'Login OTP session expired. Please start login again.' });
  if (Date.now() - Number(existing.last_sent_at || 0) < OTP_RESEND_COOLDOWN_MS) {
    return res.status(429).json({ error: `Please wait ${Math.ceil((OTP_RESEND_COOLDOWN_MS - (Date.now() - existing.last_sent_at)) / 1000)} seconds before requesting another login OTP` });
  }

  const otp = generateOtp();
  const meta = buildOtpMeta(otp);
  loginOtpStore[user.username] = { ...meta, email: user.email };

  try {
    await sendLoginOtpEmail(user.email, otp);
    return res.json({ message: 'Login OTP resent to your email', username: user.username, ...loginOtpResponse(meta, user.email) });
  } catch (err) {
    console.error('Login OTP resend error', err);
    return res.status(500).json({ error: 'Unable to resend login OTP right now. Please try again later.' });
  }
});

app.post('/api/login/verify', async (req, res) => {
  const { username, otp } = req.body || {};
  const db = readDb();
  const user = db.users.find(u => u.username.toLowerCase() === String(username || '').trim().toLowerCase());
  if (!user) return res.status(400).json({ error: 'User not found' });
  if (user.is_admin) return res.status(400).json({ error: 'Please use the separate admin login panel' });
  if (user.is_blocked) return res.status(403).json({ error: 'This account has been blocked by the admin' });

  const meta = loginOtpStore[user.username];
  if (!meta) return res.status(400).json({ error: 'Login OTP session expired. Please request a fresh OTP.' });
  if (Date.now() > meta.expires_at) {
    delete loginOtpStore[user.username];
    return res.status(400).json({ error: 'Login OTP expired. Please request a fresh OTP.' });
  }
  if (meta.attempts_left <= 0) {
    delete loginOtpStore[user.username];
    return res.status(429).json({ error: 'Too many incorrect OTP attempts. Please request a fresh OTP.' });
  }
  if (String(otp || '').trim() !== String(meta.code)) {
    meta.attempts_left -= 1;
    return res.status(400).json({ error: 'Wrong OTP' });
  }

  req.session.user = publicUser(user);
  delete loginOtpStore[user.username];
  return res.json({ message: 'Login successful', user: publicUser(user) });
});

app.post('/api/login', async (req, res) => {
  const { username, password } = req.body;
  const db = readDb();
  const user = db.users.find(u => u.username.toLowerCase() === String(username || '').trim().toLowerCase());
  if (!user) return res.status(400).json({ error: 'User not found' });
  if (user.is_admin) return res.status(400).json({ error: 'Please use the separate admin login panel' });
  if (user.is_blocked) return res.status(403).json({ error: 'This account has been blocked by the admin' });
  const hash = user.password_hash || '';
  if (!hash || !bcrypt.compareSync(password, hash)) {
    return res.status(400).json({ error: 'Wrong password' });
  }
  req.session.user = publicUser(user);
  res.json({ message: 'Login successful', user: req.session.user });
});

app.post('/api/admin/logout', async (req, res) => {
  req.session.admin = null;
  req.session.admin_user = null;
  res.json({ message: 'Admin logged out' });
});

app.post('/api/logout', async (req, res) => {
  req.session.destroy(() => res.json({ message: 'Logged out' }));
});

app.post('/api/forgot-password/question', async (req, res) => {
  const { login } = req.body;
  const value = String(login || '').trim().toLowerCase();
  if (!value) return res.status(400).json({ error: 'Please enter your username or email' });
  const db = readDb();
  const user = db.users.find(u => !u.is_admin && (u.username.toLowerCase() === value || String(u.email).toLowerCase() === value));
  if (!user) return res.status(404).json({ error: 'Account not found' });
  if (!user.security_question || !user.security_answer_hash) {
    return res.status(400).json({ error: 'Password recovery is not configured for this account yet' });
  }
  res.json({
    message: 'Security question loaded',
    username: user.username,
    question: user.security_question,
    mask: `${user.email.slice(0,2)}***${user.email.includes('@') ? user.email.slice(user.email.indexOf('@')) : ''}`
  });
});

app.post('/api/forgot-password/reset', async (req, res) => {
  const { username, answer, new_password } = req.body;
  if (!username || !answer || !new_password) {
    return res.status(400).json({ error: 'Please complete all password reset fields' });
  }
  if (String(new_password).length < 6) {
    return res.status(400).json({ error: 'New password must be at least 6 characters long' });
  }
  const db = readDb();
  const user = db.users.find(u => !u.is_admin && u.username.toLowerCase() === String(username).trim().toLowerCase());
  if (!user) return res.status(404).json({ error: 'Account not found' });
  if (user.is_blocked) return res.status(403).json({ error: 'This account is blocked. Contact the admin.' });
  const ok = user.security_answer_hash && bcrypt.compareSync(normalizeSecurityAnswer(answer), user.security_answer_hash);
  if (!ok) return res.status(400).json({ error: 'Security answer is incorrect' });
  user.password_hash = bcrypt.hashSync(String(new_password), 10);
  await writeDb(db);
  res.json({ message: 'Password reset successful. You can now log in.' });
});

app.get('/api/products', async (req, res) => {
  const db = readDb();
  const type = String(req.query.type || '').trim().toLowerCase();
  const q = (req.query.q || '').toLowerCase();

  let items = db.products.filter(p => p.status === 'active');

  if (type) {
    items = items.filter(p => {
      const t = String(p.type || '').trim().toLowerCase();
      if (type === 'tools' || type === 'tool') return t === 'tools' || t === 'tool';
      if (type === 'bundle') return t === 'bundle';
      if (type === 'course') return t === 'course';
      return t === type;
    });
  }

  if (q) {
    items = items.filter(p => `${p.title} ${p.description}`.toLowerCase().includes(q));
  }

  items.sort((a, b) => Number(b.id) - Number(a.id));
  res.json(items);
});

app.get('/api/tools', async (_req, res) => {
  const db = readDb();
  const items = db.products
    .filter(p => p.status === 'active' && String(p.type || '').trim().toLowerCase() === 'tools')
    .sort((a, b) => Number(b.id) - Number(a.id));
  res.json(items);
});

app.get('/api/bundles', async (_req, res) => {
  const db = readDb();
  const items = db.products
    .filter(p => p.status === 'active' && String(p.type || '').trim().toLowerCase() === 'bundle')
    .sort((a, b) => Number(b.id) - Number(a.id));
  res.json(items);
});

app.get('/api/products/:id', async (req, res) => {
  const db = readDb();
  const item = db.products.find(p => String(p.id) === String(req.params.id));
  if (!item) return res.status(404).json({ error: 'Product not found' });
  res.json(item);
});

app.get('/api/my-dashboard', requireAuth, async (req, res) => {
  const db = readDb();
  const user = db.users.find(u => u.id === req.session.user.id);
  const payments = db.payments
    .filter(p => p.user_id === req.session.user.id)
    .map(p => ({ ...p, product: db.products.find(prod => prod.id === p.product_id) || null }))
    .sort((a, b) => Number(b.id) - Number(a.id));
  const owned = payments.filter(p => p.status === 'Approved');
  const serial_requests = (db.serial_requests || []).filter(r => r.user_id === req.session.user.id).sort((a, b) => Number(b.id) - Number(a.id));
  res.json({ user: publicUser(user), payments, owned, serial_requests });
});

app.post('/api/payments', requireAuth, async (req, res) => {
  const { product_id, utr, payer_name } = req.body;
  if (!product_id || !utr || !payer_name) {
    return res.status(400).json({ error: 'All payment fields are required' });
  }
  const db = readDb();
  const product = db.products.find(p => String(p.id) === String(product_id) && p.status === 'active');
  if (!product) return res.status(404).json({ error: 'Product not found' });

  const cleanedUtr = String(utr).trim();
  if (cleanedUtr.length < 6) return res.status(400).json({ error: 'Please enter a valid UTR number' });
  const duplicateUtr = db.payments.find(p => String(p.utr).toLowerCase() === cleanedUtr.toLowerCase());
  if (duplicateUtr) return res.status(400).json({ error: 'This UTR number has already been submitted' });

  const existingOpenPayment = db.payments.find(p => p.user_id === req.session.user.id && p.product_id === product.id && p.status === 'Submitted');
  if (existingOpenPayment) return res.status(400).json({ error: 'A payment for this product is already pending review' });

  const payment = {
    id: nextId(db.payments),
    user_id: req.session.user.id,
    product_id: product.id,
    utr: cleanedUtr,
    payer_name: String(payer_name).trim(),
    amount: Number(product.price),
    status: 'Submitted',
    submitted_at: new Date().toISOString(),
    source: 'user'
  };
  db.payments.push(payment);
  await writeDb(db);

  try {
    if (user.email && product) {
      sendPurchaseSubmittedEmail(user.email, user.name || user.username, product.title || 'your product', payment.amount).catch(() => {});
    }
  } catch (_err) {}

  res.json({ message: 'Payment submitted successfully' });
});



app.post('/api/serial-check-requests', requireAuth, async (req, res) => {
  const { serial_number, note } = req.body || {};
  const serial = String(serial_number || '').trim();
  if (!serial) return res.status(400).json({ error: 'Serial number is required' });
  const db = readDb();
  db.serial_requests = Array.isArray(db.serial_requests) ? db.serial_requests : [];
  db.serial_requests.push({
    id: nextId(db.serial_requests),
    user_id: req.session.user.id,
    serial_number: serial,
    note: String(note || '').trim(),
    status: 'Submitted',
    created_at: new Date().toISOString()
  });
  await writeDb(db);
  res.json({ message: 'Device check request submitted successfully' });
});

app.get('/api/admin/overview', requireAdmin, async (req, res) => {
  const db = readDb();
  const products = [...db.products].sort((a, b) => Number(b.id) - Number(a.id));
  const payments = db.payments.map(p => ({
    ...p,
    user: db.users.find(u => u.id === p.user_id) || null,
    product: db.products.find(prod => prod.id === p.product_id) || null
  })).sort((a, b) => Number(b.id) - Number(a.id));
  const users = db.users.filter(u => !u.is_admin).sort((a, b) => Number(b.id) - Number(a.id)).map(u => sanitizeUserAdminView(u, db));
  const serial_requests = (db.serial_requests || []).map(r => ({
    ...r,
    user: db.users.find(u => u.id === r.user_id) || null
  })).sort((a, b) => Number(b.id) - Number(a.id));
  res.json({
    products,
    payments,
    users,
    serial_requests,
    stats: {
      users: db.users.filter(u => !u.is_admin).length,
      blockedUsers: db.users.filter(u => !u.is_admin && u.is_blocked).length,
      products: db.products.length,
      submitted: db.payments.filter(p => p.status === 'Submitted').length,
      approved: db.payments.filter(p => p.status === 'Approved').length,
      revenue: db.payments.filter(p => p.status === 'Approved').reduce((sum, p) => sum + Number(p.amount || 0), 0)
    }
  });
});

app.post('/api/admin/products', requireAdmin, upload.single('image'), async (req, res) => {
  let { type, title, description, price, content_link, image_url } = req.body;
  type = normalizeProductType(type);
  if (!type || !title || price === undefined || price === null || String(price).trim() === '') {
    return res.status(400).json({ error: 'Type, title and price are required' });
  }
  const parsedPrice = Number(price);
  if (!Number.isFinite(parsedPrice) || parsedPrice < 0) {
    return res.status(400).json({ error: 'Please enter a valid price' });
  }
  const db = readDb();
  let slug = slugify(title);
  if (db.products.some(p => p.slug === slug)) slug += '-' + Date.now();
  const image = req.file ? fileToDataUrl(req.file) : (String(image_url || '').trim() || '/assets/bg.jpg');
  const product = {
    id: nextId(db.products),
    type,
    title: String(title).trim(),
    slug,
    description: String(description || '').trim(),
    price: parsedPrice,
    image,
    content_link: String(content_link || '').trim() || '#',
    status: 'active',
    created_at: new Date().toISOString()
  };
  db.products.push(product);
  await writeDb(db);
  res.json({ message: 'Product added', product });
});

app.put('/api/admin/products/:id', requireAdmin, upload.single('image'), async (req, res) => {
  const db = readDb();
  const product = db.products.find(p => String(p.id) === String(req.params.id));
  if (!product) return res.status(404).json({ error: 'Product not found' });
  let { type, title, description, price, content_link, image_url, status } = req.body;
  type = type !== undefined ? normalizeProductType(type) : type;
  if (title !== undefined) {
    const cleanTitle = String(title).trim();
    if (cleanTitle) {
      product.title = cleanTitle;
      const candidateSlug = slugify(cleanTitle);
      if (candidateSlug && !db.products.some(p => p.id !== product.id && p.slug === candidateSlug)) product.slug = candidateSlug;
    }
  }
  if (type !== undefined) product.type = type;
  if (description !== undefined) product.description = String(description).trim();
  if (price !== undefined && String(price).trim() !== '') {
    const parsed = Number(price);
    if (!Number.isFinite(parsed) || parsed < 0) return res.status(400).json({ error: 'Please enter a valid price' });
    product.price = parsed;
  }
  if (content_link !== undefined) product.content_link = String(content_link).trim() || '#';
  if (status !== undefined) product.status = status === 'inactive' ? 'inactive' : 'active';
  if (req.file) product.image = fileToDataUrl(req.file);
  else if (image_url !== undefined) {
    const cleanedImage = String(image_url).trim();
    if (cleanedImage) product.image = cleanedImage;
  }
  product.updated_at = new Date().toISOString();
  await writeDb(db);
  res.json({ message: 'Product updated', product });
});

app.delete('/api/admin/products/:id', requireAdmin, async (req, res) => {
  const db = readDb();
  const id = String(req.params.id);
  db.products = db.products.filter(p => String(p.id) !== id);
  db.payments = db.payments.filter(p => String(p.product_id) !== id);
  await writeDb(db);
  res.json({ message: 'Product deleted' });
});

app.put('/api/admin/payments/:id/status', requireAdmin, async (req, res) => {
  const { status } = req.body;
  const db = readDb();
  const payment = db.payments.find(p => String(p.id) === String(req.params.id));
  if (!payment) return res.status(404).json({ error: 'Payment not found' });

  payment.status = status === 'Approved' ? 'Approved' : (status === 'Submitted' ? 'Submitted' : 'Rejected');
  await writeDb(db);

  if (payment.status === 'Approved') {
    try {
      const user = db.users.find(u => u.id === payment.user_id);
      const product = db.products.find(prod => prod.id === payment.product_id);
      if (user && product && user.email) {
        await sendPurchaseAccessEmail(user.email, user.name || user.username, product.title, product.type);
      }
    } catch (err) {
      console.log('Purchase approval email failed');
    }
  }

  res.json({ message: 'Payment updated' });
});

app.delete('/api/admin/payments/:id', requireAdmin, async (req, res) => {
  const db = readDb();
  db.payments = db.payments.filter(p => String(p.id) !== String(req.params.id));
  await writeDb(db);
  res.json({ message: 'Payment deleted' });
});

app.put('/api/admin/users/:id', requireAdmin, async (req, res) => {
  const db = readDb();
  const user = db.users.find(u => String(u.id) === String(req.params.id) && !u.is_admin);
  if (!user) return res.status(404).json({ error: 'User not found' });
  const { name, email, mobile, gender, password, is_blocked, security_question, security_answer } = req.body;
  if (name !== undefined) user.name = String(name).trim();
  if (email !== undefined) user.email = String(email).trim().toLowerCase();
  if (mobile !== undefined) user.mobile = String(mobile).trim();
  if (gender !== undefined) user.gender = String(gender).trim();
  if (security_question !== undefined) user.security_question = String(security_question).trim();
  if (security_answer !== undefined && String(security_answer).trim()) {
    user.security_answer_hash = bcrypt.hashSync(normalizeSecurityAnswer(security_answer), 10);
  }
  if (typeof is_blocked === 'boolean') user.is_blocked = is_blocked;
  if (password !== undefined && String(password).trim()) user.password_hash = bcrypt.hashSync(String(password), 10);
  await writeDb(db);
  res.json({ message: 'User updated' });
});

app.delete('/api/admin/users/:id', requireAdmin, async (req, res) => {
  const db = readDb();
  const id = Number(req.params.id);
  db.users = db.users.filter(u => u.id !== id || u.is_admin);
  db.payments = db.payments.filter(p => p.user_id !== id);
  await writeDb(db);
  res.json({ message: 'User deleted' });
});

app.post('/api/admin/users/:id/access', requireAdmin, async (req, res) => {
  const { product_id } = req.body;
  const db = readDb();
  const user = db.users.find(u => String(u.id) === String(req.params.id) && !u.is_admin);
  if (!user) return res.status(404).json({ error: 'User not found' });
  const product = db.products.find(p => String(p.id) === String(product_id));
  if (!product) return res.status(404).json({ error: 'Product not found' });
  const existing = db.payments.find(p => p.user_id === user.id && p.product_id === product.id && p.status === 'Approved');
  if (existing) return res.status(400).json({ error: 'This user already has access to that product' });

  db.payments.push({
    id: nextId(db.payments),
    user_id: user.id,
    product_id: product.id,
    utr: `MANUAL-${Date.now()}`,
    payer_name: 'Admin Access',
    amount: Number(product.price),
    status: 'Approved',
    submitted_at: new Date().toISOString(),
    source: 'admin'
  });
  await writeDb(db);

  try {
    if (user.email) {
      await sendPurchaseAccessEmail(user.email, user.name || user.username, product.title, product.type);
    }
  } catch (err) {
    console.log('Manual access email failed');
  }

  res.json({ message: 'Access assigned successfully' });
});

app.delete('/api/admin/users/:id/access/:productId', requireAdmin, async (req, res) => {
  const db = readDb();
  const userId = Number(req.params.id);
  const productId = Number(req.params.productId);
  db.payments = db.payments.filter(p => !(p.user_id === userId && p.product_id === productId && p.status === 'Approved'));
  await writeDb(db);
  res.json({ message: 'Access removed successfully' });
});



app.put('/api/admin/serial-requests/:id', requireAdmin, async (req, res) => {
  const db = readDb();
  db.serial_requests = Array.isArray(db.serial_requests) ? db.serial_requests : [];
  const item = db.serial_requests.find(r => String(r.id) === String(req.params.id));
  if (!item) return res.status(404).json({ error: 'Serial request not found' });

  const { status, price, support_file_title, support_file_link } = req.body || {};
  if (status !== undefined) item.status = String(status).trim() || item.status;
  if (price !== undefined && String(price).trim() !== '') item.price = Number(price) || 0;
  if (support_file_title !== undefined) item.support_file_title = String(support_file_title).trim();
  if (support_file_link !== undefined) item.support_file_link = String(support_file_link).trim();
  item.updated_at = new Date().toISOString();
  await writeDb(db);
  res.json({ message: 'Serial request updated successfully' });
});


app.post('/api/serial-requests/:id/payment', requireAuth, async (req, res) => {
  const db = readDb();
  const item = (db.serial_requests || []).find(r => String(r.id) === String(req.params.id) && r.user_id === req.session.user.id);
  if (!item) return res.status(404).json({ error: 'Serial request not found' });

  const utr = String((req.body || {}).utr || '').trim();
  if (!utr) return res.status(400).json({ error: 'Enter UTR number' });
  if (!(Number(item.price) > 0)) return res.status(400).json({ error: 'Payment amount is not set by admin yet' });

  item.payment_utr = utr;
  item.payment_status = 'Submitted';
  item.payment_submitted_at = new Date().toISOString();
  item.updated_at = new Date().toISOString();
  await writeDb(db);
  res.json({ message: 'Serial payment submitted successfully' });
});


app.post('/api/forgot-password', async (req, res) => {
  const { identifier } = req.body || {};
  const id = String(identifier || '').trim().toLowerCase();
  if (!id) return res.status(400).json({ error: 'Enter username or email' });

  const db = readDb();
  const user = db.users.find(u =>
    !u.is_admin &&
    (String(u.username || '').trim().toLowerCase() === id ||
     String(u.email || '').trim().toLowerCase() === id)
  );

  if (!user || !user.email) {
    return res.status(404).json({ error: 'User not found with that username/email' });
  }

  const code = generateOtp();
  req.session.passwordReset = {
    user_id: user.id,
    username: user.username,
    email: String(user.email || '').trim().toLowerCase(),
    otp: {
      code,
      expires_at: Date.now() + OTP_EXPIRES_MS,
      attempts_left: OTP_MAX_ATTEMPTS
    }
  };

  try {
    await sendPasswordResetOtpEmail(user.email, code);
  } catch (_err) {}

  res.json({ message: 'Password reset OTP sent to your email', username: user.username, email: user.email });
});

app.post('/api/forgot-password/resend', async (req, res) => {
  const pending = req.session.passwordReset;
  if (!pending) return res.status(400).json({ error: 'Password reset session expired. Start again.' });

  const db = readDb();
  const user = db.users.find(u => u.id === pending.user_id && !u.is_admin);
  if (!user || !user.email) return res.status(404).json({ error: 'User not found' });

  const code = generateOtp();
  pending.otp = {
    code,
    expires_at: Date.now() + OTP_EXPIRES_MS,
    attempts_left: OTP_MAX_ATTEMPTS
  };
  req.session.passwordReset = pending;

  try {
    await sendPasswordResetOtpEmail(user.email, code);
  } catch (_err) {}

  res.json({ message: 'Password reset OTP resent successfully' });
});

app.post('/api/reset-password', async (req, res) => {
  const pending = req.session.passwordReset;
  if (!pending) return res.status(400).json({ error: 'Password reset session expired. Start again.' });

  const { otp, new_password } = req.body || {};
  if (!otp) return res.status(400).json({ error: 'Enter OTP' });
  if (!isStrongPassword(new_password)) return res.status(400).json({ error: 'Password must include letters, numbers, and @ or # or $' });

  if (Date.now() > pending.otp.expires_at) {
    return res.status(400).json({ error: 'OTP expired. Please resend and try again.' });
  }
  if (pending.otp.attempts_left <= 0) {
    return res.status(429).json({ error: 'Too many wrong OTP attempts. Please resend a fresh OTP.' });
  }
  if (String(otp).trim() !== String(pending.otp.code)) {
    pending.otp.attempts_left -= 1;
    req.session.passwordReset = pending;
    return res.status(400).json({ error: 'Invalid OTP' });
  }

  const db = readDb();
  const user = db.users.find(u => u.id === pending.user_id && !u.is_admin);
  if (!user) {
    delete req.session.passwordReset;
    return res.status(404).json({ error: 'User not found' });
  }

  user.password_hash = bcrypt.hashSync(String(new_password), 10);
  await writeDb(db);

  try {
    if (user.email) {
      sendPasswordResetSuccessEmail(user.email, user.name || user.username).catch(() => {});
    }
  } catch (_err) {}

  delete req.session.passwordReset;
  res.json({ message: 'Password reset successful. You can now log in.' });
});


app.get('/api/settings', async (_req, res) => {
  res.json({
    brand: 'Itstime4Tech',
    logo: '/assets/itstime4techlogo.png',
    support_email: 'itstime4tech.org@gmail.com',
    payment_qr: '/assets/payment.png',
    payment_upi: 'paytmqr5ikl08@ptys',
    upi: 'paytmqr5ikl08@ptys',
    serial_payment_upi: 'paytmqr5ikl08@ptys',
    serial_payment_name: 'Itstime4Tech',
    qrImage: '/assets/payment.png'
  });
});

app.get('*', (req, res, next) => {
  const requested = path.join(__dirname, 'public', req.path);
  if (fs.existsSync(requested) && fs.statSync(requested).isFile()) return res.sendFile(requested);
  if (req.path.startsWith('/api/')) return next();
  return res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Itstime4Tech server running on http://localhost:${PORT}`);
  });
}

module.exports = app;
