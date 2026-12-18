// Shop backend: public catalogue + cash-on-delivery orders + admin API.
const express = require('express');
const multer = require('multer');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { db, getSettings, tx, DATA_DIR } = require('./db');

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production' || !!process.env.RAILWAY_ENVIRONMENT;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || (IS_PROD ? '' : 'change-me');
if (!ADMIN_PASSWORD || (IS_PROD && ADMIN_PASSWORD.length < 8)) {
  console.error('ADMIN_PASSWORD must be set (at least 8 characters) when running online. Refusing to start.');
  process.exit(1);
}
if (ADMIN_PASSWORD === 'change-me') {
  console.warn('WARNING: using default admin password "change-me". Set ADMIN_PASSWORD before going live.');
}
// Secret for signing logins. Kept in the data folder so people stay logged in across restarts.
const SECRET = process.env.SESSION_SECRET || (() => {
  const f = path.join(DATA_DIR, 'session-secret');
  try { return fs.readFileSync(f, 'utf8').trim(); } catch (e) {}
  const s = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(f, s, { mode: 0o600 });
  return s;
})();

const CATEGORIES = ['Human Hair', 'Wigs', 'Skincare', 'Beauty Equipment'];
const STATUSES = ['pending', 'confirmed', 'out_for_delivery', 'delivered', 'cancelled'];

const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1); // behind the host's HTTPS proxy: use the real visitor IP
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'SAMEORIGIN' });
  // Send visitors to HTTPS when the host tells us they came in over HTTP.
  if (IS_PROD && req.get('x-forwarded-proto') === 'http') return res.redirect(301, 'https://' + req.get('host') + req.originalUrl);
  next();
});
app.get('/healthz', (req, res) => { db.prepare('SELECT 1').get(); res.json({ ok: true }); });
app.use(express.json({ limit: '100kb' }));
app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '30d', immutable: true }));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1h' }));

// ---------- helpers ----------
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const int = (v) => (Number.isInteger(Number(v)) ? Number(v) : NaN);

// Accepts 07XXXXXXXX, 7XXXXXXXX, +2567XXXXXXXX, 2567XXXXXXXX (spaces/dashes allowed). Returns 07XXXXXXXX.
function normalizePhone(raw) {
  const d = String(raw || '').replace(/[\s\-()]/g, '').replace(/^\+/, '');
  let m;
  if ((m = d.match(/^2567(\d{8})$/))) return '07' + m[1];
  if ((m = d.match(/^07(\d{8})$/))) return '07' + m[1];
  if ((m = d.match(/^7(\d{8})$/))) return '07' + m[1];
  return null;
}

function newOrderCode() {
  // Short, easy to read over the phone: e.g. GB-4K7Q2
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  let s = '';
  for (const b of crypto.randomBytes(5)) s += alphabet[b % alphabet.length];
  return 'GB-' + s;
}

function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const mac = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  return `${body}.${mac}`;
}
function verify(token) {
  const [body, mac] = String(token || '').split('.');
  if (!body || !mac) return null;
  const expect = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  if (mac.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expect))) return null;
  const p = JSON.parse(Buffer.from(body, 'base64url').toString());
  return p.exp > Date.now() ? p : null;
}
function requireAdmin(req, res, next) {
  const tok = (req.get('authorization') || '').replace(/^Bearer /, '');
  const p = verify(tok);
  if (!p || p.role !== 'admin') return bad(res, 'Please log in again.', 401);
  next();
}
function requireCustomer(req, res, next) {
  const tok = (req.get('authorization') || '').replace(/^Bearer /, '');
  const p = verify(tok);
  const c = p && p.role === 'customer' && db.prepare('SELECT id, name, phone FROM customers WHERE id = ?').get(p.cid);
  if (!c || p.v !== passVersion(c.id)) return bad(res, 'Please log in.', 401);
  req.customer = c;
  next();
}

// Passwords: scrypt with a random salt.
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return salt + ':' + crypto.scryptSync(pw, salt, 32).toString('hex');
}
function checkPassword(pw, stored) {
  const [salt, hash] = String(stored).split(':');
  const got = crypto.scryptSync(pw, salt, 32);
  return got.length === Buffer.from(hash, 'hex').length && crypto.timingSafeEqual(got, Buffer.from(hash, 'hex'));
}
// Changing a password logs out old sessions: the token carries a short fingerprint of the hash.
function passVersion(cid) {
  const r = db.prepare('SELECT pass_hash FROM customers WHERE id = ?').get(cid);
  return r ? crypto.createHash('sha256').update(r.pass_hash).digest('hex').slice(0, 8) : null;
}
function customerToken(cid) {
  return sign({ role: 'customer', cid, v: passVersion(cid), exp: Date.now() + 90 * 24 * 3600 * 1000 });
}

