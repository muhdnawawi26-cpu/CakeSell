import { SEED } from './seed.js';
import { validEmv, buildDynamicQr, demoMerchantPayload } from './emv.js';
import { HttpError, json, str, uid } from './http.js';
import { isUsable, calcDiscount, publicVoucher } from './voucher.js';
import { isAdmin, handleAdmin, bannerUrl } from './admin.js';

const SHIPPING_FEES = { standard: 8, express: 15, pickup: 0 };
const PAYMENT_METHODS = ['cod', 'fpx', 'card', 'qr', 'online'];
// FPX participating banks in Malaysia
const BANKS = ['Affin Bank', 'Agrobank', 'Alliance Bank', 'AmBank', 'Bank Islam', 'Bank Muamalat', 'Bank Rakyat', 'BSN', 'CIMB Bank', 'Citibank',
  'Hong Leong Bank', 'HSBC Bank', 'Kuwait Finance House', 'Maybank2u', 'OCBC Bank', 'Public Bank', 'RHB Bank', 'Standard Chartered', 'UOB Bank'];
const LEAD_DAYS = {};   // minimum days of notice per category (default 1)
const SESSION_DAYS = 30;
const CAKE_SIZES = ['6 inch', '8 inch'];
const MEDIA_RULES = {
  image: { max: 3e6, mimes: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] },
  video: { max: 10e6, mimes: ['video/mp4', 'video/webm', 'video/quicktime'] },
  audio: { max: 4e6, mimes: ['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/wav', 'audio/aac', 'audio/x-m4a'] }
};
const MEDIA_CHUNK_SIZE = 300000;
const IMAGE_QUERIES = {
  products: 'SELECT img FROM products WHERE id = ?',
  shops: 'SELECT photo AS img FROM shops WHERE id = ?',
  banners: 'SELECT image AS img FROM banners WHERE id = ?'
};
const SHOP_NAME_TAKEN = 'That shop name is already taken – please choose another';

// FPX and card are simulated (no money moves). Set DEMO_PAYMENTS to "off" in wrangler.jsonc before taking real orders.
const demoPaymentsOn = env => env.DEMO_PAYMENTS !== 'off';
const stripeOn = env => !!env.STRIPE_SECRET_KEY;
const roundMoney = n => Math.round(n * 100) / 100;
const toCents = n => Math.round(n * 100);
const ok = () => json({ ok: true });

/* ---------- crypto ---------- */

const toHex = buffer => [...new Uint8Array(buffer)].map(b => b.toString(16).padStart(2, '0')).join('');
const fromHex = hex => new Uint8Array(hex.match(/../g).map(pair => parseInt(pair, 16)));
const sha256 = async text => toHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));

// compares every character so the time taken does not reveal where two secrets differ
function safeEqual(a, b) {
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

async function hashPassword(password, saltHex) {
  const salt = saltHex ? fromHex(saltHex) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100000 }, key, 256);
  return toHex(salt) + ':' + toHex(bits);
}

async function verifyPassword(password, stored) {
  const [salt, expected] = stored.split(':');
  const actual = (await hashPassword(password, salt)).split(':')[1];
  return safeEqual(actual, expected);
}

/* ---------- sessions ---------- */

const sessionCookie = (token, maxAge) => `sid=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAge}`;

function sessionToken(req) {
  const match = /(?:^|;\s*)sid=([a-f0-9]{64})/.exec(req.headers.get('Cookie') || '');
  return match ? match[1] : null;
}

