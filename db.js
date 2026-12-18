// Database setup (SQLite, built into Node 22+). The file lives in ./data/shop.db
const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const path = require('path');

// On Railway the attached volume's path is given in RAILWAY_VOLUME_MOUNT_PATH.
const DATA_DIR = process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'shop.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS products (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT    NOT NULL,
  category    TEXT    NOT NULL,
  description TEXT    NOT NULL DEFAULT '',
  price       INTEGER NOT NULL,            -- UGX, whole shillings
  image       TEXT    NOT NULL DEFAULT '', -- /uploads/... or full URL
  stock       INTEGER NOT NULL DEFAULT 0,
  active      INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS orders (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  code          TEXT    NOT NULL UNIQUE,
  customer_name TEXT    NOT NULL,
  phone         TEXT    NOT NULL,
  area          TEXT    NOT NULL,
  address       TEXT    NOT NULL,
  notes         TEXT    NOT NULL DEFAULT '',
  subtotal      INTEGER NOT NULL,
  delivery_fee  INTEGER NOT NULL,
  total         INTEGER NOT NULL,
  status        TEXT    NOT NULL DEFAULT 'pending',
  created_at    TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS order_items (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id   INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL,
  name       TEXT    NOT NULL,
  price      INTEGER NOT NULL,
  qty        INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS customers (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT    NOT NULL,
  phone      TEXT    NOT NULL UNIQUE,      -- normalised 07XXXXXXXX
  pass_hash  TEXT    NOT NULL,             -- scrypt: salt:hash
  created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS messages (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  sender      TEXT    NOT NULL CHECK (sender IN ('customer','shop')),
  body        TEXT    NOT NULL,
  read        INTEGER NOT NULL DEFAULT 0,  -- read by the other side
  created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS messages_customer ON messages(customer_id, id);
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`);

// Older databases: link orders to customer accounts.
if (!db.prepare('PRAGMA table_info(orders)').all().some((c) => c.name === 'customer_id')) {
  db.exec('ALTER TABLE orders ADD COLUMN customer_id INTEGER REFERENCES customers(id)');
}
db.exec('CREATE INDEX IF NOT EXISTS orders_customer ON orders(customer_id)');
// Chat messages can point at the product the customer is asking about.
if (!db.prepare('PRAGMA table_info(messages)').all().some((c) => c.name === 'product_id')) {
  db.exec('ALTER TABLE messages ADD COLUMN product_id INTEGER REFERENCES products(id)');
}

const DEFAULT_SETTINGS = {
  shop_name: 'Glow Beauty Kampala',
  shop_phone: '0700 000000',
  whatsapp: '256700000000',
  delivery_fee: '5000',
  free_delivery_over: '200000',
  delivery_note: 'We deliver within Kampala.',
};
const insSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) insSetting.run(k, v);

function getSettings() {
  const out = {};
  for (const r of db.prepare('SELECT key, value FROM settings').all()) out[r.key] = r.value;
  return out;
}

function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

module.exports = { db, getSettings, tx, DATA_DIR };
