// Storefront: browse products, cart (saved on the phone), checkout with cash on delivery, track order.
(function () {
  'use strict';
  const $ = (s, el = document) => el.querySelector(s);
  const view = $('#view');
  let settings = { categories: [] };
  let products = null; // cached list
  let filter = { category: '', q: '' };

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ugx = (n) => 'UGX ' + Number(n || 0).toLocaleString('en-US');
  const img = (src) => esc(src || '/icon.svg');

  // ---- login state (kept on the phone) ----
  const AUTH_KEY = 'auth.v1';
  let auth = JSON.parse(localStorage.getItem(AUTH_KEY) || 'null'); // {token, customer}
  function setAuth(a) {
    auth = a;
    if (a) localStorage.setItem(AUTH_KEY, JSON.stringify(a)); else localStorage.removeItem(AUTH_KEY);
    renderChatBadge(0);
  }
  let nextAfterLogin = '#/';
  function needLogin(next) { nextAfterLogin = next; location.hash = '#/login'; }

  async function api(path, opts = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (auth) headers.Authorization = 'Bearer ' + auth.token;
    let res;
    try { res = await fetch(path, { ...opts, headers }); }
    catch (e) { throw new Error('No connection. Please check your internet and try again.'); }
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && auth && !path.startsWith('/api/auth/')) { setAuth(null); const e = new Error('Please log in again.'); e.login = true; throw e; }
    if (!res.ok) throw new Error(data.error || 'Network problem. Please try again.');
    return data;
  }
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg; t.hidden = false;
    clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 2200);
  }

  // ---- cart (localStorage) ----
  const CART_KEY = 'cart.v1';
  const cart = {
    items: JSON.parse(localStorage.getItem(CART_KEY) || '[]'), // [{id,name,price,image,qty}]
    save() { localStorage.setItem(CART_KEY, JSON.stringify(this.items)); renderBadge(); },
    add(p, qty) {
      const it = this.items.find((i) => i.id === p.id);
      if (it) it.qty = Math.min(it.qty + qty, p.stock);
      else this.items.push({ id: p.id, name: p.name, price: p.price, image: p.image, qty: Math.min(qty, p.stock), stock: p.stock });
      this.save();
    },
    put(p, qty) { // set this product to exactly qty
      const it = this.items.find((i) => i.id === p.id);
      if (it) { it.qty = Math.min(qty, p.stock); it.price = p.price; it.stock = p.stock; this.save(); }
      else this.add(p, qty);
    },
    set(id, qty) {
      const it = this.items.find((i) => i.id === id);
      if (!it) return;
      if (qty <= 0) this.items = this.items.filter((i) => i.id !== id);
      else it.qty = Math.min(qty, it.stock || 99);
      this.save();
    },
    clear() { this.items = []; this.save(); },
    count() { return this.items.reduce((a, i) => a + i.qty, 0); },
    subtotal() { return this.items.reduce((a, i) => a + i.qty * i.price, 0); },
  };
  function renderBadge() {
    const b = $('#cartCount'), n = cart.count();
    b.textContent = n; b.hidden = n === 0;
  }
  function renderChatBadge(n) {
    const b = $('#chatCount');
    b.textContent = n; b.hidden = !n;
  }
  async function pollUnread() {
    if (!auth || document.hidden || location.hash === '#/chat') return;
    try { renderChatBadge((await api('/api/chat/unread')).unread); } catch (e) {}
  }
  function deliveryFee(sub) {
    const free = Number(settings.free_delivery_over || 0);
    return free > 0 && sub >= free ? 0 : Number(settings.delivery_fee || 0);
  }

  // ---- pages ----
  async function home() {
    view.innerHTML = `
      <input class="search" id="q" type="search" placeholder="Search wigs, hair, creams…" value="${esc(filter.q)}" aria-label="Search">
      <div class="chips" id="chips"></div>
      <div id="list"><p class="muted center pad">Loading products…</p></div>`;
    const chips = $('#chips');
    chips.innerHTML = ['', ...settings.categories].map((c) =>
      `<button class="chip ${filter.category === c ? 'on' : ''}" data-c="${esc(c)}">${esc(c || 'All')}</button>`).join('');
    chips.onclick = (e) => {
      const c = e.target.closest('.chip'); if (!c) return;
      filter.category = c.dataset.c;
      chips.querySelectorAll('.chip').forEach((x) => x.classList.toggle('on', x === c));
      renderList();
    };
    let t;
    $('#q').oninput = (e) => { clearTimeout(t); t = setTimeout(() => { filter.q = e.target.value.trim(); renderList(); }, 200); };
    try {
      if (!products) products = await api('/api/products');
      renderList();
    } catch (e) {
      $('#list').innerHTML = `<p class="err center">${esc(e.message)}</p><p class="center"><button class="btn small" onclick="location.reload()">Retry</button></p>`;
    }
  }
  function renderList() {
    const q = filter.q.toLowerCase();
    const list = products.filter((p) => (!filter.category || p.category === filter.category) &&
      (!q || p.name.toLowerCase().includes(q) || p.description.toLowerCase().includes(q)));
    $('#list').innerHTML = list.length ? `<div class="grid">${list.map((p) => `
      <a class="card" href="#/p/${p.id}">
        <img class="img" src="${img(p.image)}" alt="" loading="lazy" decoding="async" width="200" height="200">
        <div class="body">
          <div class="name">${esc(p.name)}</div>
          <div class="price">${ugx(p.price)}</div>
          ${p.stock === 0 ? '<div class="soldout">Sold out</div>' : ''}
        </div>
      </a>`).join('')}</div>` : '<p class="muted center pad">No products found.</p>';
  }

  async function product(id) {
    view.innerHTML = '<p class="muted center pad">Loading…</p>';
    let p;
    try { p = await api('/api/products/' + id); } catch (e) { view.innerHTML = `<p class="err center pad">${esc(e.message)}</p><p class="center"><a href="#/">Back to shop</a></p>`; return; }
    let qty = 1;
    view.innerHTML = `
      <a href="#/" class="back">‹ Back</a>
      <div class="detail">
        <img src="${img(p.image)}" alt="${esc(p.name)}">
        <div>
          <div class="muted" style="font-size:13px;margin-top:10px">${esc(p.category)}</div>
          <h1>${esc(p.name)}</h1>
          <div class="price">${ugx(p.price)}</div>
          <p class="muted" style="font-size:14px">${p.stock === 0 ? '<span class="soldout">Sold out</span>' : p.stock <= 3 ? `Only ${p.stock} left` : 'In stock'}</p>
          ${p.stock > 0 ? `<div class="row" style="margin:4px 0 12px"><span style="font-size:14px;font-weight:600">Quantity</span>
            <div class="qty"><button id="minus" aria-label="Less">−</button><span id="qn">1</span><button id="plus" aria-label="More">+</button></div></div>` : ''}
          <p class="desc">${esc(p.description)}</p>
          <div class="cod">💵 Pay cash on delivery. ${esc(settings.delivery_note || '')}</div>
          ${p.stock > 0 ? '<button class="link" id="add" style="color:var(--brand);font-size:14px;margin-top:8px">+ Add to cart and keep shopping</button>' : ''}
        </div>
      </div>
      <div class="stickybar"><div class="inner two-btn">
        <button class="btn ghost" id="ask">💬 Chat with owner</button>
        ${p.stock > 0 ? '<button class="btn" id="buy">Place order</button>' : '<button class="btn" disabled>Sold out</button>'}
      </div></div>`;
    // Chat opens with this product attached, so the shop sees what the customer is asking about.
    $('#ask').onclick = () => {
      chatProduct = { id: p.id, name: p.name, price: p.price, image: p.image };
      location.hash = '#/chat';
    };
    if (p.stock > 0) {
      $('#minus').onclick = () => { qty = Math.max(1, qty - 1); $('#qn').textContent = qty; };
      $('#plus').onclick = () => { qty = Math.min(p.stock, qty + 1); $('#qn').textContent = qty; };
      $('#add').onclick = () => { cart.put(p, qty); toast('Added to cart'); };
      // Place order: this product at the chosen quantity, straight to delivery details.
      $('#buy').onclick = () => { cart.put(p, qty); location.hash = '#/checkout'; };
    }
  }

  function cartPage() {
    if (!cart.items.length) {
      view.innerHTML = `<h2>Your cart</h2><p class="muted center pad">Your cart is empty.</p><a class="btn block" href="#/">Start shopping</a>`;
      return;
    }
    const sub = cart.subtotal(), fee = deliveryFee(sub);
    const free = Number(settings.free_delivery_over || 0);
    view.innerHTML = `
      <h2>Your cart</h2>
      ${cart.items.map((i) => `
        <div class="line">
          <img src="${img(i.image)}" alt="" loading="lazy">
          <div class="info">
            <div>${esc(i.name)}</div>
            <div class="price">${ugx(i.price * i.qty)}</div>
            <button class="link" data-rm="${i.id}">Remove</button>
          </div>
          <div class="qty"><button data-d="-1" data-id="${i.id}" aria-label="Less">−</button><span>${i.qty}</span><button data-d="1" data-id="${i.id}" aria-label="More">+</button></div>
        </div>`).join('')}
      <div class="box">
        <div class="sum"><span>Subtotal</span><span>${ugx(sub)}</span></div>
        <div class="sum"><span>Delivery</span><span>${fee ? ugx(fee) : 'Free'}</span></div>
        ${fee && free ? `<div class="hint">Free delivery on orders over ${ugx(free)}</div>` : ''}
        <div class="sum total"><span>Total</span><span>${ugx(sub + fee)}</span></div>
      </div>
      <div class="stickybar"><div class="inner"><a class="btn block" href="#/checkout">Checkout · ${ugx(sub + fee)}</a></div></div>`;
    view.onclick = (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.rm) { cart.set(+b.dataset.rm, 0); cartPage(); }
      if (b.dataset.d) { const it = cart.items.find((x) => x.id === +b.dataset.id); cart.set(it.id, it.qty + +b.dataset.d); cartPage(); }
    };
  }

  function checkout() {
    if (!cart.items.length) { location.hash = '#/cart'; return; }
    if (!auth) return needLogin('#/checkout');
    const saved = { name: auth.customer.name, phone: auth.customer.phone, ...JSON.parse(localStorage.getItem('customer.v1') || '{}') };
    const sub = cart.subtotal(), fee = deliveryFee(sub);
    view.innerHTML = `
      <a href="#/cart" class="back">‹ Back to cart</a>
      <h2>Delivery details</h2>
      <form id="f" novalidate>
        <label for="name">Your name</label>
        <input id="name" name="name" autocomplete="name" required value="${esc(saved.name)}">
        <label for="phone">Phone number</label>
        <input id="phone" name="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="07XX XXX XXX" required value="${esc(saved.phone)}">
        <div class="hint">We will call you on this number to confirm and deliver.</div>
        <label for="area">Area in Kampala</label>
        <input id="area" name="area" placeholder="e.g. Ntinda, Kansanga, Wandegeya" required value="${esc(saved.area)}">
        <label for="address">Street, building or landmark</label>
        <textarea id="address" name="address" placeholder="e.g. Opposite Capital Shoppers, blue gate" required>${esc(saved.address)}</textarea>
        <label for="notes">Notes (optional)</label>
        <textarea id="notes" name="notes" placeholder="Best time to deliver, colour preference…"></textarea>
        <div class="box">
          <div class="sum"><span>${cart.count()} item(s)</span><span>${ugx(sub)}</span></div>
          <div class="sum"><span>Delivery</span><span>${fee ? ugx(fee) : 'Free'}</span></div>
          <div class="sum total"><span>Pay on delivery</span><span>${ugx(sub + fee)}</span></div>
        </div>
        <div class="cod">💵 <b>Cash on delivery.</b> You pay when your order arrives. No payment now.</div>
        <p class="err" id="err" hidden></p>
        <button class="btn block" style="margin-top:14px" id="place">Place order</button>
      </form>`;
    $('#f').onsubmit = async (e) => {
      e.preventDefault();
      const f = e.target, btn = $('#place'), err = $('#err');
      const body = {
        name: f.name.value, phone: f.phone.value, area: f.area.value, address: f.address.value, notes: f.notes.value,
        items: cart.items.map((i) => ({ id: i.id, qty: i.qty })),
      };
      if (!body.name.trim() || !body.phone.trim() || !body.area.trim() || !body.address.trim()) {
        err.textContent = 'Please fill in your name, phone, area and address.'; err.hidden = false; return;
      }
      btn.disabled = true; btn.textContent = 'Placing order…'; err.hidden = true;
      try {
        const order = await api('/api/orders', { method: 'POST', body: JSON.stringify(body) });
        localStorage.setItem('customer.v1', JSON.stringify({ name: body.name, phone: body.phone, area: body.area, address: body.address }));
        localStorage.setItem('lastOrder.v1', JSON.stringify({ code: order.code, phone: order.phone }));
        cart.clear(); products = null;
        done(order);
      } catch (ex) {
        if (ex.login) return needLogin('#/checkout');
        err.textContent = ex.message; err.hidden = false;
        btn.disabled = false; btn.textContent = 'Place order';
        products = null; // stock may have changed
      }
    };
  }

  function done(o) {
    history.replaceState(null, '', '#/done');
    const wa = settings.whatsapp ? `https://wa.me/${encodeURIComponent(settings.whatsapp)}?text=${encodeURIComponent('Hello, I placed order ' + o.code)}` : '';
    view.innerHTML = `
      <div class="center pad">
        <div style="font-size:48px">✅</div>
        <h2 class="ok">Order placed!</h2>
        <p>Your order code is</p>
        <div class="code">${esc(o.code)}</div>
        <p class="muted">We will call you on <b>${esc(o.phone)}</b> to confirm delivery.<br>Please have <b>${ugx(o.total)}</b> ready in cash.</p>
      </div>
      <div class="box">${o.items.map((i) => `<div class="sum"><span>${i.qty} × ${esc(i.name)}</span><span>${ugx(i.qty * i.price)}</span></div>`).join('')}
        <div class="sum"><span>Delivery</span><span>${o.delivery_fee ? ugx(o.delivery_fee) : 'Free'}</span></div>
        <div class="sum total"><span>Total (cash)</span><span>${ugx(o.total)}</span></div></div>
      <a class="btn block ghost" href="#/chat">💬 Chat with us about this order</a><div style="height:10px"></div>
      ${wa ? `<a class="btn block ghost" href="${wa}" target="_blank" rel="noopener">Message us on WhatsApp</a><div style="height:10px"></div>` : ''}
      <a class="btn block" href="#/">Continue shopping</a>`;
  }

  const TRACK_TEXT = { pending: 'Received, waiting for confirmation', confirmed: 'Confirmed, preparing your order', out_for_delivery: 'On the way to you', delivered: 'Delivered', cancelled: 'Cancelled' };
  function track() {
    const last = JSON.parse(localStorage.getItem('lastOrder.v1') || '{}');
    view.innerHTML = `
      <h2>Track your order</h2>
      <form id="t">
        <label for="code">Order code</label><input id="code" placeholder="GB-XXXXX" value="${esc(last.code)}" autocapitalize="characters">
        <label for="tp">Phone number</label><input id="tp" type="tel" inputmode="tel" value="${esc(last.phone)}">
        <button class="btn block" style="margin-top:14px">Check status</button>
      </form>
      <div id="res"></div>`;
    $('#t').onsubmit = async (e) => {
      e.preventDefault();
      const res = $('#res');
      res.innerHTML = '<p class="muted center">Checking…</p>';
      try {
        const o = await api(`/api/orders/track?code=${encodeURIComponent($('#code').value)}&phone=${encodeURIComponent($('#tp').value)}`);
        res.innerHTML = `<div class="box">
          <div class="row" style="justify-content:space-between"><b>${esc(o.code)}</b><span class="status st-${o.status}">${esc(TRACK_TEXT[o.status] || o.status)}</span></div>
          <div class="muted" style="font-size:13px;margin:6px 0 10px">Placed ${esc(new Date(o.created_at.replace(' ', 'T') + 'Z').toLocaleString())}</div>
          ${o.items.map((i) => `<div class="sum"><span>${i.qty} × ${esc(i.name)}</span><span>${ugx(i.qty * i.price)}</span></div>`).join('')}
          <div class="sum total"><span>Total (cash)</span><span>${ugx(o.total)}</span></div></div>`;
      } catch (ex) { res.innerHTML = `<p class="err">${esc(ex.message)}</p>`; }
    };
    if (last.code && last.phone) $('#t').requestSubmit();
  }

  // ---- log in / sign up ----
  function loginPage(mode = 'login') {
    if (auth) { location.hash = nextAfterLogin; return; }
    const signup = mode === 'signup';
    view.innerHTML = `
      <div class="tabs2"><button class="chip ${signup ? '' : 'on'}" id="mLogin">Log in</button><button class="chip ${signup ? 'on' : ''}" id="mSignup">Create account</button></div>
      <p class="muted" style="font-size:14px">${signup ? 'Create an account to order and chat with us. It takes a minute.' : 'Log in with your phone number to order and chat with us.'}</p>
      <form id="af" novalidate>
        ${signup ? `<label for="an">Your name</label><input id="an" autocomplete="name" required>` : ''}
        <label for="ap">Phone number</label>
        <input id="ap" type="tel" inputmode="tel" autocomplete="tel" placeholder="07XX XXX XXX" required>
        <label for="aw">Password</label>
        <input id="aw" type="password" autocomplete="${signup ? 'new-password' : 'current-password'}" required minlength="6">
        ${signup ? '<div class="hint">At least 6 characters.</div>' : '<div class="hint">Forgot your password? Call the shop on ' + esc(settings.shop_phone || '') + ' and we will reset it.</div>'}
        <p class="err" id="ae" hidden></p>
        <button class="btn block" style="margin-top:14px" id="ab">${signup ? 'Create account' : 'Log in'}</button>
      </form>`;
    $('#mLogin').onclick = () => loginPage('login');
    $('#mSignup').onclick = () => loginPage('signup');
    $('#af').onsubmit = async (e) => {
      e.preventDefault();
      const btn = $('#ab'), err = $('#ae');
      btn.disabled = true; err.hidden = true;
      try {
        const body = { phone: $('#ap').value, password: $('#aw').value };
        if (signup) body.name = $('#an').value;
        const r = await api(signup ? '/api/auth/register' : '/api/auth/login', { method: 'POST', body: JSON.stringify(body) });
        setAuth(r);
        toast(signup ? 'Welcome, ' + r.customer.name + '!' : 'Logged in');
        const next = nextAfterLogin; nextAfterLogin = '#/';
        location.hash = next;
        pollUnread();
      } catch (ex) { err.textContent = ex.message; err.hidden = false; btn.disabled = false; }
    };
  }

  // ---- my account: orders ----
  const STATUS_TEXT = { pending: 'Received', confirmed: 'Confirmed', out_for_delivery: 'On the way', delivered: 'Delivered', cancelled: 'Cancelled' };
  async function account() {
    if (!auth) return needLogin('#/account');
    view.innerHTML = `
      <div class="row" style="justify-content:space-between"><h2>Hi, ${esc(auth.customer.name)}</h2><button class="btn small ghost" id="lo">Log out</button></div>
      <div class="muted" style="font-size:14px">${esc(auth.customer.phone)}</div>
      <a class="btn block ghost" href="#/chat" style="margin:12px 0">💬 Chat with us</a>
      <h2>My orders</h2><div id="mo"><p class="muted">Loading…</p></div>`;
    $('#lo').onclick = () => { setAuth(null); toast('Logged out'); location.hash = '#/'; };
    try {
      const list = await api('/api/my/orders');
      $('#mo').innerHTML = list.length ? list.map((o) => `<div class="box">
          <div class="row" style="justify-content:space-between"><b>${esc(o.code)}</b><span class="status st-${esc(o.status)}">${esc(STATUS_TEXT[o.status] || o.status)}</span></div>
          <div class="muted" style="font-size:13px;margin:4px 0 8px">${esc(when(o.created_at))} · ${esc(o.area)}</div>
          ${o.items.map((i) => `<div class="sum"><span>${i.qty} × ${esc(i.name)}</span><span>${ugx(i.qty * i.price)}</span></div>`).join('')}
          <div class="sum total"><span>Total (cash)</span><span>${ugx(o.total)}</span></div></div>`).join('')
        : '<p class="muted">No orders yet.</p><a class="btn block" href="#/">Start shopping</a>';
    } catch (ex) { if (ex.login) return needLogin('#/account'); $('#mo').innerHTML = `<p class="err">${esc(ex.message)}</p>`; }
  }
  function when(s) { return new Date(s.replace(' ', 'T') + 'Z').toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }); }

  // ---- chat with the shop ----
  let chatProduct = null; // product to attach to the next message
  const productCard = (m, link) => m.product_id ? `<${link ? `a href="#/p/${m.product_id}"` : 'div'} class="pcard">
      <img src="${img(m.product_image)}" alt="" loading="lazy"><span><b>${esc(m.product_name || 'Product')}</b><br>${m.product_price != null ? ugx(m.product_price) : ''}</span></${link ? 'a' : 'div'}>` : '';
  let chatTimer = null;
  async function chat() {
    if (!auth) return needLogin('#/chat');
    let last = 0, lastDay = '';
    view.innerHTML = `
      <h2>Chat with ${esc(settings.shop_name || 'us')}</h2>
      <div class="chat" id="msgs"><p class="muted center">Loading…</p></div>
      <div class="stickybar"><div class="inner">
        <div id="att"></div>
        <form class="composer" id="cf">
        <textarea id="ct" rows="1" placeholder="Type a message…" maxlength="1000" aria-label="Message"></textarea>
        <button class="btn" id="cs">Send</button></form></div></div>`;
    const box = $('#msgs'), ta = $('#ct');
    const attach = $('#att');
    const showAttach = () => {
      attach.innerHTML = chatProduct ? `<div class="attach">${productCard({ product_id: chatProduct.id, product_name: chatProduct.name, product_price: chatProduct.price, product_image: chatProduct.image }, false)}
        <button type="button" class="link" id="unatt" aria-label="Remove product">✕</button></div>` : '';
      if (chatProduct) $('#unatt').onclick = () => { chatProduct = null; showAttach(); };
    };
    showAttach();
    if (chatProduct) ta.value = 'Hello, I am interested in this product. ';
    const grow = () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 120) + 'px'; };
    ta.oninput = grow; grow();
    const add = (list) => {
      if (!list.length) return;
      if (!last) box.innerHTML = '';
      const html = list.map((m) => {
        const d = new Date(m.created_at.replace(' ', 'T') + 'Z');
        const day = d.toLocaleDateString([], { dateStyle: 'medium' });
        const sep = day !== lastDay ? `<div class="daysep">${esc(day)}</div>` : '';
        lastDay = day;
        return `${sep}<div class="msg ${m.sender === 'customer' ? 'me' : 'them'}">${productCard(m, true)}${esc(m.body)}<time>${esc(d.toLocaleTimeString([], { timeStyle: 'short' }))}</time></div>`;
      }).join('');
      box.insertAdjacentHTML('beforeend', html);
      last = list[list.length - 1].id;
      window.scrollTo(0, document.body.scrollHeight);
    };
    const load = async () => {
      if (document.hidden) return;
      try { add(await api('/api/chat?after=' + last)); } catch (ex) { if (ex.login) needLogin('#/chat'); }
    };
    $('#cf').onsubmit = async (e) => {
      e.preventDefault();
      const body = ta.value.trim();
      if (!body) return;
      $('#cs').disabled = true;
      try {
        await api('/api/chat', { method: 'POST', body: JSON.stringify({ body, product_id: chatProduct ? chatProduct.id : undefined }) });
        ta.value = ''; grow();
        chatProduct = null; showAttach();
        await load();
      } catch (ex) { toast(ex.message); }
      $('#cs').disabled = false; ta.focus();
    };
    ta.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && window.matchMedia('(pointer:fine)').matches) { e.preventDefault(); $('#cf').requestSubmit(); } };
    await load();
    if (!last && !box.querySelector('.msg')) box.innerHTML = `<p class="muted center" style="font-size:14px">Ask us anything: colours, sizes, delivery, your order. We usually reply quickly during shop hours.</p>`;
    renderChatBadge(0);
    clearInterval(chatTimer);
    chatTimer = setInterval(() => { if (location.hash === '#/chat') load(); else clearInterval(chatTimer); }, 4000);
  }

  // ---- router ----
  function route() {
    view.onclick = null;
    window.scrollTo(0, 0);
    const h = location.hash.replace(/^#/, '') || '/';
    let m;
    if ((m = h.match(/^\/p\/(\d+)$/))) return product(m[1]);
    if (h === '/cart') return cartPage();
    if (h === '/checkout') return checkout();
    if (h === '/track') return track();
    if (h === '/login') return loginPage();
    if (h === '/account') return account();
    if (h === '/chat') return chat();
    if (h === '/done') { location.hash = '#/'; return; }
    return home();
  }

  async function start() {
    renderBadge();
    try {
      settings = await api('/api/settings');
      document.title = settings.shop_name;
      $('#brand').textContent = settings.shop_name;
    } catch (e) { /* keep defaults, pages show their own errors */ }
    window.addEventListener('hashchange', route);
    route();
    pollUnread();
    setInterval(pollUnread, 30000);
    document.addEventListener('visibilitychange', pollUnread);
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
  start();
})();