// only a hash of the token is stored, so a leaked database cannot be used to log in
async function createSession(env, userId) {
  const token = toHex(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.prepare('INSERT INTO sessions (token, user_id, expires) VALUES (?, ?, ?)')
    .bind(await sha256(token), userId, Date.now() + SESSION_DAYS * 864e5).run();
  return sessionCookie(token, SESSION_DAYS * 86400);
}

async function currentUser(env, req) {
  const token = sessionToken(req);
  if (!token) return null;
  const user = await env.DB.prepare(
    'SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires > ?'
  ).bind(await sha256(token), Date.now()).first();
  return user || null;
}

/* ---------- row mappers ---------- */

function publicUser(u) {
  if (!u) return u;
  return { id: u.id, name: u.name, email: u.email, role: u.role, shopId: u.shop_id, phone: u.phone, address: u.address };
}

const mapShop = s => ({
  id: s.id, name: s.name, city: s.city, emoji: s.emoji,
  img: s.has_photo ? `/api/shopimg/${s.id}?v=${s.photo_v}` : '',
  rating: s.avg_rating || 0, ratings: s.n_ratings || 0,
  joined: s.joined, about: s.about, hasQr: !!s.qr_payload
});

const mapProduct = p => ({
  id: p.id, shopId: p.shop_id, cat: p.cat, name: p.name, emoji: p.emoji, hue: p.hue, price: p.price, oldPrice: p.old_price,
  options: JSON.parse(p.options), stock: p.stock, sold: p.sold, rating: p.rating, desc: p.descr,
  img: p.has_img ? `/api/img/${p.id}?v=${p.updated}` : ''
});

const mapReview = r => ({ id: r.id, productId: r.product_id, user: r.user_name, rating: r.rating, text: r.text, date: r.date });

const mapOrder = o => ({
  id: o.id, userId: o.user_id, shopId: o.shop_id, status: o.status, created: o.created, items: JSON.parse(o.items),
  subtotal: o.subtotal, shipping: o.shipping, discount: o.discount, total: o.total, ship: o.ship, pay: o.pay,
  name: o.name, phone: o.phone, address: o.address, date: o.date, slot: o.slot, msg: o.msg, note: o.note,
  reviewed: JSON.parse(o.reviewed || '{}'), paid: !!o.paid, bank: o.bank || ''
});

const mapMessage = m => ({
  id: m.id, shopId: m.shop_id, buyerId: m.buyer_id, buyerName: m.buyer_name, from: m.sender, body: m.body, pid: m.product_id,
  media: m.media_id ? { url: `/api/media/${m.media_id}`, type: m.media_type, size: m.media_size } : null,
  created: m.created, read: !!m.read
});

/* ---------- seeding (first request on an empty database) ---------- */

async function ensureSeed(env) {
  const shopCount = await env.DB.prepare('SELECT COUNT(*) AS n FROM shops').first();
  if (shopCount.n > 0) return;

  const statements = [];
  for (const u of SEED.users) {
    statements.push(env.DB.prepare('INSERT OR IGNORE INTO users (id,name,email,pass,role,shop_id,phone,address) VALUES (?,?,?,?,?,?,?,?)')
      .bind(u.id, u.name, u.email, await hashPassword(u.password), u.role, u.shopId || null, u.phone || '', u.address || ''));
  }
  for (const s of SEED.shops) {
    statements.push(env.DB.prepare('INSERT OR IGNORE INTO shops (id,name,city,emoji,rating,followers,joined,about) VALUES (?,?,?,?,?,?,?,?)')
      .bind(s.id, s.name, s.city, s.emoji, s.rating, s.followers, s.joined, s.about));
  }
  for (const p of SEED.products) {
    statements.push(env.DB.prepare('INSERT OR IGNORE INTO products (id,shop_id,cat,name,emoji,hue,price,old_price,options,stock,sold,rating,descr,img,updated) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .bind(p.id, p.shopId, p.cat, p.name, p.emoji, p.hue, p.price, p.oldPrice || 0, JSON.stringify(p.options), p.stock, p.sold, p.rating, p.desc, '', 0));
  }
  for (const r of SEED.reviews) {
    statements.push(env.DB.prepare('INSERT OR IGNORE INTO reviews (id,product_id,user_name,rating,text,date) VALUES (?,?,?,?,?,?)')
      .bind(r.id, r.productId, r.user, r.rating, r.text, r.date));
  }
  await env.DB.batch(statements);
}

/* ---------- storefront data ---------- */

async function bootstrap(env, user) {
  await ensureSeed(env);
  await expirePending(env);

  const ownShopId = (user && user.shop_id) || '-';
  const noRows = { results: [] };
  const [shops, products, reviews, orders, messages, vouchers, banners] = await Promise.all([
    env.DB.prepare(`SELECT s.id, s.name, s.city, s.emoji, s.joined, s.about, s.qr_payload, s.photo_v, (length(s.photo) > 0) AS has_photo,
      (SELECT ROUND(AVG(r.rating), 1) FROM reviews r JOIN products p ON p.id = r.product_id WHERE p.shop_id = s.id) AS avg_rating,
      (SELECT COUNT(*) FROM reviews r JOIN products p ON p.id = r.product_id WHERE p.shop_id = s.id) AS n_ratings
      FROM shops s`).all(),
    env.DB.prepare("SELECT id,shop_id,cat,name,emoji,hue,price,old_price,options,stock,sold,rating,descr,updated,(img != '') AS has_img FROM products").all(),
    env.DB.prepare('SELECT * FROM reviews ORDER BY date DESC').all(),
    user
      ? env.DB.prepare("SELECT * FROM orders WHERE user_id = ? OR (shop_id = ? AND status != 'pending') ORDER BY created DESC LIMIT 300").bind(user.id, ownShopId).all()
      : noRows,
    user
      ? env.DB.prepare('SELECT m.*, u.name AS buyer_name FROM messages m JOIN users u ON u.id = m.buyer_id WHERE m.buyer_id = ? OR m.shop_id = ? ORDER BY m.created DESC LIMIT 600').bind(user.id, ownShopId).all()
      : noRows,
    env.DB.prepare('SELECT * FROM vouchers WHERE active = 1 ORDER BY code').all(),
    env.DB.prepare('SELECT id, title, link, updated FROM banners WHERE active = 1 ORDER BY position, id').all()
  ]);

  const ownShop = shops.results.find(s => s.id === ownShopId);
  return {
    categories: SEED.categories,
    vouchers: vouchers.results.filter(v => isUsable(v)).map(publicVoucher),
    shops: shops.results.map(mapShop),
    products: products.results.map(mapProduct),
    reviews: reviews.results.map(mapReview),
    orders: orders.results.map(mapOrder),
    messages: messages.results.reverse().map(mapMessage),
    banners: banners.results.map(b => ({ id: b.id, title: b.title, link: b.link, img: bannerUrl(b) })),
    me: publicUser(user),
    isAdmin: isAdmin(env, user),
    onlinePayments: stripeOn(env),
    demoPayments: demoPaymentsOn(env),
    banks: BANKS,
    shopQr: ownShop?.qr_payload || ''   // only the owner receives their own QR payload
  };
}

/* ---------- accounts and shops ---------- */

async function shopNameTaken(env, name, ownShopId) {
  const shop = await env.DB.prepare('SELECT id FROM shops WHERE lower(name) = lower(?)').bind(name).first();
  return !!shop && shop.id !== ownShopId;
}

async function createShop(env, userId, rawName, rawCity) {
  const name = str(rawName, 60, 2), city = str(rawCity, 60, 1);
  if (await shopNameTaken(env, name)) throw new HttpError(409, SHOP_NAME_TAKEN);

  const shopId = uid('s');
  await env.DB.batch([
    env.DB.prepare('INSERT INTO shops (id,name,city,emoji,rating,followers,joined,about) VALUES (?,?,?,?,?,?,?,?)')
      .bind(shopId, name, city, '🧁', 5, 0, String(new Date().getFullYear()), 'Welcome to my shop!'),
    env.DB.prepare("UPDATE users SET role = 'seller', shop_id = ? WHERE id = ?").bind(shopId, userId)
  ]);
}

async function register(env, body) {
  const name = str(body.name, 60, 1);
  const email = str(body.email, 120, 3).toLowerCase();
  const password = str(body.password, 100, 6);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, 'Invalid email');

  // check the shop details before creating the user, so a taken name does not leave a half-made account
  const wantsShop = body.role === 'seller';
  let shopName = '', city = '';
  if (wantsShop) {
    shopName = str(body.shopName, 60, 2);
    city = str(body.city, 60, 1);
    if (await shopNameTaken(env, shopName)) throw new HttpError(409, SHOP_NAME_TAKEN);
  }

  const userId = uid('u');
  try {
    await env.DB.prepare('INSERT INTO users (id,name,email,pass,role) VALUES (?,?,?,?,?)')
      .bind(userId, name, email, await hashPassword(password), 'buyer').run();
  } catch {
    throw new HttpError(409, 'Email already registered');
  }
  if (wantsShop) await createShop(env, userId, shopName, city);
  return createSession(env, userId);
}

async function login(env, body) {
  const email = str(body.email, 120).toLowerCase();
  const password = str(body.password, 100);
  const user = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
  if (!user || !(await verifyPassword(password, user.pass))) throw new HttpError(401, 'Wrong email or password');
  return createSession(env, user.id);
}

async function logout(env, req) {
  const token = sessionToken(req);
  if (token) await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(await sha256(token)).run();
  return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie('', 0) });
}