// Simple brute-force guard: at most 10 failed logins per key per 15 minutes.
const failures = new Map();
function tooManyFailures(key) {
  const f = failures.get(key);
  if (!f || f.until < Date.now()) return false;
  return f.n >= 10;
}
function noteFailure(key) {
  const f = failures.get(key);
  if (!f || f.until < Date.now()) failures.set(key, { n: 1, until: Date.now() + 15 * 60 * 1000 });
  else f.n++;
}

function orderWithItems(o) {
  if (!o) return null;
  o.items = db.prepare('SELECT product_id, name, price, qty FROM order_items WHERE order_id = ?').all(o.id);
  return o;
}

function deliveryFeeFor(subtotal, s = getSettings()) {
  const free = Number(s.free_delivery_over || 0);
  if (free > 0 && subtotal >= free) return 0;
  return Number(s.delivery_fee || 0);
}

// ---------- public API ----------
app.get('/api/settings', (req, res) => {
  const s = getSettings();
  res.json({ ...s, categories: CATEGORIES });
});

app.get('/api/products', (req, res) => {
  const where = ['active = 1'];
  const args = [];
  if (req.query.category) { where.push('category = ?'); args.push(String(req.query.category)); }
  if (req.query.q) { where.push('(name LIKE ? OR description LIKE ?)'); const q = `%${String(req.query.q).slice(0, 60)}%`; args.push(q, q); }
  const rows = db.prepare(
    `SELECT id, name, category, description, price, image, stock FROM products WHERE ${where.join(' AND ')} ORDER BY stock = 0, created_at DESC, id DESC`
  ).all(...args);
  res.json(rows);
});

app.get('/api/products/:id', (req, res) => {
  const p = db.prepare('SELECT id, name, category, description, price, image, stock FROM products WHERE id = ? AND active = 1').get(int(req.params.id));
  if (!p) return bad(res, 'Product not found', 404);
  res.json(p);
});

// ---------- customer accounts ----------
app.post('/api/auth/register', (req, res) => {
  const b = req.body || {};
  const name = str(b.name, 80);
  const phone = normalizePhone(b.phone);
  const pw = typeof b.password === 'string' ? b.password : '';
  if (!name) return bad(res, 'Please enter your name.');
  if (!phone) return bad(res, 'Please enter a valid Ugandan phone number, e.g. 0772 123456.');
  if (pw.length < 6 || pw.length > 100) return bad(res, 'Password must be at least 6 characters.');
  if (db.prepare('SELECT 1 FROM customers WHERE phone = ?').get(phone)) return bad(res, 'This phone number already has an account. Please log in.', 409);
  const r = db.prepare('INSERT INTO customers (name, phone, pass_hash) VALUES (?, ?, ?)').run(name, phone, hashPassword(pw));
  const id = Number(r.lastInsertRowid);
  res.status(201).json({ token: customerToken(id), customer: { id, name, phone } });
});

app.post('/api/auth/login', (req, res) => {
  const b = req.body || {};
  const phone = normalizePhone(b.phone);
  const pw = typeof b.password === 'string' ? b.password : '';
  const key = 'c:' + (phone || req.ip);
  if (tooManyFailures(key)) return bad(res, 'Too many tries. Please wait 15 minutes or call the shop.', 429);
  const c = phone && db.prepare('SELECT * FROM customers WHERE phone = ?').get(phone);
  if (!c || !checkPassword(pw, c.pass_hash)) { noteFailure(key); return bad(res, 'Wrong phone number or password.', 401); }
  failures.delete(key);
  res.json({ token: customerToken(c.id), customer: { id: c.id, name: c.name, phone: c.phone } });
});

app.get('/api/me', requireCustomer, (req, res) => res.json(req.customer));

