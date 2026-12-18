# Beauty shop: catalogue + cash-on-delivery orders

A custom web app for a Kampala beauty shop (human hair, wigs, skincare, beauty equipment).
Customers browse products on their phone, add to cart and order. They pay **cash on delivery**.
No Shopify, no payment gateway. Own frontend and own backend.

## What's inside

| Part | What it does |
|---|---|
| `server.js` | Backend (Node.js + Express). Products, orders, admin API. |
| `db.js` | SQLite database (built into Node 22+). Stored in `data/shop.db`. |
| `public/index.html`, `app.js`, `style.css` | Storefront for customers (mobile-first, no framework, ~25 KB). |
| `public/admin.html`, `admin.js` | Admin page for the shop owner. |
| `public/sw.js`, `manifest.json` | Lets customers "Add to Home screen" on Android so it opens like an app, and loads fast on slow data. |
| `seed.js` | Adds 13 sample products with placeholder pictures. |
| `test/` | Automated tests for the order flow. |

### Customer side
- Anyone can browse by category (Human Hair, Wigs, Skincare, Beauty Equipment) and search.
- Product page with photo, price in UGX, stock ("Only 2 left", "Sold out"), quantity, and two buttons:
  **Chat with owner** (opens the chat with the product attached, so the shop sees which product it is) and **Place order** (goes straight to delivery details).
- **Account:** customers sign up with name, phone number and password, and log in with phone + password. Logging in is needed to order and to chat.
- Cart is saved on the phone. Checkout asks for area in Kampala, landmark and notes; name and phone come from the account.
- Gets an order code (e.g. `GB-7PV56`) and the total to have ready in cash.
- **My orders:** every order with its status (received, confirmed, on the way, delivered).
- **Chat with the shop** inside the app. A badge shows new replies.
- Forgot password: the customer calls the shop, the shop gives them a temporary one (see admin).
- Delivery fee is added automatically (default UGX 5,000, free over UGX 200,000; change in admin).

### Shop owner side (`/admin.html`)
- **Orders:** new / confirmed / out for delivery / delivered / cancelled. Tap to call or WhatsApp the customer.
  Marking **Delivered** counts the cash as collected. **Cancelled** puts stock back.
- **Chats:** every customer conversation, newest first, with unread counts. Reply from the admin page; the customer sees it on their phone within seconds. Messages about a product show the product's picture, name and price. Shows the customer's recent orders beside the chat.
- **Products:** add and edit products and prices, upload photos, set stock, hide products.
- **Customers:** search customers, message them, or give one a temporary password.
- Today's orders, cash collected, low-stock warnings.
- **Settings:** shop name, phone, WhatsApp number, delivery fee, free-delivery amount.

## Run it on a computer

Needs Node.js 22.5 or newer (https://nodejs.org).

```bash
npm install
npm run seed            # optional: sample products
ADMIN_PASSWORD=your-password npm start
```
On Windows PowerShell: `$env:ADMIN_PASSWORD="your-password"; npm start`

Open http://localhost:3000 for the shop and http://localhost:3000/admin.html for the admin.

Run the tests with `npm test`.

## Put it online (Railway, recommended)

Railway's Hobby plan is $5/month and includes $5 of usage, which is enough for a small shop. Storage is $0.15/GB/month.

1. Put this folder in a GitHub repository (private is fine).
2. Sign in at https://railway.com with GitHub and choose the **Hobby** plan.
3. **New Project > Deploy from GitHub repo** and pick the repository. Railway reads `railway.json` and builds the `Dockerfile`.
4. In the service, open **Variables** and add `ADMIN_PASSWORD` (at least 8 characters, keep it secret).
5. Right-click the service > **Attach volume**, mount path **`/data`**. This keeps the database and product photos safe across updates.
6. **Settings > Networking > Generate Domain**. That gives a link like `https://your-shop.up.railway.app`. You can add your own domain there later.
7. Open `https://<your-link>/admin.html`, log in, set the shop name, phone, WhatsApp and delivery fee in **Settings**, then add your products.

Every push to the GitHub repository redeploys the shop automatically.

### Other hosts
Anything that runs a Docker container with a persistent disk works (Render, Fly.io, a VPS). Mount the disk at `/data`.

| Variable | Meaning |
|---|---|
| `ADMIN_PASSWORD` | **Required online** (8+ characters). The app refuses to start without it. |
| `DATA_DIR` | Where the database and photos live (`/data` in the Docker image). Must be persistent. Back it up. |
| `PORT` | Port to listen on (the host usually sets this). |
| `SESSION_SECRET` | Optional. If not set, one is created and kept in the data folder. |

Health check: `GET /healthz`.

## Notes
- Prices are whole Uganda shillings. The server always recalculates prices, so customers can't change them.
- Stock goes down when an order is placed and back up if the order is cancelled.
- Passwords are stored hashed (scrypt). Repeated wrong logins are slowed down. Resetting a customer's password logs them out everywhere.
- Chat checks for new messages every few seconds while it is open (light on data). It does not send phone notifications; that would be a later step.
- To remove the sample products, hide them in admin (or delete `data/shop.db` before going live and don't run `seed`).