async function updateProfile(env, user, body) {
  const name = str(body.name, 60, 1), phone = str(body.phone, 20), address = str(body.address, 300);
  const statements = [env.DB.prepare('UPDATE users SET name=?, phone=?, address=? WHERE id=?').bind(name, phone, address, user.id)];
  if (body.password) {
    const hashed = await hashPassword(str(body.password, 100, 6));
    statements.push(env.DB.prepare('UPDATE users SET pass=? WHERE id=?').bind(hashed, user.id));
  }
  await env.DB.batch(statements);
}

async function saveShopPhoto(env, shopId, photo) {
  if (photo === '') {
    await env.DB.prepare("UPDATE shops SET photo='', photo_v=? WHERE id=?").bind(Date.now(), shopId).run();
    return;
  }
  const isImage = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+\/=]+$/.test(photo);
  if (!isImage || photo.length > 700000) throw new HttpError(400, 'Invalid or too large photo');
  await env.DB.prepare('UPDATE shops SET photo=?, photo_v=? WHERE id=?').bind(photo, Date.now(), shopId).run();
}

async function updateShop(env, user, body) {
  if (!user.shop_id) throw new HttpError(403, 'Seller account required');
  const name = str(body.name, 60, 2);
  if (await shopNameTaken(env, name, user.shop_id)) throw new HttpError(409, SHOP_NAME_TAKEN);
  await env.DB.prepare('UPDATE shops SET name=?, city=?, about=? WHERE id=?')
    .bind(name, str(body.city, 60, 1), str(body.about, 500), user.shop_id).run();
  if (typeof body.photo === 'string') await saveShopPhoto(env, user.shop_id, body.photo);
}

async function saveShopQr(env, user, body) {
  if (!user.shop_id) throw new HttpError(403, 'Owner only');
  const payload = typeof body.payload === 'string' ? body.payload.trim() : '';
  if (payload && (payload.length > 700 || !validEmv(payload))) {
    throw new HttpError(400, "That doesn't look like a DuitNow / bank QR code. Upload the QR from your banking or e-wallet app (DuitNow QR).");
  }
  await env.DB.prepare('UPDATE shops SET qr_payload = ? WHERE id = ?').bind(payload, user.shop_id).run();
}

/* ---------- Stripe hosted Checkout (card and bank details are typed on Stripe's page, never seen here) ---------- */

// Stripe expects nested objects as form fields, e.g. line_items[0][quantity]=1
function formEncode(object, prefix = '') {
  const fields = [];
  for (const [key, value] of Object.entries(object)) {
    const name = prefix ? `${prefix}[${key}]` : key;
    if (value === undefined || value === null) continue;
    if (typeof value === 'object') fields.push(...formEncode(value, name));
    else fields.push(`${encodeURIComponent(name)}=${encodeURIComponent(value)}`);
  }
  return fields;
}