app.put('/api/me/password', requireCustomer, (req, res) => {
  const b = req.body || {};
  const c = db.prepare('SELECT pass_hash FROM customers WHERE id = ?').get(req.customer.id);
  if (!checkPassword(String(b.current || ''), c.pass_hash)) return bad(res, 'Current password is wrong.', 401);
  const pw = typeof b.password === 'string' ? b.password : '';
  if (pw.length < 6 || pw.length > 100) return bad(res, 'New password must be at least 6 characters.');
  db.prepare('UPDATE customers SET pass_hash = ? WHERE id = ?').run(hashPassword(pw), req.customer.id);
  res.json({ token: customerToken(req.customer.id) });
});

app.get('/api/my/orders', requireCustomer, (req, res) => {
  const rows = db.prepare('SELECT id, code, area, address, subtotal, delivery_fee, total, status, created_at FROM orders WHERE customer_id = ? ORDER BY id DESC LIMIT 50').all(req.customer.id);
  res.json(rows.map(orderWithItems));
});

// ---------- chat (one conversation per customer) ----------
// Messages come with the attached product (if any) so both sides can show it.
const MSG_SELECT = `SELECT m.id, m.sender, m.body, m.created_at, m.product_id,
  p.name AS product_name, p.price AS product_price, p.image AS product_image
  FROM messages m LEFT JOIN products p ON p.id = m.product_id`;
app.get('/api/chat', requireCustomer, (req, res) => {
  const after = Math.max(0, int(req.query.after) || 0);
  const rows = db.prepare(`${MSG_SELECT} WHERE m.customer_id = ? AND m.id > ? ORDER BY m.id LIMIT 200`).all(req.customer.id, after);
  db.prepare("UPDATE messages SET read = 1 WHERE customer_id = ? AND sender = 'shop' AND read = 0").run(req.customer.id);
  res.json(rows);
});
app.get('/api/chat/unread', requireCustomer, (req, res) => {
  res.json({ unread: db.prepare("SELECT COUNT(*) n FROM messages WHERE customer_id = ? AND sender = 'shop' AND read = 0").get(req.customer.id).n });
});
app.post('/api/chat', requireCustomer, (req, res) => {
  const body = str((req.body || {}).body, 1000);
  if (!body) return bad(res, 'Type a message first.');
  let productId = null;
  if ((req.body || {}).product_id != null) {
    productId = int(req.body.product_id);
    if (!db.prepare('SELECT 1 FROM products WHERE id = ? AND active = 1').get(productId)) return bad(res, 'That product is no longer available.');
  }
  const recent = db.prepare("SELECT COUNT(*) n FROM messages WHERE customer_id = ? AND sender = 'customer' AND created_at > datetime('now', '-1 minute')").get(req.customer.id).n;
  if (recent >= 20) return bad(res, 'You are sending messages too fast. Please wait a moment.', 429);
  const r = db.prepare("INSERT INTO messages (customer_id, sender, body, product_id) VALUES (?, 'customer', ?, ?)").run(req.customer.id, body, productId);
  res.status(201).json(db.prepare(`${MSG_SELECT} WHERE m.id = ?`).get(Number(r.lastInsertRowid)));
});

