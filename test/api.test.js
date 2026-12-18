// End-to-end API tests on a throwaway database.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'shoptest-'));
process.env.ADMIN_PASSWORD = 'secret123';
const { app, normalizePhone } = require('../server');

let server, base, token, ctoken;
before(async () => {
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

async function call0(method, p, body, auth) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth) headers.Authorization = 'Bearer ' + auth;
  const r = await fetch(base + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
}

const call = call0;
test('phone numbers are normalised', () => {
  assert.equal(normalizePhone('0772 123 456'), '0772123456');
  assert.equal(normalizePhone('+256 772-123456'), '0772123456');
  assert.equal(normalizePhone('772123456'), '0772123456');
  assert.equal(normalizePhone('12345'), null);
});

test('admin login', async () => {
  assert.equal((await call('POST', '/api/admin/login', { password: 'nope' })).status, 401);
  assert.equal((await call('GET', '/api/admin/orders')).status, 401);
  const r = await call('POST', '/api/admin/login', { password: 'secret123' });
  assert.equal(r.status, 200);
  token = r.body.token;
});

let wig, cream;
test('admin creates products; public sees only active ones', async () => {
  wig = (await call('POST', '/api/admin/products', { name: 'Bob Wig', category: 'Wigs', price: 300000, stock: 2 }, token)).body;
  cream = (await call('POST', '/api/admin/products', { name: 'Shea Cream', category: 'Skincare', price: 25000, stock: 10 }, token)).body;
  await call('POST', '/api/admin/products', { name: 'Hidden', category: 'Wigs', price: 1, stock: 1, active: false }, token);
  assert.equal((await call('POST', '/api/admin/products', { name: 'X', category: 'Cars', price: 1, stock: 1 }, token)).status, 400);
  const list = (await call('GET', '/api/products')).body;
  assert.deepEqual(list.map((p) => p.name).sort(), ['Bob Wig', 'Shea Cream']);
  assert.equal((await call('GET', '/api/products?category=Skincare')).body.length, 1);
  assert.equal((await call('GET', '/api/products?q=bob')).body.length, 1);
});

test('customer sign up and log in', async () => {
  assert.equal((await call('POST', '/api/orders', { items: [] })).status, 401);
  assert.equal((await call('POST', '/api/auth/register', { name: 'Amina', phone: '0772123456', password: '123' })).status, 400);
  const r = await call('POST', '/api/auth/register', { name: 'Amina', phone: '+256 772 123456', password: 'secret1' });
  assert.equal(r.status, 201);
  assert.equal((await call('POST', '/api/auth/register', { name: 'X', phone: '0772123456', password: 'secret1' })).status, 409);
  assert.equal((await call('POST', '/api/auth/login', { phone: '0772123456', password: 'wrong!!' })).status, 401);
  const l = await call('POST', '/api/auth/login', { phone: '772 123 456', password: 'secret1' });
  assert.equal(l.status, 200);
  ctoken = l.body.token;
  assert.equal((await call('GET', '/api/me', null, ctoken)).body.name, 'Amina');
  assert.equal((await call('GET', '/api/admin/orders', null, ctoken)).status, 401); // customer token is not admin
});

let order;
test('customer places a cash-on-delivery order; server sets prices and fee', async () => {
  const bad = await call('POST', '/api/orders', { name: 'A', phone: '123', area: 'Ntinda', address: 'x', items: [{ id: wig.id, qty: 1 }] }, ctoken);
  assert.equal(bad.status, 400);
  const r = await call('POST', '/api/orders', {
    name: 'Amina', phone: '+256 772 123456', area: 'Ntinda', address: 'Near the mall',
    items: [{ id: cream.id, qty: 2, price: 1 }], // client price is ignored
  }, ctoken);
  assert.equal(r.status, 201);
  order = r.body;
  assert.match(order.code, /^GB-[A-Z2-9]{5}$/);
  assert.equal(order.phone, '0772123456');
  assert.equal(order.subtotal, 50000);
  assert.equal(order.delivery_fee, 5000);
  assert.equal(order.total, 55000);
  assert.equal(order.status, 'pending');
  assert.equal((await call('GET', `/api/products/${cream.id}`)).body.stock, 8);
});

test('free delivery over the threshold', async () => {
  const r = await call('POST', '/api/orders', { name: 'B', phone: '0701000000', area: 'Kololo', address: 'Plot 1', items: [{ id: wig.id, qty: 1 }] }, ctoken);
  assert.equal(r.body.delivery_fee, 0);
  assert.equal(r.body.total, 300000);
});

test('cannot order more than stock', async () => {
  const r = await call('POST', '/api/orders', { name: 'C', phone: '0701000001', area: 'Kololo', address: 'Plot 2', items: [{ id: wig.id, qty: 2 }] }, ctoken);
  assert.equal(r.status, 409);
  assert.match(r.body.error, /Only 1/);
});

test('tracking needs matching code and phone', async () => {
  assert.equal((await call('GET', `/api/orders/track?code=${order.code}&phone=0700000000`)).status, 404);
  const r = await call('GET', `/api/orders/track?code=${order.code.toLowerCase()}&phone=0772123456`);
  assert.equal(r.status, 200);
  assert.equal(r.body.items[0].name, 'Shea Cream');
  assert.equal(r.body.phone, undefined); // not echoed back
});

test('admin updates status; cancel restores stock', async () => {
  let r = await call('PUT', `/api/admin/orders/${order.id}/status`, { status: 'confirmed' }, token);
  assert.equal(r.body.status, 'confirmed');
  r = await call('PUT', `/api/admin/orders/${order.id}/status`, { status: 'cancelled' }, token);
  assert.equal(r.body.status, 'cancelled');
  assert.equal((await call('GET', `/api/products/${cream.id}`)).body.stock, 10);
  r = await call('PUT', `/api/admin/orders/${order.id}/status`, { status: 'pending' }, token);
  assert.equal((await call('GET', `/api/products/${cream.id}`)).body.stock, 8);
  assert.equal((await call('PUT', `/api/admin/orders/${order.id}/status`, { status: 'lost' }, token)).status, 400);
});

test('summary and settings', async () => {
  await call('PUT', `/api/admin/orders/${order.id}/status`, { status: 'delivered' }, token);
  const s = (await call('GET', '/api/admin/summary', null, token)).body;
  assert.equal(s.cash_collected, 55000);
  const st = (await call('PUT', '/api/admin/settings', { delivery_fee: 7000 }, token)).body;
  assert.equal(st.delivery_fee, '7000');
  assert.equal((await call('GET', '/api/settings')).body.delivery_fee, '7000');
});

test('my orders shows only my orders', async () => {
  const mine = (await call('GET', '/api/my/orders', null, ctoken)).body;
  assert.equal(mine.length, 2);
  const other = (await call('POST', '/api/auth/register', { name: 'Ben', phone: '0701999999', password: 'secret2' })).body.token;
  assert.equal((await call('GET', '/api/my/orders', null, other)).body.length, 0);
});

test('chat between customer and shop', async () => {
  assert.equal((await call('POST', '/api/chat', { body: '  ' }, ctoken)).status, 400);
  const m1 = (await call('POST', '/api/chat', { body: 'Is the bob wig available in brown?' }, ctoken)).body;
  assert.equal(m1.sender, 'customer');
  let s = (await call('GET', '/api/admin/summary', null, token)).body;
  assert.equal(s.unreadChats, 1);
  const chats = (await call('GET', '/api/admin/chats', null, token)).body;
  assert.equal(chats.length, 1);
  assert.equal(chats[0].unread, 1);
  const cid = chats[0].id;
  const th = (await call('GET', `/api/admin/chats/${cid}`, null, token)).body;
  assert.equal(th.messages.length, 1);
  assert.equal(th.orders.length, 2);
  assert.equal((await call('GET', '/api/admin/summary', null, token)).body.unreadChats, 0);
  await call('POST', `/api/admin/chats/${cid}`, { body: 'Yes, we have it.' }, token);
  assert.equal((await call('GET', '/api/chat/unread', null, ctoken)).body.unread, 1);
  const msgs = (await call('GET', `/api/chat?after=${m1.id}`, null, ctoken)).body;
  assert.deepEqual(msgs.map((m) => m.sender), ['shop']);
  assert.equal((await call('GET', '/api/chat/unread', null, ctoken)).body.unread, 0);
  assert.equal((await call('POST', '/api/chat', { body: 'hi' })).status, 401);
});

test('shop can reset a forgotten password; old sessions end', async () => {
  const cid = (await call('GET', '/api/admin/customers?q=Amina', null, token)).body[0].id;
  const temp = (await call('POST', `/api/admin/customers/${cid}/reset-password`, null, token)).body.password;
  assert.match(temp, /^\d{6}$/);
  assert.equal((await call('GET', '/api/me', null, ctoken)).status, 401);
  const l = await call('POST', '/api/auth/login', { phone: '0772123456', password: temp });
  assert.equal(l.status, 200);
  const ch = await call('PUT', '/api/me/password', { current: temp, password: 'newpass1' }, l.body.token);
  assert.equal(ch.status, 200);
  assert.equal((await call('POST', '/api/auth/login', { phone: '0772123456', password: 'newpass1' })).status, 200);
});

test('chat message can carry the product being asked about', async () => {
  const l = await call('POST', '/api/auth/login', { phone: '0772123456', password: 'newpass1' });
  const tk = l.body.token;
  assert.equal((await call('POST', '/api/chat', { body: 'Hi', product_id: 99999 }, tk)).status, 400);
  const m = (await call('POST', '/api/chat', { body: 'Do you have this in 20 inch?', product_id: wig.id }, tk)).body;
  assert.equal(m.product_id, wig.id);
  assert.equal(m.product_name, 'Bob Wig');
  assert.equal(m.product_price, 300000);
  const cid = (await call('GET', '/api/admin/chats', null, token)).body[0].id;
  const th = (await call('GET', `/api/admin/chats/${cid}?after=${m.id - 1}`, null, token)).body;
  assert.equal(th.messages[0].product_name, 'Bob Wig');
});