async function stripeApi(env, path, method = 'GET', params) {
  const headers = { Authorization: 'Bearer ' + env.STRIPE_SECRET_KEY };
  if (params) headers['Content-Type'] = 'application/x-www-form-urlencoded';

  const response = await fetch((env.STRIPE_API_BASE || 'https://api.stripe.com') + '/v1/' + path, {
    method, headers, body: params ? formEncode(params).join('&') : undefined
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.error('stripe error', response.status, data?.error?.message);
    throw new HttpError(502, 'The payment provider is unavailable right now. Please try again, or choose cash on delivery.');
  }
  return data;
}

// not fatal if it fails: the old Stripe session expires on its own
async function expireStripeSession(env, sessionId) {
  await stripeApi(env, `checkout/sessions/${sessionId}/expire`, 'POST', {})
    .catch(error => console.error('could not expire stripe session', sessionId, error.message));
}

async function createCheckout(env, origin, userId, orders) {
  const ids = orders.map(o => o.id);
  const totalCents = orders.reduce((sum, o) => sum + toCents(o.total), 0);
  if (totalCents < 200) throw new HttpError(400, 'Online payment needs an order total of at least RM2');

  const session = await stripeApi(env, 'checkout/sessions', 'POST', {
    mode: 'payment', client_reference_id: userId,
    success_url: `${origin}/?session_id={CHECKOUT_SESSION_ID}#/orders`,
    cancel_url: `${origin}/?payment=cancelled#/orders`,
    expires_at: Math.floor(Date.now() / 1000) + 31 * 60,
    metadata: { order_ids: ids.join(',') },
    line_items: [{ quantity: 1, price_data: { currency: 'myr', unit_amount: totalCents, product_data: { name: 'CakeSell order ' + ids.join(', ') } } }]
  });
  await env.DB.batch(ids.map(id =>
    env.DB.prepare('UPDATE orders SET stripe_session = ?, pay_by = ? WHERE id = ?').bind(session.id, Date.now() + 35 * 60000, id)));
  return session;
}

// the status check in the WHERE clause means stock is only ever returned once
async function cancelOrder(env, order, fromStatus) {
  const result = await env.DB.prepare('UPDATE orders SET status = ? WHERE id = ? AND status = ?').bind('cancelled', order.id, fromStatus).run();
  if (result.meta.changes !== 1) return false;
  await env.DB.batch(JSON.parse(order.items).map(item =>
    env.DB.prepare('UPDATE products SET stock = stock + ?1, sold = MAX(0, sold - ?1) WHERE id = ?2').bind(item.qty, item.pid)));
  return true;
}

// unpaid orders release their reserved stock once pay_by has passed
async function expirePending(env) {
  const { results } = await env.DB.prepare("SELECT * FROM orders WHERE status = 'pending' AND pay_by > 0 AND pay_by < ?").bind(Date.now()).all();
  for (const order of results) await cancelOrder(env, order, 'pending');
}

async function markPaid(env, session) {
  const { results: orders } = await env.DB.prepare('SELECT * FROM orders WHERE stripe_session = ?').bind(session.id).all();
  if (!orders.length) return;

  const expectedCents = orders.reduce((sum, o) => sum + toCents(o.total), 0);
  if (session.amount_total !== expectedCents || session.currency !== 'myr') {
    console.error('payment amount mismatch', session.id);
    return;
  }

  for (const order of orders) {
    if (order.status === 'pending') {
      await env.DB.prepare("UPDATE orders SET status = 'toship', paid = 1 WHERE id = ? AND status = 'pending'").bind(order.id).run();
      continue;
    }
    if (order.status !== 'cancelled' || order.paid) continue;
    // the customer paid just as the order was cancelled or expired, so flag it for a refund
    console.error('PAID BUT CANCELLED – refund needed', order.id, session.id);
    await env.DB.prepare('UPDATE orders SET paid = 1 WHERE id = ?').bind(order.id).run();
  }
}

async function verifyStripeSignature(secret, payload, header) {
  const parts = (header || '').split(',').map(part => part.trim().split('='));
  const timestamp = parts.find(([key]) => key === 't')?.[1];
  const signatures = parts.filter(([key]) => key === 'v1').map(([, value]) => value);
  if (!timestamp || !signatures.length) return false;
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;

  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const expected = toHex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${timestamp}.${payload}`)));
  return signatures.some(signature => safeEqual(signature, expected));
}

async function stripeWebhook(req, env) {
  if (!env.STRIPE_WEBHOOK_SECRET) return json({ error: 'Webhook not configured' }, 503);
  const payload = await req.text();
  const signed = await verifyStripeSignature(env.STRIPE_WEBHOOK_SECRET, payload, req.headers.get('Stripe-Signature'));
  if (!signed) return json({ error: 'Bad signature' }, 400);

  const event = JSON.parse(payload);
  const session = event.data?.object || {};
  const paidNow = (event.type === 'checkout.session.completed' && session.payment_status === 'paid')
    || event.type === 'checkout.session.async_payment_succeeded';
  const failed = event.type === 'checkout.session.async_payment_failed' || event.type === 'checkout.session.expired';

  if (paidNow) await markPaid(env, session);
  if (failed) {
    const { results } = await env.DB.prepare("SELECT * FROM orders WHERE stripe_session = ? AND status = 'pending'").bind(session.id).all();
    for (const order of results) await cancelOrder(env, order, 'pending');
  }
  return json({ received: true });
}

// called when the customer comes back from Stripe, in case the webhook has not arrived yet
async function confirmPayment(env, user, body) {
  const sessionId = String(body.sessionId || '');
  if (!/^cs_\w+$/.test(sessionId) || !stripeOn(env)) throw new HttpError(400, 'Invalid payment session');
  const session = await stripeApi(env, 'checkout/sessions/' + sessionId);
  if (session.client_reference_id !== user.id) throw new HttpError(403, 'Not your payment');

  const paid = session.payment_status === 'paid';
  if (paid) await markPaid(env, session);
  const order = await env.DB.prepare('SELECT status, paid FROM orders WHERE stripe_session = ? AND user_id = ?').bind(sessionId, user.id).first();
  return { paid, status: order ? order.status : 'unknown' };
}

/* ---------- placing orders ---------- */

function checkPaymentChoice(env, body) {
  if (!(body.ship in SHIPPING_FEES)) throw new HttpError(400, 'Invalid shipping');
  if (!PAYMENT_METHODS.includes(body.pay)) throw new HttpError(400, 'Invalid payment');
  if (body.pay === 'online' && !stripeOn(env)) throw new HttpError(400, 'Card/online payment is not available yet – please choose another method');
  if ((body.pay === 'fpx' || body.pay === 'card') && !demoPaymentsOn(env)) throw new HttpError(400, 'This payment method is not available');
  if (body.pay === 'fpx' && !BANKS.includes(body.bank)) throw new HttpError(400, 'Please choose your bank');
}

// prices come from the database, never from the browser
async function loadCartLines(env, user, items) {
  const ids = [...new Set(items.map(item => String(item.pid)))];
  const placeholders = ids.map(() => '?').join(',');
  const { results: products } = await env.DB.prepare(`SELECT * FROM products WHERE id IN (${placeholders})`).bind(...ids).all();
  if (user.shop_id && products.some(p => p.shop_id === user.shop_id)) throw new HttpError(400, "You can't buy products from your own shop");

  const productById = Object.fromEntries(products.map(p => [p.id, p]));
  return items.map(item => {
    const product = productById[String(item.pid)];
    const qty = Number.isInteger(item.qty) ? item.qty : 0;
    if (!product) throw new HttpError(400, 'A product in your cart is no longer available');
    if (qty < 1 || qty > 50) throw new HttpError(400, 'Invalid quantity');
    const option = JSON.parse(product.options).find(o => o.label === item.opt);
    if (!option) throw new HttpError(400, `Option no longer available for ${product.name}`);
    return { product, opt: option.label, price: option.price, qty };
  });
}

async function applyVoucher(env, rawCode, subtotal, shippingTotal) {
  const code = String(rawCode || '').trim().toUpperCase();
  if (!code) return { discount: 0, shipDisc: 0 };
  const voucher = await env.DB.prepare('SELECT * FROM vouchers WHERE code = ?').bind(code).first();
  if (!voucher || !isUsable(voucher)) throw new HttpError(400, 'This voucher is no longer available');
  if (subtotal < voucher.min_spend) throw new HttpError(400, `Voucher ${code} needs a minimum spend of RM${voucher.min_spend}`);
  return calcDiscount(voucher, subtotal, shippingTotal);
}

const orderItem = ({ product, opt, price, qty }) => ({
  pid: product.id, name: product.name, emoji: product.emoji, hue: product.hue,
  img: product.img ? `/api/img/${product.id}?v=${product.updated}` : '',
  opt, price, qty
});

async function placeOrder(env, user, body, origin) {
  if (!Array.isArray(body.items) || !body.items.length || body.items.length > 30) throw new HttpError(400, 'Cart is empty');
  checkPaymentChoice(env, body);
  const delivery = {
    name: str(body.name, 80, 1), phone: str(body.phone, 20, 8), address: str(body.address, 300, 5),
    slot: str(body.slot, 30, 1), msg: str(body.msg, 40), note: str(body.note, 300)
  };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(body.date || '')) throw new HttpError(400, 'Invalid delivery date');

  const lines = await loadCartLines(env, user, body.items);
  const leadDays = Math.max(1, ...lines.map(line => LEAD_DAYS[line.product.cat] || 1));
  const earliestDate = new Date(Date.now() + (leadDays - 1) * 864e5).toISOString().slice(0, 10);
  if (body.date < earliestDate) throw new HttpError(400, `This order needs at least ${leadDays} day(s) notice`);

  const linesByShop = {};
  const qtyByProduct = {};
  let subtotal = 0;
  for (const line of lines) {
    (linesByShop[line.product.shop_id] ||= []).push(line);
    qtyByProduct[line.product.id] = (qtyByProduct[line.product.id] || 0) + line.qty;
    subtotal += line.price * line.qty;
  }
  const shopCount = Object.keys(linesByShop).length;
  const fee = SHIPPING_FEES[body.ship];
  // checked before any stock is touched
  const voucher = await applyVoucher(env, body.voucher, subtotal, fee * shopCount);

  // CHECK(stock >= 0) on the table aborts the whole batch if something has run out
  const statements = Object.entries(qtyByProduct).map(([productId, qty]) =>
    env.DB.prepare('UPDATE products SET stock = stock - ?1, sold = sold + ?1 WHERE id = ?2').bind(qty, productId));

  const online = body.pay === 'online';
  const waitsForPayment = online || body.pay === 'fpx' || body.pay === 'qr';
  const minutesToPay = body.pay === 'qr' ? 60 : 35;
  const created = Date.now();
  const newOrders = [];

  Object.entries(linesByShop).forEach(([shopId, shopLines], index) => {
    const shopSubtotal = shopLines.reduce((sum, line) => sum + line.price * line.qty, 0);
    const discount = subtotal ? voucher.discount * shopSubtotal / subtotal : 0;
    const shipDiscount = voucher.shipDisc / shopCount;
    const total = roundMoney(shopSubtotal + fee - shipDiscount - discount);
    const id = 'CS' + created.toString(36).toUpperCase() + index;
    const items = JSON.stringify(shopLines.map(orderItem));

    statements.push(env.DB.prepare('INSERT INTO orders (id,user_id,shop_id,status,created,items,subtotal,shipping,discount,total,ship,pay,name,phone,address,date,slot,msg,note,reviewed,pay_by,bank,paid) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .bind(id, user.id, shopId, waitsForPayment ? 'pending' : 'toship', created + index, items,
        roundMoney(shopSubtotal), roundMoney(fee - shipDiscount), roundMoney(discount), total,
        body.ship, body.pay, delivery.name, delivery.phone, delivery.address, body.date, delivery.slot, delivery.msg, delivery.note,
        '{}', waitsForPayment ? Date.now() + minutesToPay * 60000 : 0,
        body.pay === 'fpx' ? body.bank : '', body.pay === 'card' ? 1 : 0));
    newOrders.push({ id, total, items });
  });

  try {
    await env.DB.batch(statements);
  } catch (error) {
    if (!/CHECK|constraint/i.test(String(error.message))) throw error;
    throw new HttpError(409, 'Sorry, one of the items just sold out or has less stock than you ordered');
  }

  if (!user.phone || !user.address) {
    await env.DB.prepare("UPDATE users SET phone = CASE WHEN phone = '' THEN ? ELSE phone END, address = CASE WHEN address = '' THEN ? ELSE address END WHERE id = ?")
      .bind(delivery.phone, delivery.address, user.id).run();
  }

  const ids = newOrders.map(o => o.id);
  if (!online) return { ids, next: waitsForPayment ? 'pay' : undefined };

  try {
    const session = await createCheckout(env, origin, user.id, newOrders);
    return { ids, payUrl: session.url };
  } catch (error) {
    // the payment provider could not be reached, so undo the stock reservation
    for (const order of newOrders) await cancelOrder(env, order, 'pending');
    throw error;
  }
}

/* ---------- paying and updating orders ---------- */

async function getOwnOrder(env, user, orderId) {
  const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ? AND user_id = ?').bind(orderId, user.id).first();
  if (!order) throw new HttpError(404, 'Order not found');
  return order;
}

async function payNow(env, origin, user, orderId) {
  if (!stripeOn(env)) throw new HttpError(400, 'Online payment is not available');
  const order = await getOwnOrder(env, user, orderId);
  if (order.status !== 'pending') throw new HttpError(400, 'This order is not waiting for payment');
  const session = await createCheckout(env, origin, user.id, [{ id: order.id, total: order.total }]);
  if (order.stripe_session) await expireStripeSession(env, order.stripe_session);
  return { payUrl: session.url };
}

// the simulated "bank approval" page
async function demoPay(env, user, orderId, body) {
  if (!demoPaymentsOn(env)) throw new HttpError(400, 'Demo payments are switched off');
  const order = await getOwnOrder(env, user, orderId);
  if (order.pay !== 'fpx' || order.status !== 'pending') throw new HttpError(400, 'This order is not waiting for an online-banking payment');
  if (body.result !== 'success') return { paid: false };

  const result = await env.DB.prepare("UPDATE orders SET status = 'toship', paid = 1 WHERE id = ? AND status = 'pending'").bind(orderId).run();
  if (result.meta.changes !== 1) throw new HttpError(409, 'Order was just updated – please refresh');
  return { paid: true };
}

async function orderQr(env, user, orderId) {
  const order = await getOwnOrder(env, user, orderId);
  if (order.pay !== 'qr' || !['pending', 'verifying'].includes(order.status)) throw new HttpError(400, 'This order does not need a QR payment');

  const shop = await env.DB.prepare('SELECT name, qr_payload FROM shops WHERE id = ?').bind(order.shop_id).first();
  const shopPayload = shop?.qr_payload;
  return {
    payload: buildDynamicQr(shopPayload || demoMerchantPayload(), order.total, order.id),
    demo: !shopPayload, amount: order.total, ref: order.id,
    shop: shop ? shop.name : '', payBy: order.pay_by, status: order.status
  };
}

// the buyer says they have paid, and the shop still has to verify it
async function claimPaid(env, user, orderId) {
  const order = await getOwnOrder(env, user, orderId);
  if (order.pay !== 'qr' || order.status !== 'pending') throw new HttpError(400, 'Nothing to confirm for this order');
  await env.DB.prepare("UPDATE orders SET status = 'verifying' WHERE id = ? AND status = 'pending'").bind(orderId).run();
}

async function sellerPayment(env, user, orderId, action) {
  if (!user.shop_id) throw new HttpError(403, 'Owner only');
  const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ? AND shop_id = ?').bind(orderId, user.shop_id).first();
  if (!order || order.pay !== 'qr' || order.status !== 'verifying') throw new HttpError(400, 'This order is not waiting for payment verification');

  if (action === 'confirm') {
    await env.DB.prepare("UPDATE orders SET status = 'toship', paid = 1 WHERE id = ? AND status = 'verifying'").bind(orderId).run();
    return;
  }
  if (action !== 'reject') throw new HttpError(400, 'Invalid action');
  await env.DB.prepare("UPDATE orders SET status = 'pending', pay_by = ? WHERE id = ? AND status = 'verifying'")
    .bind(Date.now() + 60 * 60000, orderId).run();
}

function canChangeStatus(from, to, isBuyer, isSeller) {
  if (to === 'cancelled') return (from === 'pending' && isBuyer) || from === 'toship';
  if (to === 'shipping') return from === 'toship' && isSeller;
  if (to === 'completed') return from === 'shipping';
  return false;
}

async function changeStatus(env, user, orderId, status) {
  const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first();
  if (!order) throw new HttpError(404, 'Order not found');
  const isBuyer = order.user_id === user.id;
  const isSeller = !!user.shop_id && order.shop_id === user.shop_id;
  if (!isBuyer && !isSeller) throw new HttpError(403, 'Not allowed');
  if (!canChangeStatus(order.status, status, isBuyer, isSeller)) throw new HttpError(400, 'This change is not allowed for the current order status');

  if (status === 'cancelled') {
    if (!(await cancelOrder(env, order, order.status))) throw new HttpError(409, 'Order was just updated – please refresh');
    if (order.status === 'pending' && order.stripe_session && stripeOn(env)) await expireStripeSession(env, order.stripe_session);
    return;
  }
  const result = await env.DB.prepare('UPDATE orders SET status = ? WHERE id = ? AND status = ?').bind(status, orderId, order.status).run();
  if (result.meta.changes !== 1) throw new HttpError(409, 'Order was just updated – please refresh');
}

/* ---------- reviews and products ---------- */

async function addReviews(env, user, body) {
  const order = await getOwnOrder(env, user, String(body.orderId));
  if (order.status !== 'completed') throw new HttpError(400, 'You can rate after the order is completed');

  const items = JSON.parse(order.items);
  const reviewed = JSON.parse(order.reviewed || '{}');
  const today = new Date().toISOString().slice(0, 10);
  const statements = [];
  for (const review of Array.isArray(body.reviews) ? body.reviews : []) {
    if (!items.some(item => item.pid === review.pid) || reviewed[review.pid]) continue;
    const rating = Math.min(5, Math.max(1, parseInt(review.rating) || 5));
    reviewed[review.pid] = true;
    statements.push(
      env.DB.prepare('INSERT INTO reviews (id,product_id,user_name,rating,text,date) VALUES (?,?,?,?,?,?)')
        .bind(uid('r'), review.pid, user.name, rating, str(review.text, 500) || '(no comment)', today),
      env.DB.prepare('UPDATE products SET rating = (SELECT ROUND(AVG(rating), 1) FROM reviews WHERE product_id = ?1) WHERE id = ?1')
        .bind(review.pid));
  }
  if (!statements.length) return;
  statements.push(env.DB.prepare('UPDATE orders SET reviewed = ? WHERE id = ?').bind(JSON.stringify(reviewed), order.id));
  await env.DB.batch(statements);
}

function readOptions(body) {
  if (!Array.isArray(body.options) || !body.options.length || body.options.length > 12) throw new HttpError(400, 'Add at least one option');
  const options = body.options.map(o => ({ label: str(o.label, 40, 1), price: roundMoney(Number(o.price)) }));
  if (options.some(o => !(o.price > 0 && o.price < 100000))) throw new HttpError(400, 'Invalid price');

  if (body.cat !== 'cake') {
    if (options.length !== 1 || options[0].label !== 'Standard') throw new HttpError(400, 'Only cakes have size options');
    return options;
  }
  const labels = new Set(options.map(o => o.label));
  if (labels.size !== options.length || options.some(o => !CAKE_SIZES.includes(o.label))) throw new HttpError(400, 'Sizes must be 6 inch and/or 8 inch');
  return options;
}

// null keeps the current picture, '' clears it, a data URL replaces it
function readImageChange(img) {
  if (typeof img !== 'string') return null;
  if (img === '') return '';
  if (!img.startsWith('data:image/')) return null;
  if (img.length > 700000) throw new HttpError(400, 'Photo too large');
  return img;
}

async function saveProduct(env, user, body) {
  if (user.role !== 'seller' || !user.shop_id) throw new HttpError(403, 'Seller account required');
  const name = str(body.name, 100, 1);
  const description = str(body.desc, 2000, 1);
  const emoji = str(body.emoji, 8) || '🎂';
  if (!SEED.categories.some(c => c.id === body.cat)) throw new HttpError(400, 'Invalid category');
  const options = readOptions(body);
  const stock = parseInt(body.stock);
  if (!(stock >= 0 && stock < 100000)) throw new HttpError(400, 'Invalid stock');

  const oldPrice = Math.max(0, roundMoney(Number(body.oldPrice) || 0));
  const price = Math.min(...options.map(o => o.price));
  const image = readImageChange(body.img);
  const missingPicture = body.id ? image === '' : !image;
  if (missingPicture) throw new HttpError(400, 'A product picture is required');

  const now = Date.now();
  if (!body.id) {
    await env.DB.prepare('INSERT INTO products (id,shop_id,cat,name,emoji,hue,price,old_price,options,stock,sold,rating,descr,img,updated) VALUES (?,?,?,?,?,?,?,?,?,?,0,5,?,?,?)')
      .bind(uid('p'), user.shop_id, body.cat, name, emoji, Math.floor(Math.random() * 360), price, oldPrice, JSON.stringify(options), stock, description, image, now).run();
    return;
  }

  const productId = String(body.id);
  const product = await env.DB.prepare('SELECT shop_id FROM products WHERE id = ?').bind(productId).first();
  if (!product || product.shop_id !== user.shop_id) throw new HttpError(403, 'Not your product');

  const keepImage = image === null;
  const values = [body.cat, name, emoji, price, oldPrice, JSON.stringify(options), stock, description, now];
  if (!keepImage) values.push(image);
  await env.DB.prepare(`UPDATE products SET cat=?,name=?,emoji=?,price=?,old_price=?,options=?,stock=?,descr=?,updated=?${keepImage ? '' : ',img=?'} WHERE id=?`)
    .bind(...values, productId).run();
}

async function deleteProduct(env, user, productId) {
  const result = await env.DB.prepare('DELETE FROM products WHERE id = ? AND shop_id = ?').bind(productId, user.shop_id || '-').run();
  if (!result.meta.changes) throw new HttpError(403, 'Not your product');
}

/* ---------- messages and chat media ---------- */

async function findChat(env, user, rawShopId, rawBuyerId) {
  const shopId = String(rawShopId || '');
  const shop = await env.DB.prepare('SELECT id FROM shops WHERE id = ?').bind(shopId).first();
  if (!shop) throw new HttpError(404, 'Shop not found');

  const isSeller = !!user.shop_id && user.shop_id === shopId;
  const sender = isSeller ? 'seller' : 'buyer';
  let buyerId = user.id;
  if (isSeller) {
    // a shop can only reply to someone who wrote to it first
    buyerId = String(rawBuyerId || '');
    const earlier = await env.DB.prepare("SELECT 1 FROM messages WHERE shop_id = ? AND buyer_id = ? AND sender = 'buyer' LIMIT 1").bind(shopId, buyerId).first();
    if (!earlier) throw new HttpError(404, 'No such conversation');
  }

  const recent = await env.DB.prepare('SELECT COUNT(*) AS n FROM messages WHERE created > ? AND shop_id = ? AND buyer_id = ? AND sender = ?')
    .bind(Date.now() - 60000, shopId, buyerId, sender).first();
  if (recent.n >= 10) throw new HttpError(429, 'You are sending messages too fast – please wait a moment');
  return { shopId, buyerId, sender };
}

// the product a message is about, ignored unless it belongs to that shop
async function chatProductId(env, shopId, rawProductId) {
  const productId = String(rawProductId || '');
  if (!productId) return '';
  const product = await env.DB.prepare('SELECT 1 FROM products WHERE id = ? AND shop_id = ?').bind(productId, shopId).first();
  return product ? productId : '';
}

async function sendMessage(env, user, body) {
  const text = str(body.body, 1000, 1);
  const chat = await findChat(env, user, body.shopId, body.buyerId);
  const productId = await chatProductId(env, chat.shopId, body.pid);
  await env.DB.prepare('INSERT INTO messages (id,shop_id,buyer_id,sender,body,product_id,created) VALUES (?,?,?,?,?,?,?)')
    .bind(uid('m'), chat.shopId, chat.buyerId, chat.sender, text, productId, Date.now()).run();
}

async function markMessagesRead(env, user, body) {
  const shopId = String(body.shopId || '');
  const isSeller = !!user.shop_id && user.shop_id === shopId;
  const buyerId = isSeller ? String(body.buyerId || '') : user.id;
  const otherSide = isSeller ? 'buyer' : 'seller';
  await env.DB.prepare('UPDATE messages SET read = 1 WHERE shop_id = ? AND buyer_id = ? AND sender = ?').bind(shopId, buyerId, otherSide).run();
}

// String.fromCharCode cannot take a very large array in one call
function toBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function fromBase64(text) {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function uploadMedia(req, env, user) {
  if (!user) throw new HttpError(401, 'Please log in');
  // a plain cross-site form cannot send a custom header
  if (req.headers.get('X-Media-Upload') !== '1') throw new HttpError(400, 'Bad upload');

  const mime = (req.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
  const kind = Object.keys(MEDIA_RULES).find(k => MEDIA_RULES[k].mimes.includes(mime));
  if (!kind) throw new HttpError(415, 'That file type is not supported (use a photo, video or voice note)');

  const maxSize = MEDIA_RULES[kind].max;
  const tooLarge = `That ${kind} is too large (max ${maxSize / 1e6} MB)`;
  if (Number(req.headers.get('Content-Length') || 0) > maxSize) throw new HttpError(413, tooLarge);

  const query = new URL(req.url).searchParams;
  const chat = await findChat(env, user, query.get('shopId'), query.get('buyerId'));
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (!bytes.length) throw new HttpError(400, 'Empty file');
  if (bytes.length > maxSize) throw new HttpError(413, tooLarge);

  const mediaId = uid('f');
  const productId = await chatProductId(env, chat.shopId, query.get('pid'));
  const text = (query.get('text') || '').slice(0, 1000);

  // D1 limits the size of a row, so the file is stored in pieces
  const statements = [];
  for (let start = 0; start < bytes.length; start += MEDIA_CHUNK_SIZE) {
    const chunk = toBase64(bytes.subarray(start, start + MEDIA_CHUNK_SIZE));
    statements.push(env.DB.prepare('INSERT INTO media (id,chunk,data) VALUES (?,?,?)').bind(mediaId, start / MEDIA_CHUNK_SIZE, chunk));
  }
  statements.push(env.DB.prepare('INSERT INTO messages (id,shop_id,buyer_id,sender,body,product_id,created,media_id,media_type,media_mime,media_size) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .bind(uid('m'), chat.shopId, chat.buyerId, chat.sender, text, productId, Date.now(), mediaId, kind, mime, bytes.length));
  await env.DB.batch(statements);
  return ok();
}

async function serveMedia(req, env, user, mediaId) {
  if (!user) throw new HttpError(401, 'Please log in');
  const message = await env.DB.prepare('SELECT media_mime, media_size FROM messages WHERE media_id = ? AND (buyer_id = ? OR shop_id = ?)')
    .bind(mediaId, user.id, user.shop_id || '-').first();
  if (!message) return new Response('Not found', { status: 404 });

  const { results } = await env.DB.prepare('SELECT data FROM media WHERE id = ? ORDER BY chunk').bind(mediaId).all();
  const bytes = new Uint8Array(message.media_size);
  let offset = 0;
  for (const row of results) {
    const chunk = fromBase64(row.data);
    bytes.set(chunk, offset);
    offset += chunk.length;
  }

  const headers = {
    'Content-Type': message.media_mime, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=86400',
    'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'inline'
  };
  // video players need byte ranges to seek
  const [, from, to] = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('Range') || '') || [];
  if (!from && !to) return new Response(bytes, { headers: { ...headers, 'Content-Length': String(bytes.length) } });

  // "bytes=-500" means the last 500 bytes
  const start = from ? Number(from) : Math.max(0, bytes.length - Number(to));
  const end = from && to ? Math.min(Number(to), bytes.length - 1) : bytes.length - 1;
  if (start > end || start >= bytes.length) {
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${bytes.length}` } });
  }
  return new Response(bytes.slice(start, end + 1), {
    status: 206,
    headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${bytes.length}`, 'Content-Length': String(end - start + 1) }
  });
}

async function serveImage(env, table, id) {
  const row = await env.DB.prepare(IMAGE_QUERIES[table]).bind(id).first();
  const dataUrl = /^data:(image\/[a-z+.-]+);base64,(.+)$/.exec(row?.img || '');
  if (!dataUrl) return new Response('Not found', { status: 404 });
  const [, mime, base64] = dataUrl;
  return new Response(fromBase64(base64), {
    headers: { 'Content-Type': mime, 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' }
  });
}

/* ---------- router ---------- */

async function handleOrderAction(env, user, origin, method, orderId, action, body) {
  if (method === 'GET' && action === 'qr') return json(await orderQr(env, user(), orderId));
  if (method !== 'POST') throw new HttpError(404, 'Not found');

  if (action === 'pay') return json(await payNow(env, origin, user(), orderId));
  if (action === 'demo-pay') return json(await demoPay(env, user(), orderId, body));
  if (action === 'claim-paid') {
    await claimPaid(env, user(), orderId);
    return ok();
  }
  if (action === 'payment') {
    await sellerPayment(env, user(), orderId, String(body.action));
    return ok();
  }
  if (action === 'status') {
    await changeStatus(env, user(), orderId, String(body.status));
    return ok();
  }
  throw new HttpError(404, 'Not found');
}

async function handle(req, env) {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api\//, '');
  const method = req.method;

  // these routes do not take a JSON body
  if (method === 'GET') {
    const image = /^(img|shopimg|bannerimg)\/([\w-]+)$/.exec(path);
    const tables = { img: 'products', shopimg: 'shops', bannerimg: 'banners' };
    if (image) return serveImage(env, tables[image[1]], image[2]);
    const media = /^media\/([\w-]+)$/.exec(path);
    if (media) return serveMedia(req, env, await currentUser(env, req), media[1]);
  }
  // signed by Stripe, so it needs no cookie
  if (method === 'POST' && path === 'stripe-webhook') return stripeWebhook(req, env);
  if (method === 'POST' && path === 'messages/media') return uploadMedia(req, env, await currentUser(env, req));

  if (method !== 'GET' && !(req.headers.get('Content-Type') || '').includes('application/json')) {
    throw new HttpError(415, 'JSON required');
  }
  const body = method === 'GET' ? {} : await req.json().catch(() => ({}));
  const user = await currentUser(env, req);
  const requireUser = () => {
    if (!user) throw new HttpError(401, 'Please log in');
    return user;
  };

  if (path.startsWith('admin/')) return handleAdmin(env, user, method, path, body);
  if (method === 'GET' && path === 'bootstrap') return json(await bootstrap(env, user));

  if (method === 'POST') {
    switch (path) {
      case 'register':
        await ensureSeed(env);
        return json({ ok: true }, 200, { 'Set-Cookie': await register(env, body) });
      case 'login':
        await ensureSeed(env);
        return json({ ok: true }, 200, { 'Set-Cookie': await login(env, body) });
      case 'logout':
        return logout(env, req);
      case 'profile':
        await updateProfile(env, requireUser(), body);
        return ok();
      case 'seller/open':
        if (requireUser().shop_id) throw new HttpError(400, 'You already have a shop');
        await createShop(env, user.id, body.name, body.city);
        return ok();
      case 'shop':
        await updateShop(env, requireUser(), body);
        return ok();
      case 'shop/qr':
        await saveShopQr(env, requireUser(), body);
        return ok();
      case 'messages':
        await sendMessage(env, requireUser(), body);
        return ok();
      case 'messages/read':
        await markMessagesRead(env, requireUser(), body);
        return ok();
      case 'products':
        await saveProduct(env, requireUser(), body);
        return ok();
      case 'orders':
        return json(await placeOrder(env, requireUser(), body, url.origin));
      case 'orders/confirm-payment':
        return json(await confirmPayment(env, requireUser(), body));
      case 'reviews':
        await addReviews(env, requireUser(), body);
        return ok();
    }
  }

  const product = /^products\/([\w-]+)$/.exec(path);
  if (method === 'DELETE' && product) {
    await deleteProduct(env, requireUser(), product[1]);
    return ok();
  }
  const order = /^orders\/([\w-]+)\/([\w-]+)$/.exec(path);
  if (order) return handleOrderAction(env, requireUser, url.origin, method, order[1], order[2], body);
  throw new HttpError(404, 'Not found');
}

export default {
  async fetch(req, env) {
    try {
      return await handle(req, env);
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.message }, error.status);
      console.error(error);
      return json({ error: 'Server error' }, 500);
    }
  }
};