// ---------- orders ----------
app.post('/api/orders', requireCustomer, (req, res) => {
  const b = req.body || {};
  const name = str(b.name, 80) || req.customer.name;
  const phone = normalizePhone(b.phone || req.customer.phone);
  const area = str(b.area, 80);
  const address = str(b.address, 300);
  const notes = str(b.notes, 500);
  if (!name) return bad(res, 'Please enter your name.');
  if (!phone) return bad(res, 'Please enter a valid Ugandan phone number, e.g. 0772 123456.');
  if (!area) return bad(res, 'Please enter your area (e.g. Ntinda, Kololo).');
  if (!address) return bad(res, 'Please describe where to deliver (street, building or landmark).');
  if (!Array.isArray(b.items) || b.items.length === 0) return bad(res, 'Your cart is empty.');
  if (b.items.length > 50) return bad(res, 'Too many items in one order.');

  // Merge duplicate lines, validate quantities.
  const wanted = new Map();
  for (const it of b.items) {
    const id = int(it && it.id), qty = int(it && it.qty);
    if (!(id > 0) || !(qty > 0) || qty > 99) return bad(res, 'Invalid item in cart.');
    wanted.set(id, (wanted.get(id) || 0) + qty);
  }

  try {
    const order = tx(() => {
      const lines = [];
      let subtotal = 0;
      for (const [id, qty] of wanted) {
        const p = db.prepare('SELECT id, name, price, stock FROM products WHERE id = ? AND active = 1').get(id);
        if (!p) throw new UserError('One of the products in your cart is no longer available. Please refresh.');
        if (p.stock < qty) throw new UserError(p.stock === 0 ? `"${p.name}" is sold out.` : `Only ${p.stock} of "${p.name}" left in stock.`);
        lines.push({ ...p, qty });
        subtotal += p.price * qty;
      }
      const fee = deliveryFeeFor(subtotal);
      let code;
      do { code = newOrderCode(); } while (db.prepare('SELECT 1 FROM orders WHERE code = ?').get(code));
      const r = db.prepare(
        `INSERT INTO orders (code, customer_id, customer_name, phone, area, address, notes, subtotal, delivery_fee, total)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(code, req.customer.id, name, phone, area, address, notes, subtotal, fee, subtotal + fee);
      const oid = Number(r.lastInsertRowid);
      const insItem = db.prepare('INSERT INTO order_items (order_id, product_id, name, price, qty) VALUES (?, ?, ?, ?, ?)');
      const decStock = db.prepare('UPDATE products SET stock = stock - ? WHERE id = ?');
      for (const l of lines) { insItem.run(oid, l.id, l.name, l.price, l.qty); decStock.run(l.qty, l.id); }
      return orderWithItems(db.prepare('SELECT * FROM orders WHERE id = ?').get(oid));
    });
    res.status(201).json(order);
  } catch (e) {
    if (e instanceof UserError) return bad(res, e.message, 409);
    console.error(e);
    bad(res, 'Something went wrong. Please try again.', 500);
  }
});
class UserError extends Error {}

// Customers track an order with code + phone (phone acts as a simple check).
app.get('/api/orders/track', (req, res) => {
  const code = str(req.query.code, 20).toUpperCase();
  const phone = normalizePhone(req.query.phone);
  if (!code || !phone) return bad(res, 'Enter your order code and phone number.');
  const o = db.prepare('SELECT id, code, customer_name, area, subtotal, delivery_fee, total, status, created_at FROM orders WHERE code = ? AND phone = ?').get(code, phone);
  if (!o) return bad(res, 'No order found with that code and phone number.', 404);
  res.json(orderWithItems(o));
});

// ---------- admin API ----------
app.post('/api/admin/login', (req, res) => {
  const pw = String((req.body || {}).password || '');
  if (tooManyFailures('admin:' + req.ip)) return bad(res, 'Too many tries. Please wait 15 minutes.', 429);
  const a = crypto.createHash('sha256').update(pw).digest();
  const b = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
  if (!crypto.timingSafeEqual(a, b)) { noteFailure('admin:' + req.ip); return bad(res, 'Wrong password.', 401); }
  failures.delete('admin:' + req.ip);
  res.json({ token: sign({ role: 'admin', exp: Date.now() + 7 * 24 * 3600 * 1000 }) });
});

const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (req, file, cb) => {
      const ext = ({ 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' })[file.mimetype];
      cb(null, crypto.randomBytes(12).toString('hex') + ext);
    },
  }),
  limits: { fileSize: 3 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, ['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)),
});

app.post('/api/admin/upload', requireAdmin, upload.single('image'), (req, res) => {
  if (!req.file) return bad(res, 'Please choose a JPG, PNG or WEBP image under 3 MB.');
  res.json({ url: '/uploads/' + req.file.filename });
});

function readProduct(b) {
  const p = {
    name: str(b.name, 120),
    category: str(b.category, 40),
    description: str(b.description, 2000),
    price: int(b.price),
    image: str(b.image, 4000),
    stock: int(b.stock),
    active: b.active === false || b.active === 0 ? 0 : 1,
  };
  if (!p.name) return [null, 'Name is required.'];
  if (!CATEGORIES.includes(p.category)) return [null, 'Choose a category.'];
  if (!(p.price >= 0)) return [null, 'Price must be a whole number of shillings.'];
  if (!(p.stock >= 0)) return [null, 'Stock must be 0 or more.'];
  return [p, null];
}

app.get('/api/admin/products', requireAdmin, (req, res) => {
  res.json(db.prepare('SELECT * FROM products ORDER BY id DESC').all());
});
app.post('/api/admin/products', requireAdmin, (req, res) => {
  const [p, err] = readProduct(req.body || {});
  if (err) return bad(res, err);
  const r = db.prepare('INSERT INTO products (name, category, description, price, image, stock, active) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(p.name, p.category, p.description, p.price, p.image, p.stock, p.active);
  res.status(201).json(db.prepare('SELECT * FROM products WHERE id = ?').get(Number(r.lastInsertRowid)));
});
app.put('/api/admin/products/:id', requireAdmin, (req, res) => {
  const [p, err] = readProduct(req.body || {});
  if (err) return bad(res, err);
  const r = db.prepare('UPDATE products SET name=?, category=?, description=?, price=?, image=?, stock=?, active=? WHERE id=?')
    .run(p.name, p.category, p.description, p.price, p.image, p.stock, p.active, int(req.params.id));
  if (!r.changes) return bad(res, 'Product not found', 404);
  res.json(db.prepare('SELECT * FROM products WHERE id = ?').get(int(req.params.id)));
});
// "Delete" hides the product so old orders still make sense.
app.delete('/api/admin/products/:id', requireAdmin, (req, res) => {
  db.prepare('UPDATE products SET active = 0 WHERE id = ?').run(int(req.params.id));
  res.json({ ok: true });
});

app.get('/api/admin/orders', requireAdmin, (req, res) => {
  const args = [];
  let where = '';
  if (STATUSES.includes(req.query.status)) { where = 'WHERE status = ?'; args.push(req.query.status); }
  const rows = db.prepare(`SELECT * FROM orders ${where} ORDER BY id DESC LIMIT 200`).all(...args);
  res.json(rows.map(orderWithItems));
});

app.put('/api/admin/orders/:id/status', requireAdmin, (req, res) => {
  const status = String((req.body || {}).status || '');
  if (!STATUSES.includes(status)) return bad(res, 'Unknown status.');
  const id = int(req.params.id);
  try {
    const o = tx(() => {
      const cur = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
      if (!cur) throw new UserError('Order not found');
      if (cur.status === status) return cur;
      const items = db.prepare('SELECT product_id, qty FROM order_items WHERE order_id = ?').all(id);
      // Cancelling puts stock back; un-cancelling takes it out again.
      if (status === 'cancelled' && cur.status !== 'cancelled') {
        for (const it of items) db.prepare('UPDATE products SET stock = stock + ? WHERE id = ?').run(it.qty, it.product_id);
      } else if (cur.status === 'cancelled') {
        for (const it of items) {
          const p = db.prepare('SELECT name, stock FROM products WHERE id = ?').get(it.product_id);
          if (!p || p.stock < it.qty) throw new UserError(`Not enough stock of "${p ? p.name : 'a product'}" to reopen this order.`);
          db.prepare('UPDATE products SET stock = stock - ? WHERE id = ?').run(it.qty, it.product_id);
        }
      }
      db.prepare("UPDATE orders SET status = ?, updated_at = datetime('now') WHERE id = ?").run(status, id);
      return db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    });
    res.json(orderWithItems(o));
  } catch (e) {
    if (e instanceof UserError) return bad(res, e.message, 409);
    console.error(e);
    bad(res, 'Something went wrong.', 500);
  }
});

app.get('/api/admin/chats', requireAdmin, (req, res) => {
  res.json(db.prepare(`
    SELECT c.id, c.name, c.phone,
      (SELECT body FROM messages WHERE customer_id = c.id ORDER BY id DESC LIMIT 1) AS last_body,
      (SELECT sender FROM messages WHERE customer_id = c.id ORDER BY id DESC LIMIT 1) AS last_sender,
      MAX(m.created_at) AS last_at,
      SUM(CASE WHEN m.sender = 'customer' AND m.read = 0 THEN 1 ELSE 0 END) AS unread
    FROM customers c JOIN messages m ON m.customer_id = c.id
    GROUP BY c.id ORDER BY MAX(m.id) DESC LIMIT 200`).all());
});
app.get('/api/admin/chats/:cid', requireAdmin, (req, res) => {
  const cid = int(req.params.cid);
  const customer = db.prepare('SELECT id, name, phone, created_at FROM customers WHERE id = ?').get(cid);
  if (!customer) return bad(res, 'Customer not found', 404);
  const after = Math.max(0, int(req.query.after) || 0);
  const messages = db.prepare(`${MSG_SELECT} WHERE m.customer_id = ? AND m.id > ? ORDER BY m.id LIMIT 500`).all(cid, after);
  db.prepare("UPDATE messages SET read = 1 WHERE customer_id = ? AND sender = 'customer' AND read = 0").run(cid);
  const orders = after ? undefined : db.prepare('SELECT id, code, total, status, created_at FROM orders WHERE customer_id = ? ORDER BY id DESC LIMIT 10').all(cid);
  res.json({ customer, messages, orders });
});
app.post('/api/admin/chats/:cid', requireAdmin, (req, res) => {
  const cid = int(req.params.cid);
  if (!db.prepare('SELECT 1 FROM customers WHERE id = ?').get(cid)) return bad(res, 'Customer not found', 404);
  const body = str((req.body || {}).body, 1000);
  if (!body) return bad(res, 'Type a message first.');
  const r = db.prepare("INSERT INTO messages (customer_id, sender, body) VALUES (?, 'shop', ?)").run(cid, body);
  res.status(201).json(db.prepare(`${MSG_SELECT} WHERE m.id = ?`).get(Number(r.lastInsertRowid)));
});
// For customers who forget their password: the shop sets a temporary one and tells them by phone.
app.post('/api/admin/customers/:cid/reset-password', requireAdmin, (req, res) => {
  const cid = int(req.params.cid);
  if (!db.prepare('SELECT 1 FROM customers WHERE id = ?').get(cid)) return bad(res, 'Customer not found', 404);
  const temp = String(crypto.randomInt(100000, 1000000));
  db.prepare('UPDATE customers SET pass_hash = ? WHERE id = ?').run(hashPassword(temp), cid);
  res.json({ password: temp });
});
app.get('/api/admin/customers', requireAdmin, (req, res) => {
  const q = str(req.query.q, 60);
  const like = `%${q}%`;
  res.json(db.prepare(`SELECT c.id, c.name, c.phone, c.created_at, COUNT(o.id) AS orders
    FROM customers c LEFT JOIN orders o ON o.customer_id = c.id
    WHERE (? = '' OR c.name LIKE ? OR c.phone LIKE ?) GROUP BY c.id ORDER BY c.id DESC LIMIT 200`).all(q, like, like));
});

app.get('/api/admin/settings', requireAdmin, (req, res) => res.json(getSettings()));
app.put('/api/admin/settings', requireAdmin, (req, res) => {
  const b = req.body || {};
  const up = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  for (const k of ['shop_name', 'shop_phone', 'whatsapp', 'delivery_note']) if (k in b) up.run(k, str(b[k], 300));
  for (const k of ['delivery_fee', 'free_delivery_over']) if (k in b) {
    const n = int(b[k]);
    if (!(n >= 0)) return bad(res, 'Fees must be whole numbers.');
    up.run(k, String(n));
  }
  res.json(getSettings());
});

app.get('/api/admin/summary', requireAdmin, (req, res) => {
  const counts = {};
  for (const r of db.prepare('SELECT status, COUNT(*) n FROM orders GROUP BY status').all()) counts[r.status] = r.n;
  const today = db.prepare("SELECT COUNT(*) n, COALESCE(SUM(total),0) t FROM orders WHERE date(created_at) = date('now') AND status != 'cancelled'").get();
  const delivered = db.prepare("SELECT COALESCE(SUM(total),0) t FROM orders WHERE status = 'delivered'").get();
  const lowStock = db.prepare('SELECT id, name, stock FROM products WHERE active = 1 AND stock <= 3 ORDER BY stock').all();
  const unreadChats = db.prepare("SELECT COUNT(DISTINCT customer_id) n FROM messages WHERE sender = 'customer' AND read = 0").get().n;
  res.json({ counts, today, cash_collected: delivered.t, lowStock, unreadChats });
});

app.use('/api', (req, res) => bad(res, 'Not found', 404));
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) return bad(res, 'Image must be under 3 MB.');
  if (err.type === 'entity.parse.failed') return bad(res, 'Bad request.');
  console.error(err);
  bad(res, 'Something went wrong.', 500);
});

if (require.main === module) {
  app.listen(PORT, () => console.log(`Shop running on http://localhost:${PORT}  (admin: /admin.html)`));
}
module.exports = { app, normalizePhone };
