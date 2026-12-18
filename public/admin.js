// Admin: see and update orders, manage products and shop settings.
(function () {
  'use strict';
  const $ = (s, el = document) => el.querySelector(s);
  const view = $('#view');
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ugx = (n) => 'UGX ' + Number(n || 0).toLocaleString('en-US');
  const when = (s) => new Date(s.replace(' ', 'T') + 'Z').toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  const STATUSES = [['pending', 'New'], ['confirmed', 'Confirmed'], ['out_for_delivery', 'Out for delivery'], ['delivered', 'Delivered (cash received)'], ['cancelled', 'Cancelled']];
  let token = localStorage.getItem('admin.token');
  let categories = [];
  let tab = 'orders', orderFilter = 'pending';

  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 2200); }
  async function api(path, opts = {}) {
    const headers = { Authorization: 'Bearer ' + token };
    if (!(opts.body instanceof FormData)) headers['Content-Type'] = 'application/json';
    const res = await fetch(path, { ...opts, headers });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && !path.endsWith('/login')) { logout(); throw new Error(data.error || 'Please log in again.'); }
    if (!res.ok) throw new Error(data.error || 'Request failed');
    return data;
  }
  function logout() { token = null; localStorage.removeItem('admin.token'); login(); }

  function login() {
    $('#logout').hidden = true;
    view.innerHTML = `<div class="box" style="max-width:380px;margin:40px auto">
      <h2>Admin login</h2>
      <form id="lf"><label for="pw">Password</label><input id="pw" type="password" autocomplete="current-password" required>
      <p class="err" id="le" hidden></p><button class="btn block" style="margin-top:14px">Log in</button></form></div>`;
    $('#lf').onsubmit = async (e) => {
      e.preventDefault();
      try {
        const r = await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ password: $('#pw').value }) });
        token = r.token; localStorage.setItem('admin.token', token); main();
      } catch (ex) { $('#le').textContent = ex.message; $('#le').hidden = false; }
    };
  }

  function shell() {
    $('#logout').hidden = false;
    view.innerHTML = `<div class="tabs">
        ${[['orders', 'Orders'], ['chats', 'Chats'], ['products', 'Products'], ['customers', 'Customers'], ['settings', 'Settings']].map(([k, l]) => `<button class="chip ${tab === k ? 'on' : ''}" data-tab="${k}">${l}${k === 'chats' ? ' <span class="cbadge" id="chatBadge" hidden></span>' : ''}</button>`).join('')}
      </div><div id="pane"></div>`;
    view.querySelector('.tabs').onclick = (e) => { const b = e.target.closest('[data-tab]'); if (b) { tab = b.dataset.tab; openChat = null; main(); } };
  }

  async function main() {
    if (!token) return login();
    shell();
    const pane = $('#pane');
    pane.innerHTML = '<p class="muted center pad">Loading…</p>';
    try {
      if (!categories.length) categories = (await fetch('/api/settings').then((r) => r.json())).categories;
      refreshBadge();
      if (tab === 'orders') await orders(pane);
      else if (tab === 'chats') await (openChat ? thread(pane, openChat) : chats(pane));
      else if (tab === 'customers') await customersPane(pane);
      else if (tab === 'products') await productsPane(pane);
      else await settingsPane(pane);
    } catch (e) { if (token) pane.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
  }

  // ---- orders ----
  async function orders(pane) {
    const [sum, list] = await Promise.all([
      api('/api/admin/summary'),
      api('/api/admin/orders' + (orderFilter ? '?status=' + orderFilter : '')),
    ]);
    const c = sum.counts;
    pane.innerHTML = `
      <div class="stats">
        <div class="stat"><span class="muted">New orders</span><b>${c.pending || 0}</b></div>
        <div class="stat"><span class="muted">To deliver</span><b>${(c.confirmed || 0) + (c.out_for_delivery || 0)}</b></div>
        <div class="stat"><span class="muted">Today</span><b>${sum.today.n} · ${ugx(sum.today.t)}</b></div>
        <div class="stat"><span class="muted">Cash collected</span><b>${ugx(sum.cash_collected)}</b></div>
      </div>
      ${sum.lowStock.length ? `<div class="cod" style="margin-top:10px">Low stock: ${sum.lowStock.map((p) => `${esc(p.name)} (${p.stock})`).join(', ')}</div>` : ''}
      <div class="chips" id="of">${[['', 'All'], ...STATUSES].map(([k, l]) => `<button class="chip ${orderFilter === k ? 'on' : ''}" data-s="${k}">${esc(l.replace(' (cash received)', ''))}</button>`).join('')}</div>
      <div id="ol">${list.length ? list.map(orderCard).join('') : '<p class="muted center pad">No orders here.</p>'}</div>`;
    $('#of').onclick = (e) => { const b = e.target.closest('[data-s]'); if (b) { orderFilter = b.dataset.s; main(); } };
    $('#ol').onchange = async (e) => {
      const sel = e.target.closest('select[data-id]'); if (!sel) return;
      if (sel.value === 'cancelled' && !confirm('Cancel this order? Stock will be put back.')) { sel.value = sel.dataset.cur; return; }
      try { await api(`/api/admin/orders/${sel.dataset.id}/status`, { method: 'PUT', body: JSON.stringify({ status: sel.value }) }); toast('Order updated'); main(); }
      catch (ex) { toast(ex.message); sel.value = sel.dataset.cur; }
    };
  }
  function orderCard(o) {
    const tel = o.phone.replace(/^0/, '256');
    return `<div class="order">
      <div class="head"><b>${esc(o.code)}</b><span class="status st-${o.status}">${esc((STATUSES.find((s) => s[0] === o.status) || [, o.status])[1])}</span></div>
      <div class="muted" style="font-size:13px">${when(o.created_at)}</div>
      <div style="margin:8px 0"><b>${esc(o.customer_name)}</b> · <a href="tel:${esc(o.phone)}">${esc(o.phone)}</a> · <a href="https://wa.me/${esc(tel)}" target="_blank" rel="noopener">WhatsApp</a><br>
        ${esc(o.area)}: ${esc(o.address)}${o.notes ? `<br><i>Note: ${esc(o.notes)}</i>` : ''}</div>
      ${o.items.map((i) => `<div class="sum"><span>${i.qty} × ${esc(i.name)}</span><span>${ugx(i.qty * i.price)}</span></div>`).join('')}
      <div class="sum"><span>Delivery</span><span>${ugx(o.delivery_fee)}</span></div>
      <div class="sum total"><span>Collect in cash</span><span>${ugx(o.total)}</span></div>
      <label>Status</label>
      <select data-id="${o.id}" data-cur="${o.status}">${STATUSES.map(([k, l]) => `<option value="${k}" ${k === o.status ? 'selected' : ''}>${l}</option>`).join('')}</select>
    </div>`;
  }

  // ---- chats ----
  let openChat = null, threadTimer = null;
  async function refreshBadge() {
    if (!token) return;
    try {
      const n = (await api('/api/admin/summary')).unreadChats;
      const b = $('#chatBadge'); if (b) { b.textContent = n; b.hidden = !n; }
      document.title = (n ? `(${n}) ` : '') + 'Shop admin';
    } catch (e) {}
  }
  async function chats(pane) {
    const list = await api('/api/admin/chats');
    pane.innerHTML = list.length ? list.map((c) => `
      <button class="prow chatrow" data-cid="${c.id}">
        <div class="info"><b>${esc(c.name)}</b> <span class="muted">${esc(c.phone)}</span><br>
          <span class="muted">${c.last_sender === 'shop' ? 'You: ' : ''}${esc((c.last_body || '').slice(0, 80))}</span></div>
        <div style="text-align:right;font-size:12px" class="muted">${esc(when(c.last_at))}${c.unread ? `<br><span class="cbadge">${c.unread}</span>` : ''}</div>
      </button>`).join('') : '<p class="muted center pad">No messages yet. When a customer writes from the shop, it shows up here.</p>';
    pane.onclick = (e) => { const b = e.target.closest('[data-cid]'); if (b) { openChat = +b.dataset.cid; main(); } };
  }
  async function thread(pane, cid) {
    pane.onclick = null;
    const d = await api('/api/admin/chats/' + cid);
    let last = 0;
    const c = d.customer, tel = c.phone.replace(/^0/, '256');
    pane.innerHTML = `
      <button class="link" id="back" style="color:var(--brand)">‹ All chats</button>
      <div class="box" style="margin-top:4px">
        <b>${esc(c.name)}</b> · <a href="tel:${esc(c.phone)}">${esc(c.phone)}</a> · <a href="https://wa.me/${esc(tel)}" target="_blank" rel="noopener">WhatsApp</a>
        <div class="muted" style="font-size:13px">${d.orders.length ? 'Orders: ' + d.orders.map((o) => `${esc(o.code)} (${esc((STATUSES.find((s) => s[0] === o.status) || [, o.status])[1])}, ${ugx(o.total)})`).join(', ') : 'No orders yet'}</div>
      </div>
      <div class="chat" id="msgs"></div>
      <form class="composer" id="cf"><textarea id="ct" rows="2" placeholder="Reply to ${esc(c.name)}…" maxlength="1000"></textarea><button class="btn">Send</button></form>`;
    const box = $('#msgs');
    const add = (list) => {
      if (!list.length) return;
      box.insertAdjacentHTML('beforeend', list.map((m) => `<div class="msg ${m.sender === 'shop' ? 'me' : 'them'}">${m.product_id ? `<div class="pcard"><img src="${esc(m.product_image || '/icon.svg')}" alt=""><span>Asking about: <b>${esc(m.product_name || 'a product')}</b><br>${m.product_price != null ? ugx(m.product_price) : ''}</span></div>` : ''}${esc(m.body)}<time>${esc(when(m.created_at))}</time></div>`).join(''));
      last = list[list.length - 1].id;
      box.lastElementChild.scrollIntoView({ block: 'nearest' });
    };
    add(d.messages);
    refreshBadge();
    $('#back').onclick = () => { openChat = null; main(); };
    clearInterval(threadTimer);
    threadTimer = setInterval(async () => {
      if (openChat !== cid || !document.getElementById('msgs')) return clearInterval(threadTimer);
      if (document.hidden) return;
      try { add((await api(`/api/admin/chats/${cid}?after=${last}`)).messages); } catch (e) {}
    }, 4000);
    $('#cf').onsubmit = async (e) => {
      e.preventDefault();
      const ta = $('#ct'), body = ta.value.trim(); if (!body) return;
      try {
        await api('/api/admin/chats/' + cid, { method: 'POST', body: JSON.stringify({ body }) });
        ta.value = '';
        add((await api(`/api/admin/chats/${cid}?after=${last}`)).messages);
      } catch (ex) { toast(ex.message); }
    };
    $('#ct').onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#cf').requestSubmit(); } };
  }

  // ---- customers ----
  async function customersPane(pane, q = '') {
    const list = await api('/api/admin/customers?q=' + encodeURIComponent(q));
    pane.innerHTML = `<input class="search" id="cq" type="search" placeholder="Search name or phone" value="${esc(q)}">
      <div style="height:10px"></div>
      ${list.map((c) => `<div class="prow"><div class="info"><b>${esc(c.name)}</b> · ${esc(c.phone)}<br><span class="muted">${c.orders} order(s) · joined ${esc(when(c.created_at))}</span></div>
        <button class="btn small ghost" data-msg="${c.id}">Message</button>
        <button class="btn small ghost" data-reset="${c.id}" data-name="${esc(c.name)}">Reset password</button></div>`).join('') || '<p class="muted center">No customers yet.</p>'}
      <div id="resetOut"></div>`;
    let t; $('#cq').oninput = (e) => { clearTimeout(t); t = setTimeout(() => customersPane(pane, e.target.value).then(() => { const i = $('#cq'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }), 300); };
    pane.onclick = async (e) => {
      const m = e.target.closest('[data-msg]'), r = e.target.closest('[data-reset]');
      if (m) { tab = 'chats'; openChat = +m.dataset.msg; main(); }
      if (r) {
        if (!confirm(`Give ${r.dataset.name} a new temporary password? Their old password will stop working.`)) return;
        try {
          const { password } = await api(`/api/admin/customers/${r.dataset.reset}/reset-password`, { method: 'POST' });
          $('#resetOut').innerHTML = `<div class="cod" style="margin-top:10px">New password for <b>${esc(r.dataset.name)}</b>: <b style="font-size:20px;letter-spacing:2px">${esc(password)}</b><br>Tell them by phone. They can log in with it straight away.</div>`;
        } catch (ex) { toast(ex.message); }
      }
    };
  }

  // ---- products ----
  async function productsPane(pane) {
    const list = await api('/api/admin/products');
    pane.innerHTML = `<button class="btn block" id="new">+ Add product</button><div style="height:10px"></div>
      ${list.map((p) => `<div class="prow ${p.active ? '' : 'off'}">
        <img src="${esc(p.image || '/icon.svg')}" alt="" loading="lazy">
        <div class="info"><b>${esc(p.name)}</b><br>${esc(p.category)} · ${ugx(p.price)} · stock ${p.stock}${p.active ? '' : ' · hidden'}</div>
        <button class="btn small ghost" data-edit="${p.id}">Edit</button></div>`).join('') || '<p class="muted center">No products yet.</p>'}`;
    $('#new').onclick = () => productForm(pane, null);
    pane.onclick = (e) => { const b = e.target.closest('[data-edit]'); if (b) productForm(pane, list.find((p) => p.id === +b.dataset.edit)); };
  }
  function productForm(pane, p) {
    pane.onclick = null;
    p = p || { name: '', category: categories[0], description: '', price: '', stock: 1, image: '', active: 1 };
    pane.innerHTML = `<button class="link" id="back" style="color:var(--brand)">‹ Back to products</button>
      <form id="pf" class="box">
        <h2>${p.id ? 'Edit product' : 'New product'}</h2>
        <label for="n">Name</label><input id="n" required value="${esc(p.name)}">
        <label for="c">Category</label><select id="c">${categories.map((c) => `<option ${c === p.category ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
        <div class="two"><div><label for="pr">Price (UGX)</label><input id="pr" type="number" min="0" step="500" inputmode="numeric" required value="${esc(p.price)}"></div>
        <div><label for="s">Stock</label><input id="s" type="number" min="0" inputmode="numeric" required value="${esc(p.stock)}"></div></div>
        <label for="d">Description</label><textarea id="d" rows="4">${esc(p.description)}</textarea>
        <label for="f">Photo</label><input id="f" type="file" accept="image/jpeg,image/png,image/webp">
        <div class="hint">JPG, PNG or WEBP, under 3 MB. Square photos look best.</div>
        <img id="pv" class="preview" src="${esc(p.image || '/icon.svg')}" alt="">
        <label style="display:flex;gap:8px;align-items:center;font-weight:400"><input id="a" type="checkbox" style="width:auto" ${p.active ? 'checked' : ''}> Show in shop</label>
        <p class="err" id="pe" hidden></p>
        <button class="btn block" style="margin-top:14px" id="save">Save</button>
      </form>`;
    let image = p.image;
    $('#back').onclick = () => main();
    $('#f').onchange = async (e) => {
      const file = e.target.files[0]; if (!file) return;
      const fd = new FormData(); fd.append('image', file);
      $('#save').disabled = true; $('#save').textContent = 'Uploading photo…';
      try { image = (await api('/api/admin/upload', { method: 'POST', body: fd })).url; $('#pv').src = image; }
      catch (ex) { toast(ex.message); }
      $('#save').disabled = false; $('#save').textContent = 'Save';
    };
    $('#pf').onsubmit = async (e) => {
      e.preventDefault();
      const body = { name: $('#n').value, category: $('#c').value, price: Number($('#pr').value), stock: Number($('#s').value), description: $('#d').value, image, active: $('#a').checked };
      try {
        await api('/api/admin/products' + (p.id ? '/' + p.id : ''), { method: p.id ? 'PUT' : 'POST', body: JSON.stringify(body) });
        toast('Saved'); main();
      } catch (ex) { $('#pe').textContent = ex.message; $('#pe').hidden = false; }
    };
  }

  // ---- settings ----
  async function settingsPane(pane) {
    const s = await api('/api/admin/settings');
    const f = [['shop_name', 'Shop name'], ['shop_phone', 'Shop phone'], ['whatsapp', 'WhatsApp number (e.g. 256772123456)'],
      ['delivery_fee', 'Delivery fee (UGX)', 'number'], ['free_delivery_over', 'Free delivery for orders over (UGX, 0 = never)', 'number'], ['delivery_note', 'Delivery note shown to customers']];
    pane.innerHTML = `<form id="sf" class="box">${f.map(([k, l, t]) => `<label for="${k}">${l}</label><input id="${k}" ${t ? `type="${t}" min="0"` : ''} value="${esc(s[k])}">`).join('')}
      <button class="btn block" style="margin-top:14px">Save settings</button></form>`;
    $('#sf').onsubmit = async (e) => {
      e.preventDefault();
      const body = {}; for (const [k, , t] of f) body[k] = t ? Number($('#' + k).value) : $('#' + k).value;
      try { await api('/api/admin/settings', { method: 'PUT', body: JSON.stringify(body) }); toast('Settings saved'); } catch (ex) { toast(ex.message); }
    };
  }

  $('#logout').onclick = logout;
  main();
  // Keep the unread-chats badge fresh.
  setInterval(() => { if (!document.hidden) refreshBadge(); }, 20000);
})();
