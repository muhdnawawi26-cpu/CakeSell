/* CakeSell – multi-shop cake marketplace (storefront + Seller Centre), talks to the Worker API */
(() => {
'use strict';

/* ---------- constants ---------- */
const LOCAL_KEY = 'cakesell_local_v2';   // only per-device things (cart, wishlist) live in the browser
const LEAD_DAYS = {};                    // minimum days of notice per category (default 1)
const SHIPPING = {
  standard: { name: 'Standard Delivery (2-3 hrs)', fee: 8 },
  express: { name: 'Express Delivery (within 1 hr)', fee: 15 },
  pickup: { name: 'Self Pickup', fee: 0 }
};
const PAY_NAMES = { cod: 'Cash on Delivery', fpx: 'Online Banking (FPX)', card: 'Credit / Debit Card', qr: 'DuitNow QR', online: 'Online payment (Stripe)', ewallet: 'E-Wallet' };
const STATUS = { pending: 'Awaiting Payment', verifying: 'Verifying Payment', toship: 'To Ship', shipping: 'To Receive', completed: 'Completed', cancelled: 'Cancelled' };
const TIMELINE_STEPS = ['Placed', 'Baking', 'Out for delivery', 'Completed'];
const TIMELINE_POSITION = { pending: 0, verifying: 0, toship: 1, shipping: 2, completed: 3, cancelled: -1 };
const TIME_SLOTS = ['10:00 – 12:00', '12:00 – 14:00', '14:00 – 16:00', '16:00 – 18:00'];
const SIZES = ['6 inch', '8 inch'];
// the demo checkout accepts these published test cards and nothing else
const DEMO_CARDS = ['4242424242424242', '5555555555554444'];
const HERO_MS = 3000;
const SORTERS = {
  sales: (a, b) => b.sold - a.sold,
  latest: (a, b) => b.id.localeCompare(a.id, undefined, { numeric: true }),
  'price-asc': (a, b) => minPrice(a) - minPrice(b),
  'price-desc': (a, b) => minPrice(b) - minPrice(a),
  discount: (a, b) => discountPercent(b) - discountPercent(a)
};
const STAT_ICONS = {
  money: '<path d="M12 3v18M16.5 7c-.8-1.300-2.4-2-4.500-2-2.500 0-4.200 1.200-4.200 3.200 0 4.600 9 2.400 9 7.200 0 2.100-1.900 3.600-4.800 3.600-2.300 0-4.100-.9-4.900-2.4"/>',
  bag: '<path d="M5 8h14l-1.2 12H6.2L5 8Z"/><path d="M9 8V6.5a3 3 0 0 1 6 0V8"/>',
  truck: '<path d="M3 6h11v10H3zM14 10h4l3 3v3h-7"/><circle cx="7" cy="17.500" r="1.8"/><circle cx="17" cy="17.500" r="1.8"/>',
  box: '<path d="M12 3 4 7v10l8 4 8-4V7l-8-4ZM4 7l8 4 8-4M12 11v10"/>'
};

/* ---------- state ---------- */
const DB = {
  messages: [], onlinePayments: false, demoPayments: false, banks: [], shopQr: '', categories: [], shops: [], products: [],
  vouchers: [], banners: [], isAdmin: false, reviews: [], orders: [], me: null, cart: [], wishlist: [], voucher: '', next: ''
};
const checkout = { ship: 'standard', pay: 'cod', voucher: '', fields: {}, card: {} };
const recorder = { media: null, chunks: [], startedAt: 0, timer: 0, cancelled: false };
let productPage = { id: null, opt: null, qty: 1 };
let openChat = null;        // { shopId, buyerId, side } of the conversation on screen
let newShopPhoto;           // undefined = the shop photo has not been changed
let productImage = '';
let heroIndex = 0, heroTimer;
let shownHash;              // fade a page in only when it changes, not when the same one is redrawn
const loadedScripts = {};

/* ---------- small helpers ---------- */
const $ = (selector, root = document) => root.querySelector(selector);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => 'RM' + (Math.round(n * 100) / 100).toFixed(2).replace(/\.00$/, '');
const shortCount = n => n >= 1000 ? (n / 1000).toFixed(1).replace('.0', '') + 'k' : n;
const toDateInput = date => date.toISOString().slice(0, 10);
const formatTime = time => new Date(time).toLocaleString('en-MY', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const hashQuery = () => Object.fromEntries(new URLSearchParams(location.hash.split('?')[1] || ''));
const nav = hash => { location.hash = hash; };

const me = () => DB.me;
const prod = id => DB.products.find(p => p.id === id);
const shop = id => DB.shops.find(s => s.id === id);
const findOrder = id => DB.orders.find(o => o.id === id);
const isMine = p => !!(me()?.shopId && me().shopId === p.shopId);

const minPrice = p => Math.min(...p.options.map(o => o.price));
const optPrice = (p, label) => (p.options.find(o => o.label === label) || p.options[0]).price;
const discountFrom = (oldPrice, price) => oldPrice > price ? Math.round((1 - price / oldPrice) * 100) : 0;
const discountPercent = p => discountFrom(p.oldPrice, minPrice(p));

const payLabel = o => {
  if (o.pay === 'cod') return 'Cash on Delivery';
  const bank = o.pay === 'fpx' && o.bank ? ' – ' + o.bank : '';
  return (PAY_NAMES[o.pay] || o.pay) + bank + (o.paid ? ' · Paid ✓' : '');
};

function toast(message) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), 2400);
}

function modal(html) {
  $('#modalRoot').innerHTML = `<div class="modal-bg" data-act="closeModalBg"><div class="modal">${html}</div></div>`;
}
const closeModal = () => { $('#modalRoot').innerHTML = ''; };

function loadScript(src) {
  loadedScripts[src] ||= new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = src;
    el.onload = resolve;
    el.onerror = () => reject(new Error('Could not load ' + src));
    document.head.appendChild(el);
  });
  return loadedScripts[src];
}

/* ---------- storage and API ---------- */
function loadLocal() {
  try {
    const saved = JSON.parse(localStorage.getItem(LOCAL_KEY) || '{}');
    DB.cart = saved.cart || [];
    DB.wishlist = saved.wishlist || [];
    DB.voucher = saved.voucher || '';
    DB.next = saved.next || '';
  } catch (error) {
    // storage can be blocked or corrupted; the shop still works with an empty cart
    console.warn('Could not read saved cart', error);
  }
}

function save() {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify({ cart: DB.cart, wishlist: DB.wishlist, voucher: DB.voucher, next: DB.next }));
  } catch (error) {
    console.warn('Could not save cart', error);
  }
}

async function api(path, method = 'GET', body) {
  const isGet = method === 'GET';
  const response = await fetch('/api/' + path, {
    method,
    credentials: 'same-origin',
    headers: isGet ? {} : { 'Content-Type': 'application/json' },
    body: isGet ? undefined : JSON.stringify(body || {})
  });
  // an error page may not be JSON, and the status below still reports the failure
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Request failed (' + response.status + ')');
  return data;
}

async function refresh() {
  Object.assign(DB, await api('bootstrap'));
  DB.cart = DB.cart.filter(c => prod(c.pid));
  DB.wishlist = DB.wishlist.filter(id => prod(id));
  // the voucher may have been switched off, expired or deleted
  if (!DB.vouchers.some(v => v.code === DB.voucher)) DB.voucher = '';
  save();
  footerOffers();
}

const offerList = separator => DB.vouchers.map(v => `<b>${esc(v.code)}</b> – ${esc(v.desc)}`).join(separator);

function footerOffers() {
  const box = $('#footOffers');
  if (!box) return;
  box.hidden = !DB.vouchers.length;
  box.querySelector('p').innerHTML = offerList('<br>');
}

/* ---------- shared HTML pieces ---------- */
const background = hue => `background:linear-gradient(135deg,hsl(${hue},90%,93%),hsl(${(hue + 30) % 360},85%,82%))`;
const productImg = p => `<div class="pimg" style="${background(p.hue || 0)}">${p.img ? `<img src="${esc(p.img)}" alt="${esc(p.name)}">` : p.emoji}</div>`;
const thumb = p => `<div class="thumb" style="${background(p.hue || 0)}">${p.img ? `<img src="${esc(p.img)}" alt="">` : p.emoji}</div>`;
const avatar = (sh, cls = '') => `<div class="avatar ${cls}">${sh.img ? `<img src="${esc(sh.img)}" alt="">` : esc(sh.emoji)}</div>`;

function stars(rating) {
  const full = Math.round(rating);
  return `<span class="stars" title="${rating}">${'★'.repeat(full)}${'☆'.repeat(5 - full)}</span>`;
}

const emptyBox = (icon, text, button, href) => `<div class="card empty"><div class="big">${icon}</div><p>${text}</p>${button ? `<a class="btn primary" href="${href}">${button}</a>` : ''}</div>`;

function needLogin(next) {
  DB.next = next;
  save();
  return `<div class="card empty"><div class="big">🔒</div><p>Please log in to continue.</p><a class="btn primary" href="#/login">Log In</a></div>`;
}

function shopTile(sh, productCount) {
  const rating = sh.ratings ? `<span class="stars">★</span> ${sh.rating} (${sh.ratings})` : '<span class="muted">New shop</span>';
  return `<a class="card shoptile" href="#/shop/${sh.id}">${avatar(sh)}<div><b>${esc(sh.name)}</b><div class="small muted">📍 ${esc(sh.city)} · ${productCount} product${productCount === 1 ? '' : 's'}</div><div class="small">${rating}</div></div></a>`;
}

// shops that have at least one product, best sellers first
function activeShops() {
  const list = DB.shops.map(sh => {
    let count = 0, sold = 0;
    for (const p of DB.products) {
      if (p.shopId !== sh.id) continue;
      count++;
      sold += p.sold;
    }
    return { sh, count, sold };
  });
  return list.filter(x => x.count).sort((a, b) => b.sold - a.sold || b.count - a.count);
}

function productCard(p) {
  const discount = discountPercent(p);
  const wished = DB.wishlist.includes(p.id);
  const reviewCount = DB.reviews.filter(r => r.productId === p.id).length;
  const isBestSeller = p.sold > 0 && [...DB.products].sort(SORTERS.sales).slice(0, 3).some(x => x.id === p.id);
  const badge = isBestSeller ? 'Best Seller' : discount ? `-${discount}%` : '';
  const sh = shop(p.shopId);
  const soldOut = p.stock < 1;

  let buttonText = 'Add to Cart';
  if (isMine(p)) buttonText = 'Your product';
  else if (soldOut) buttonText = 'Sold out';
  else if (p.options.length > 1) buttonText = 'Choose size';

  return `<div class="pcard"><a class="pimglink" href="#/product/${p.id}">${productImg(p)}</a>
    ${badge ? `<span class="ptag ${isBestSeller ? '' : 'sale'}">${badge}</span>` : ''}
    <button class="heart ${wished ? 'on' : ''}" data-act="wish" data-id="${p.id}" aria-label="Wishlist">${wished ? '♥' : '♡'}</button>
    <div class="pbody"><a class="pname" href="#/product/${p.id}">${esc(p.name)}</a>
      <a class="shopline" href="#/shop/${p.shopId}">🏪 ${esc(sh?.name || '')}${sh?.city ? ' · ' + esc(sh.city) : ''}</a>
      <p class="pdesc">${esc(p.desc)}</p>
      <div class="meta"><span>${reviewCount ? `${stars(p.rating)} <span class="muted">(${reviewCount})</span>` : '<span class="muted">No reviews yet</span>'}</span><span>${shortCount(p.sold)} sold</span></div>
      <div class="pfoot"><div><span class="price">${p.options.length > 1 ? '<small>from </small>' : ''}${money(minPrice(p))}</span>${p.oldPrice ? `<span class="old">${money(p.oldPrice)}</span>` : ''}</div>
        <button class="btn primary sm" data-act="quickadd" data-id="${p.id}" ${soldOut || isMine(p) ? 'disabled' : ''}>${buttonText}</button></div></div></div>`;
}

const productGrid = list => `<div class="grid">${list.map(productCard).join('')}</div>`;

/* ---------- cart ---------- */
const cartKey = item => item.pid + '|' + item.opt;
const findCartItem = key => DB.cart.find(c => cartKey(c) === key);
const cartItems = () => DB.cart.map(c => ({ ...c, p: prod(c.pid) })).filter(c => c.p);
const selectedItems = () => cartItems().filter(c => c.sel);
const lineTotal = item => optPrice(item.p, item.opt) * item.qty;
const sumLines = items => items.reduce((sum, item) => sum + lineTotal(item), 0);

function groupByShop(items) {
  const groups = {};
  for (const item of items) (groups[item.p.shopId] ||= []).push(item);
  return groups;
}

function addToCart(id, qty, opt) {
  const p = prod(id);
  const existing = DB.cart.find(c => c.pid === id && c.opt === opt);
  const alreadyInCart = existing ? existing.qty : 0;
  if (alreadyInCart + qty > p.stock) {
    toast(`Only ${p.stock} in stock`);
    return false;
  }
  if (existing) {
    existing.qty += qty;
    existing.sel = true;
  } else {
    DB.cart.push({ pid: id, opt, qty, sel: true });
  }
  save();
  updateBadges();
  return true;
}

// the server recalculates this when the order is placed
function voucherCalc(code, subtotal, shippingFee) {
  const voucher = DB.vouchers.find(v => v.code === code);
  const none = { ok: false, discount: 0, shipDisc: 0 };
  if (!voucher) return none;
  if (subtotal < voucher.min) return { ...none, msg: `Min. spend ${money(voucher.min)}` };

  const result = { ok: true, v: voucher, discount: 0, shipDisc: 0 };
  if (voucher.type === 'percent') result.discount = Math.min(subtotal * voucher.value / 100, voucher.max || Infinity);
  else if (voucher.type === 'fixed') result.discount = Math.min(voucher.value, subtotal);
  else result.shipDisc = shippingFee;
  return result;
}

/* ---------- header ---------- */
const unreadFor = side => DB.messages.filter(m => {
  if (m.from === side || m.read) return false;
  return side === 'buyer' ? m.buyerId === me()?.id : m.shopId === me()?.shopId;
}).length;

function userMenu(user, asBuyer, asShop) {
  if (!user) return `<a href="#/login">Log In</a><a href="#/register">Sign Up</a>`;
  const sellerLinks = user.role === 'seller'
    ? `<a href="#/seller">Seller Centre${asShop ? ` (${asShop} new)` : ''}</a>`
    : '<a href="#/orders">My Orders</a><a href="#/seller">Sell on CakeSell</a>';
  return `<div class="dd-name">👋 ${esc(user.name)}</div><a href="#/account">My Profile</a><a href="#/messages">Messages${asBuyer ? ` (${asBuyer})` : ''}</a>${sellerLinks}${DB.isAdmin ? '<a href="#/admin">Admin</a>' : ''}<button data-act="logout">Logout</button>`;
}

function showBadge(selector, count) {
  const badge = $(selector);
  badge.hidden = !count;
  badge.textContent = count;
}

function updateBadges() {
  const user = me();
  const asBuyer = user ? unreadFor('buyer') : 0;
  const asShop = user?.shopId ? unreadFor('seller') : 0;
  const unread = asBuyer + asShop;

  showBadge('#cartCount', DB.cart.reduce((sum, item) => sum + item.qty, 0));
  showBadge('#wishCount', DB.wishlist.length);
  showBadge('#msgCount', unread);

  // the chat icon opens the shop inbox when that is where a seller's new messages are
  const messageLink = $('#msgLink');
  messageLink.href = user?.role === 'seller' && (asShop || !asBuyer) ? '#/seller?tab=messages' : '#/messages';
  messageLink.setAttribute('aria-label', unread ? `Messages, ${unread} unread` : 'Messages');
  $('#userDrop').innerHTML = userMenu(user, asBuyer, asShop);
}

/* ---------- cart drawer ---------- */
function drawerItem(item) {
  const key = esc(cartKey(item));
  return `<div class="ditem">${thumb(item.p)}<div class="info"><b>${esc(item.p.name)}</b><span>🏪 ${esc(shop(item.p.shopId)?.name || '')}<br>${item.opt === 'Standard' ? '' : esc(item.opt) + ' · '}${money(optPrice(item.p, item.opt))} × ${item.qty}</span></div>
      <div class="dq"><button data-act="dqty" data-k="${key}" data-d="-1" aria-label="Less">−</button><b>${item.qty}</b><button data-act="dqty" data-k="${key}" data-d="1" aria-label="More">+</button></div></div>`;
}

function renderDrawer() {
  const items = cartItems();
  const wasOpen = !!$('.drawer');   // changing a quantity must not replay the slide-in
  $('#drawerRoot').innerHTML = `<div class="drawer-bg${wasOpen ? ' still' : ''}" data-act="closedrawerbg"><aside class="drawer" role="dialog" aria-label="Shopping cart">
    <div class="drawer-hd"><h3>Your Shopping Cart</h3><button class="xbtn" data-act="closedrawer" aria-label="Close">✕</button></div>
    <div class="drawer-items">${items.length ? items.map(drawerItem).join('') : '<p class="muted center" style="padding:50px 0">Your cart is currently empty.</p>'}</div>
    <div class="drawer-ft"><div class="tot"><span>Subtotal</span><span>${money(sumLines(items))}</span></div>
      <a class="btn block center" href="#/cart" data-act="closedrawer">View full cart &amp; vouchers</a>
      <button class="btn primary block" style="padding:13px" data-act="dcheckout" ${items.length ? '' : 'disabled'}>Proceed to Checkout</button></div></aside></div>`;
}
const closeDrawer = () => { $('#drawerRoot').innerHTML = ''; };

/* ---------- home banner slideshow ---------- */
function showSlide(index) {
  const slides = document.querySelectorAll('.hero2-slide');
  if (!slides.length) return;
  heroIndex = (index + slides.length) % slides.length;
  slides.forEach((slide, i) => slide.classList.toggle('on', i === heroIndex));
}

// stays still while the mouse or keyboard focus is on it, and for visitors who ask for reduced motion
function heroHeld() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return true;
  const slider = $('.hero2-slider');
  if (!slider) return false;
  const hovered = matchMedia('(hover: hover)').matches && slider.matches(':hover');
  return hovered || !!slider.querySelector(':focus-visible');
}

function startHero() {
  clearInterval(heroTimer);
  heroTimer = setInterval(() => {
    if (!document.hidden && !heroHeld()) showSlide(heroIndex + 1);
  }, HERO_MS);
}

function heroSlide(slide, index) {
  const tag = slide.href ? 'a' : 'div';   // a banner may have no link
  const newTab = slide.href?.startsWith('https://') ? ' target="_blank" rel="noopener"' : '';
  const link = slide.href ? ` href="${esc(slide.href)}"${newTab}` : '';
  return `<${tag} class="hero2-slide ${index === heroIndex ? 'on' : ''}"${link}><img src="${esc(slide.img)}" alt="${esc(slide.alt)}"></${tag}>`;
}

function heroSlider(slides) {
  if (heroIndex >= slides.length) heroIndex = 0;
  startHero();
  return `<div class="hero2-slider"><div class="hero2-slides">${slides.map(heroSlide).join('')}</div></div>`;
}

/* ---------- pages ---------- */
const views = {};

views.home = () => {
  const topSellers = [...DB.products].sort((a, b) => b.sold - a.sold || (b.updated || 0) - (a.updated || 0)).slice(0, 8);
  // the owner's banners, otherwise best-selling product photos
  const slides = DB.banners.length
    ? DB.banners.map(b => ({ href: b.link, img: b.img, alt: b.title }))
    : DB.products.filter(p => p.img).sort(SORTERS.sales).map(p => ({ href: '#/product/' + p.id, img: p.img, alt: p.name }));
  const shops = activeShops();
  return `
  <section class="hero2">
    <div><span class="eyebrow">Cake Marketplace</span>
      <h1>CakeSell: Cakes from Local Bakers, All in One Place.</h1>
      <p class="lead">Shop cakes, cupcakes and treats from many independent bakers &ndash; baked to order and delivered fresh.</p>
      <div class="hero2-btns"><a class="btn primary lg" href="#/search">Browse Cakes</a><a class="btn lg" href="#/shops">Explore Shops</a></div>
      ${DB.vouchers.length ? `<div class="hero2-codes">Vouchers: ${offerList(' · ')}</div>` : ''}</div>
    <div class="hero2-img">${slides.length ? heroSlider(slides) :`<div class="hero2-ph"><img src="assets/logo.png" alt="CakeSell"></div>`}</div>
  </section>
  ${shops.length ? `<section class="home-sec"><div class="sec-row"><div><h2>Popular Shops</h2><p>Independent bakers you can order from</p></div><a class="more" href="#/shops">View All Shops →</a></div>
    <div class="shopgrid">${shops.slice(0, 8).map(x => shopTile(x.sh, x.count)).join('')}</div></section>` : ''}
  <section class="home-sec"><div class="sec-row"><div><h2>Our Best Sellers</h2><p>Our most loved creations, favoured by customers</p></div><a class="more" href="#/search?sort=sales">View All Products →</a></div>
    ${topSellers.length ? productGrid(topSellers) : `<div class="card empty"><div class="big">🎂</div><p><b>No cakes yet</b></p><p>Our bakers are getting ready. Please check back soon!</p></div>`}</section>`;
};

function matchesSearch(p, query, keyword) {
  if (keyword && !(p.name + ' ' + p.desc + ' ' + (shop(p.shopId)?.name || '')).toLowerCase().includes(keyword)) return false;
  if (query.cat && p.cat !== query.cat) return false;
  if (query.shop && p.shopId !== query.shop) return false;
  if (query.min && minPrice(p) < Number(query.min)) return false;
  if (query.max && minPrice(p) > Number(query.max)) return false;
  if (query.rating && p.rating < Number(query.rating)) return false;
  return true;
}

function searchSidebar(query, link) {
  const shops = activeShops();
  const isOn = on => on ? 'on' : '';
  return `<aside class="side card">
    <h4>Categories</h4><a href="${link({ cat: '' })}" class="${isOn(!query.cat)}">All</a>
    ${DB.categories.map(c => `<a href="${link({ cat: c.id })}" class="${isOn(query.cat === c.id)}">${c.icon} ${c.name}</a>`).join('')}
    <h4 style="margin-top:16px">Shops</h4><a href="${link({ shop: '' })}" class="${isOn(!query.shop)}">All shops</a>
    ${shops.slice(0, 8).map(x => `<a href="${link({ shop: x.sh.id })}" class="${isOn(query.shop === x.sh.id)}">${x.sh.img ? '' : esc(x.sh.emoji) + ' '}${esc(x.sh.name)}</a>`).join('')}${shops.length > 8 ? '<a href="#/shops">See all shops →</a>' : ''}
    <h4 style="margin-top:16px">Price (RM)</h4>
    <form data-form="pricefilter" class="row"><input name="min" placeholder="Min" value="${esc(query.min || '')}" type="number" min="0"><input name="max" placeholder="Max" value="${esc(query.max || '')}" type="number" min="0"></form>
    <button class="btn primary block" style="margin-top:8px" data-act="applyPrice">Apply</button>
    <h4 style="margin-top:16px">Rating</h4>
    ${[4.5, 4, 3].map(r => {
      const chosen = Number(query.rating) === r;
      return `<a href="${link({ rating: chosen ? '' : r })}" class="${isOn(chosen)}">${stars(Math.floor(r))} ${r}+</a>`;
    }).join('')}
  </aside>`;
}

views.search = query => {
  const keyword = (query.q || '').toLowerCase().trim();
  const list = DB.products.filter(p => matchesSearch(p, query, keyword));
  const sort = query.sort || 'relevance';
  if (SORTERS[sort]) list.sort(SORTERS[sort]);

  // the replace() drops filters that have been cleared
  const link = changes => '#/search?' + new URLSearchParams({ ...query, ...changes }).toString().replace(/[^&=]+=(&|$)/g, '');
  const category = DB.categories.find(c => c.id === query.cat);
  const chosenShop = query.shop && shop(query.shop);

  let heading = '';
  if (keyword) heading = `<p>Search results for “<b style="color:var(--brand)">${esc(query.q)}</b>”</p>`;
  else if (category) heading = `<p><b>${category.icon} ${category.name}</b></p>`;

  const sortChips = [['relevance', 'Relevance'], ['sales', 'Top Sales'], ['latest', 'Latest'], ['discount', 'Biggest Discount']]
    .map(([key, label]) => `<a class="chip ${sort === key ? 'on' : ''}" href="${link({ sort: key })}">${label}</a>`).join('');

  return `<div class="split">${searchSidebar(query, link)}<section>
    ${heading}
    ${chosenShop ? `<p><b>🏪 ${esc(chosenShop.name)}</b> <a href="#/shop/${query.shop}" style="color:var(--brand)">(visit shop)</a></p>` : ''}
    <div class="sortbar"><span class="muted">Sort by</span>
      ${sortChips}
      <select style="width:auto" data-sel="sortprice"><option value="">Price</option><option value="price-asc" ${sort === 'price-asc' ? 'selected' : ''}>Price: Low to High</option><option value="price-desc" ${sort === 'price-desc' ? 'selected' : ''}>Price: High to Low</option></select></div>
    ${list.length ? productGrid(list) : `<div class="card empty"><div class="big">🔍</div>No cakes found. Try another keyword or category.</div>`}
  </section></div>`;
};

function productShopCard(p) {
  const sh = shop(p.shopId);
  if (!sh) return '';
  const chat = me()?.shopId === sh.id ? '' : `<a class="btn sm primary" href="#/messages?shop=${sh.id}&pid=${p.id}">💬 Chat with seller</a>`;
  return `<div class="card shopcard">${avatar(sh)}<div style="flex:1"><b style="font-family:var(--serif);font-size:19px;color:var(--brand)">${esc(sh.name)}</b><div class="small muted">📍 ${esc(sh.city)} · Joined ${esc(sh.joined)}</div><div class="row" style="margin-top:8px"><a class="btn sm outline" href="#/shop/${sh.id}">Visit shop</a> ${chat}</div></div>
    <div class="small"><span class="muted">Rating</span> <b style="color:var(--brand)">${sh.ratings ? sh.rating : 'New'}</b><br><span class="muted">Products</span> <b style="color:var(--brand)">${DB.products.filter(x => x.shopId === sh.id).length}</b></div></div>`;
}

function buyButtons(p) {
  if (isMine(p)) return '<div class="warnbox" style="margin-top:20px">This is your own product &ndash; you can&rsquo;t buy from your own shop.</div>';
  const disabled = p.stock < 1 ? 'disabled' : '';
  return `<div class="row wrap" style="margin-top:20px">
      <button class="btn outline" data-act="addcart" data-id="${p.id}" ${disabled}>🛒 Add To Cart</button>
      <button class="btn primary" data-act="buynow" data-id="${p.id}" ${disabled}>Buy Now</button>
      <button class="btn" data-act="wish" data-id="${p.id}">${DB.wishlist.includes(p.id) ? '♥ Wishlisted' : '♡ Add to Wishlist'}</button></div>`;
}

views.product = id => {
  const p = prod(id);
  if (!p) return views.notfound();
  if (productPage.id !== id) productPage = { id, opt: p.options[0].label, qty: 1 };

  const price = optPrice(p, productPage.opt);
  const discount = discountFrom(p.oldPrice, price);
  const reviews = DB.reviews.filter(r => r.productId === id);
  const related = DB.products.filter(x => x.cat === p.cat && x.id !== id).slice(0, 6);
  const leadDays = LEAD_DAYS[p.cat] || 1;

  const ratingSummary = reviews.length
    ? `<span><b style="color:var(--brand);text-decoration:underline">${p.rating}</b> ${stars(p.rating)}</span><span class="muted">|</span><span><b>${reviews.length}</b> <span class="muted">Ratings</span></span>`
    : '<span class="muted">No reviews yet</span>';
  const sizeButtons = p.options.map(o => `<button class="opt ${o.label === productPage.opt ? 'on' : ''}" data-act="opt" data-v="${esc(o.label)}">${esc(o.label)}</button>`).join('');
  const reviewList = reviews.map(r => `<div class="review"><b>${esc(r.user)}</b> ${stars(r.rating)}<div class="small muted">${r.date}</div><div>${esc(r.text)}</div></div>`).join('');

  return `<div class="card pd"><div>${productImg(p)}</div><div>
    <h1>${esc(p.name)}</h1>
    <div class="row wrap">${ratingSummary}<span class="muted">|</span><span><b>${shortCount(p.sold)}</b> <span class="muted">Sold</span></span></div>
    <div class="pricebox"><span class="price">${money(price)}</span>${discount ? `<span class="old">${money(p.oldPrice)}</span><span class="tag" style="position:static;border-radius:2px">${discount}% OFF</span>` : ''}</div>
    ${DB.vouchers.length ? `<div class="optrow"><label>Vouchers</label><div>${DB.vouchers.map(v => `<span class="pill" title="${esc(v.desc)}">${esc(v.code)}</span> `).join('')}</div></div>` : ''}
    <div class="optrow"><label>Delivery</label><div>${SHIPPING.standard.name} from ${money(SHIPPING.standard.fee)}<br><span class="small muted">Order at least ${leadDays} day${leadDays > 1 ? 's' : ''} ahead</span></div></div>
    ${p.cat === 'cake' ? `<div class="optrow"><label>Size</label><div class="opts">${sizeButtons}</div></div>` : ''}
    <div class="optrow"><label>Quantity</label><div class="row"><div class="qty"><button data-act="pdqty" data-d="-1">−</button><input type="number" id="pdQty" value="${productPage.qty}" min="1" max="${p.stock}"><button data-act="pdqty" data-d="1">+</button></div><span class="muted">${p.stock} pieces available</span></div></div>
    ${buyButtons(p)}
  </div></div>
  ${productShopCard(p)}
  <div class="card"><div class="section-title">Product Description</div><p style="white-space:pre-line">${esc(p.desc)}</p></div>
  <div class="card"><div class="section-title">Product Ratings</div>
    ${reviews.length ? reviewList : '<p class="muted">No ratings yet.</p>'}</div>
  ${related.length ? `<div class="section-title">You may also like</div>${productGrid(related)}` : ''}`;
};

views.shop = (id, query = {}) => {
  const sh = shop(id);
  if (!sh) return views.notfound();
  const all = DB.products.filter(p => p.shopId === id);
  const categories = DB.categories.filter(c => all.some(p => p.cat === c.id));
  const list = query.cat ? all.filter(p => p.cat === query.cat) : all;
  const sold = all.reduce((sum, p) => sum + p.sold, 0);

  const chat = me()?.shopId === sh.id ? '' : `<p style="margin:10px 0 0"><a class="btn sm primary" href="#/messages?shop=${sh.id}">💬 Chat with shop</a></p>`;
  const ratingLabel = sh.ratings ? sh.ratings + ' rating' + (sh.ratings > 1 ? 's' : '') : 'no ratings yet';
  const categoryTabs = categories.map(c => `<a class="${query.cat === c.id ? 'on' : ''}" href="#/shop/${id}?cat=${c.id}">${c.icon} ${c.name}</a>`).join('');

  return `<div class="card shopcard shophero">${avatar(sh, 'big')}<div style="flex:1"><h1 style="font-family:var(--serif);margin:0;color:var(--brand)">${esc(sh.name)}</h1>
      <div class="muted">📍 ${esc(sh.city)} · Joined ${esc(sh.joined)}</div><p style="margin:8px 0 0">${esc(sh.about)}</p>${chat}</div>
    <div class="shopstats"><div><b>${sh.ratings ? '★ ' + sh.rating : 'New'}</b><span>${ratingLabel}</span></div><div><b>${all.length}</b><span>products</span></div><div><b>${shortCount(sold)}</b><span>sold</span></div></div></div>
  ${categories.length > 1 ? `<div class="tabs"><a class="${!query.cat ? 'on' : ''}" href="#/shop/${id}">All</a>${categoryTabs}</div>` : ''}
  ${list.length ? productGrid(list) : emptyBox('🎂', 'This shop has no products yet')}`;
};

views.shops = () => {
  const list = activeShops();
  return `<div class="sec-row"><div><h2 style="font-family:var(--serif);color:var(--brand);margin:0">All Shops (${list.length})</h2><p class="muted" style="margin:4px 0 0">Every baker on CakeSell</p></div></div>
    ${list.length ? `<div class="shopgrid">${list.map(x => shopTile(x.sh, x.count)).join('')}</div>` : emptyBox('🏪', 'No shops with products yet', 'Open a shop', '#/seller')}`;
};

views.wishlist = () => {
  const list = DB.wishlist.map(prod).filter(Boolean);
  const content = list.length ? productGrid(list) : emptyBox('💝', 'Your wishlist is empty', 'Browse cakes', '#/search');
  return `<div class="section-title">My Wishlist</div>` + content;
};

views.notfound = () => emptyBox('🤷', 'Page not found', 'Back to home', '#/');

/* ---------- cart page ---------- */
function cartRow(item) {
  const key = esc(cartKey(item));
  return `<div class="cart-row"><input type="checkbox" class="checkbox" data-act="selitem" data-k="${key}" ${item.sel ? 'checked' : ''}>
      <a class="item" href="#/product/${item.pid}">${thumb(item.p)}<div><div>${esc(item.p.name)}</div>${item.opt === 'Standard' ? '' : `<div class="small muted">Size: ${esc(item.opt)}</div>`}</div></a>
      <span>${money(optPrice(item.p, item.opt))}</span>
      <div class="qty"><button data-act="cqty" data-k="${key}" data-d="-1">−</button><input value="${item.qty}" data-chg="cqty" data-k="${key}"><button data-act="cqty" data-k="${key}" data-d="1">+</button></div>
      <b style="color:var(--brand)">${money(lineTotal(item))}</b>
      <button class="linkbtn" style="color:#d33" data-act="cdel" data-k="${key}">Delete</button></div>`;
}

function cartShop([shopId, items]) {
  return `<div class="cart-shop"><div class="shophd"><input type="checkbox" class="checkbox" data-act="selshop" data-id="${shopId}" ${items.every(i => i.sel) ? 'checked' : ''}> 🏪 <a href="#/shop/${shopId}">${esc(shop(shopId)?.name || '')}</a></div>
    ${items.map(cartRow).join('')}</div>`;
}

function cartVouchers() {
  if (!DB.vouchers.length) return '';
  const buttons = DB.vouchers.map(v => `<button class="btn sm ${DB.voucher === v.code ? 'primary' : 'outline'}" data-act="voucher" data-c="${esc(v.code)}" title="${esc(v.desc)}">${esc(v.code)}</button>`).join('');
  const hint = DB.voucher ? esc(DB.vouchers.find(v => v.code === DB.voucher)?.desc || '') : 'Tap a voucher to apply';
  return `<div class="card"><div class="row wrap"><b>🎟️ Vouchers</b>${buttons}
    <span class="muted small">${hint}</span></div></div>`;
}

views.cart = () => {
  const items = cartItems();
  if (!items.length) return emptyBox('🛒', 'Your shopping cart is empty', 'Go Shopping Now', '#/search');
  const selected = items.filter(i => i.sel);
  const allChecked = selected.length === items.length ? 'checked' : '';
  const selectedQty = selected.reduce((sum, i) => sum + i.qty, 0);

  return `<div class="cart-head"><input type="checkbox" class="checkbox" data-act="selall" ${allChecked}><span>Product</span><span>Unit Price</span><span>Quantity</span><span>Total Price</span><span>Action</span></div>
  ${Object.entries(groupByShop(items)).map(cartShop).join('')}
  ${cartVouchers()}
  <div class="stickybar"><input type="checkbox" class="checkbox" data-act="selall" ${allChecked}><span>Select All (${items.length})</span><button class="linkbtn" style="color:#d33" data-act="cdelsel">Delete selected</button><span class="grow"></span>
    <span>Total (${selectedQty} items): <b class="price" style="font-size:22px">${money(sumLines(selected))}</b></span><button class="btn primary" data-act="tocheckout" ${selected.length ? '' : 'disabled'} style="padding:12px 40px">Check Out</button></div>`;
};

/* ---------- checkout ---------- */
function payOptions() {
  const list = [['cod', 'Cash on Delivery', '💵']];
  if (DB.demoPayments) list.push(['fpx', 'Online Banking (FPX)', '🏦'], ['card', 'Credit / Debit Card', '💳']);
  list.push(['qr', 'DuitNow QR', '📱']);
  if (DB.onlinePayments) list.push(['online', 'Pay online – Stripe', '🔒']);
  if (!list.some(([key]) => key === checkout.pay)) checkout.pay = 'cod';
  return list;
}

function placeButtonLabel() {
  const labels = { card: 'Pay &amp; Place Order', online: 'Pay &amp; Place Order', fpx: 'Continue to Bank', qr: 'Place Order &amp; Show QR' };
  return labels[checkout.pay] || 'Place Order';
}

function bankPanel() {
  const banks = DB.banks.map(bank => {
    const chosen = checkout.fields.bank === bank;
    return `<label class="bank ${chosen ? 'on' : ''}"><input type="radio" name="bank" value="${esc(bank)}" data-chg="bank" required ${chosen ? 'checked' : ''}>${esc(bank)}</label>`;
  }).join('');
  return `<div class="paypanel"><div class="demonote">🧪 <b>Demo</b> – you&rsquo;ll approve the payment on a simulated bank page. No real money is moved.</div>
    <div class="small muted" style="margin:10px 0 6px">Select your bank</div>
    <div class="banks">${banks}</div></div>`;
}

function cardPanel() {
  const card = checkout.card;
  return `<div class="paypanel"><div class="demonote">🧪 <b>Demo checkout</b> – no real payment is taken. <b>Please don&rsquo;t enter your real card.</b> Use these dummy details:
      <div class="democard"><span>Card: <b>4242 4242 4242 4242</b></span><span>Expiry: any future date, e.g. <b>12/34</b></span><span>CVV: <b>123</b></span></div>
      <button type="button" class="btn sm" data-act="democard">Fill in the demo card</button></div>
    <div class="form" style="margin-top:12px"><div><label>Name on card</label><input id="cc-name" autocomplete="cc-name" placeholder="DEMO BUYER" value="${esc(card.name || '')}"></div>
      <div><label>Card number</label><input id="cc-number" inputmode="numeric" autocomplete="cc-number" maxlength="19" placeholder="4242 4242 4242 4242" value="${esc(card.number || '')}"></div>
      <div class="two-c"><div><label>Expiry (MM/YY)</label><input id="cc-exp" inputmode="numeric" autocomplete="cc-exp" maxlength="5" placeholder="12/34" value="${esc(card.exp || '')}"></div>
        <div><label>CVV</label><input id="cc-cvv" type="password" inputmode="numeric" autocomplete="cc-csc" maxlength="3" placeholder="123" value="${esc(card.cvv || '')}"></div></div></div></div>`;
}

function payPanel(method) {
  if (method === 'fpx') return bankPanel();
  if (method === 'card') return cardPanel();
  if (method === 'qr') {
    const severalShops = Object.keys(groupByShop(selectedItems())).length > 1;
    return `<div class="paypanel"><div class="small">After you place the order, a <b>DuitNow QR with the exact amount</b> already filled in appears on screen. Scan it with any banking or e-wallet app. <b>Every order gets its own QR</b>${severalShops ? ' &ndash; one for each shop, since each shop is paid separately' : ''}.</div></div>`;
  }
  if (method === 'online') return `<div class="securenote">🔒 After you tap <b>Pay &amp; Place Order</b> you&rsquo;ll enter your card or online-banking details on <b>Stripe&rsquo;s secure payment page</b>. CakeSell never sees or stores them. Your order is confirmed once payment succeeds.</div>`;
  return '';
}

// remember what has been typed, because redrawing the page would wipe it
function keepCheckoutFields() {
  const form = $('[data-form=placeorder]');
  if (form) checkout.fields = Object.fromEntries([...new FormData(form)].filter(([key]) => key !== 'ship' && key !== 'pay'));
  if ($('#cc-number')) {
    checkout.card = { name: $('#cc-name').value, number: $('#cc-number').value, exp: $('#cc-exp').value, cvv: $('#cc-cvv').value };
  }
}

const fieldValue = (name, fallback) => esc(checkout.fields[name] ?? fallback ?? '');

function checkoutShop([shopId, items]) {
  const rows = items.map(i => `<div class="item" style="margin-top:10px">${thumb(i.p)}<div style="flex:1">${esc(i.p.name)}${i.opt === 'Standard' ? '' : `<div class="small muted">${esc(i.opt)}</div>`}</div><span>${money(optPrice(i.p, i.opt))}</span><span>x${i.qty}</span><b class="price" style="min-width:80px;text-align:right">${money(lineTotal(i))}</b></div>`).join('');
  return `<div class="card"><b>🏪 ${esc(shop(shopId)?.name || '')}</b>
      ${rows}</div>`;
}

function voucherMessage(voucher) {
  if (voucher.ok) return `<div class="small" style="color:var(--ok);margin-top:6px">✓ ${esc(voucher.v.desc)}</div>`;
  if (!DB.voucher) return '';
  return `<div class="small" style="color:#d33;margin-top:6px">${esc(voucher.msg || 'Invalid voucher')}</div>`;
}

views.checkout = () => {
  const user = me();
  if (!user) {
    DB.next = '#/checkout';
    save();
    toast('Please log in to check out');
    nav('#/login');
    return '';
  }
  const selected = selectedItems();
  if (!selected.length) {
    nav('#/cart');
    return '';
  }

  const groups = groupByShop(selected);
  const shopCount = Object.keys(groups).length;
  const subtotal = sumLines(selected);
  const shippingFee = SHIPPING[checkout.ship].fee * shopCount;
  const voucher = voucherCalc(DB.voucher, subtotal, shippingFee);
  checkout.voucher = voucher.ok ? DB.voucher : '';   // what this screen shows is what gets sent
  const total = subtotal + shippingFee - voucher.discount - voucher.shipDisc;
  const leadDays = Math.max(...selected.map(i => LEAD_DAYS[i.p.cat] || 1));
  const earliestDate = toDateInput(new Date(Date.now() + leadDays * 864e5));

  const slotOptions = TIME_SLOTS.map(slot => `<option ${checkout.fields.slot === slot ? 'selected' : ''}>${slot}</option>`).join('');
  const shippingOptions = Object.entries(SHIPPING).map(([key, option]) => `<label class="radio ${checkout.ship === key ? 'on' : ''}"><input type="radio" name="ship" value="${key}" data-chg="ship" ${checkout.ship === key ? 'checked' : ''}><span style="flex:1">${option.name}</span><b>${option.fee ? money(option.fee) : 'Free'}</b></label>`).join('');
  const paymentOptions = payOptions().map(([key, label, icon]) => `<label class="radio ${checkout.pay === key ? 'on' : ''}"><input type="radio" name="pay" value="${key}" data-chg="pay" ${checkout.pay === key ? 'checked' : ''}><span class="payic">${icon}</span><span style="flex:1">${label}</span></label>${checkout.pay === key ? payPanel(key) : ''}`).join('');

  return `<form data-form="placeorder" class="two"><div>
    <div class="card"><div class="section-title">📍 Delivery Address</div><div class="form">
      <div class="two-c"><div><label>Full name</label><input name="name" required value="${fieldValue('name', user.name)}"></div><div><label>Phone</label><input name="phone" required value="${fieldValue('phone', user.phone)}" pattern="[0-9+ \\-]{8,}" title="Valid phone number"></div></div>
      <div><label>Address</label><textarea name="address" rows="2" required>${fieldValue('address', user.address)}</textarea></div></div></div>
    <div class="card"><div class="section-title">🎂 Cake Details</div><div class="form"><div class="two-c">
      <div><label>Delivery / pickup date (min. ${leadDays} day${leadDays > 1 ? 's' : ''} notice)</label><input type="date" name="date" required min="${earliestDate}" value="${fieldValue('date', earliestDate)}"></div>
      <div><label>Time slot</label><select name="slot">${slotOptions}</select></div></div>
      <div><label>Message on cake (optional)</label><input name="msg" maxlength="40" placeholder="e.g. Happy Birthday Sarah!" value="${fieldValue('msg')}"></div>
      <div><label>Note to baker (optional)</label><textarea name="note" rows="2" placeholder="Allergies, colour preferences…">${fieldValue('note')}</textarea></div></div></div>
    ${Object.entries(groups).map(checkoutShop).join('')}
    ${shopCount > 1 ? `<div class="warnbox">You&rsquo;re buying from <b>${shopCount} shops</b>. Each shop prepares and delivers its own order, so you&rsquo;ll get <b>${shopCount} separate orders</b> and shipping is charged per shop.</div>` : ''}
  </div><div>
    <div class="card"><div class="section-title">🚚 Shipping</div>${shippingOptions}</div>
    <div class="card"><div class="section-title">💳 Payment</div>
      ${paymentOptions}</div>
    <div class="card"><div class="section-title">🎟️ Voucher</div><div class="row"><input id="vcode" placeholder="Enter code" value="${esc(DB.voucher)}"><button type="button" class="btn" data-act="applyv">Apply</button></div>
      ${voucherMessage(voucher)}</div>
    <div class="card"><div class="sumrow"><span>Merchandise subtotal</span><span>${money(subtotal)}</span></div><div class="sumrow"><span>Shipping${shopCount > 1 ? ` (${shopCount} shops)` : ''}</span><span>${money(shippingFee)}</span></div>
      ${voucher.discount ? `<div class="sumrow"><span>Voucher discount</span><span>-${money(voucher.discount)}</span></div>` : ''}${voucher.shipDisc ? `<div class="sumrow"><span>Shipping discount</span><span>-${money(voucher.shipDisc)}</span></div>` : ''}
      <div class="sumrow total"><span>Total</span><span>${money(total)}</span></div><button class="btn primary block" style="padding:13px;margin-top:10px">${placeButtonLabel()}</button></div>
  </div></form>`;
};

// only the demo card is accepted, and card details never leave the browser
function cardError() {
  const name = $('#cc-name').value.trim();
  const number = $('#cc-number').value.replace(/\s/g, '');
  const expiry = $('#cc-exp').value.trim();
  const cvv = $('#cc-cvv').value.trim();
  if (!name) return 'Enter the name on the card';
  if (!DEMO_CARDS.includes(number)) {
    $('#cc-number').value = '';
    return 'This is a demo checkout – only the demo card works. Please don’t enter a real card.';
  }
  const match = /^(\d{2})\/(\d{2})$/.exec(expiry);
  const month = match ? Number(match[1]) : 0;
  if (month < 1 || month > 12) return 'Enter the expiry as MM/YY';
  const now = new Date();
  const year = 2000 + Number(match[2]);
  if (year < now.getFullYear() || (year === now.getFullYear() && month < now.getMonth() + 1)) return 'This card has expired';
  if (!/^\d{3}$/.test(cvv)) return 'Enter the 3-digit CVV';
  return '';
}

async function placeOrder(form) {
  const selected = selectedItems();
  if (!selected.length) return;
  const method = checkout.pay;
  if (method === 'card') {
    const error = cardError();
    if (error) {
      toast(error);
      return;
    }
  }

  const result = await api('orders', 'POST', {
    items: selected.map(i => ({ pid: i.pid, opt: i.opt, qty: i.qty })),
    ship: checkout.ship, pay: method, bank: form.bank, voucher: checkout.voucher,
    name: form.name, phone: form.phone, address: form.address, date: form.date, slot: form.slot, msg: form.msg, note: form.note
  });
  checkout.card = {};
  checkout.fields = {};
  DB.cart = DB.cart.filter(c => !c.sel);
  DB.voucher = '';
  save();

  if (result.payUrl) {
    toast('Taking you to the secure payment page…');
    location.href = result.payUrl;
    return;
  }
  await refresh();
  if (result.next === 'pay') {
    toast('Order placed – now complete your payment');
    nav('#/pay/' + result.ids[0]);
    return;
  }
  toast(method === 'card' ? 'Payment successful (demo) – order placed! 🎉' : 'Order placed! 🎉');
  nav('#/orders?tab=toship');
}

/* ---------- orders ---------- */
const actionButton = (style, action, orderId, label, extra = '') => `<button class="btn sm${style}" data-act="${action}" data-id="${orderId}"${extra}>${label}</button>`;

function buyerButtons(o) {
  const cancel = actionButton(' danger', 'cancel', o.id, 'Cancel Order');
  let payment = '';
  if (o.status === 'pending') payment = actionButton(' primary', o.pay === 'online' ? 'paynow' : 'gopay', o.id, 'Pay Now') + cancel;
  else if (o.status === 'verifying') payment = actionButton('', 'gopay', o.id, 'View payment');
  else if (o.status === 'toship') payment = cancel;

  const canRate = o.status === 'completed' && o.items.some(i => !(o.reviewed || {})[i.pid]);
  const isClosed = o.status === 'completed' || o.status === 'cancelled';
  return `${payment}
        ${o.status === 'shipping' ? actionButton(' primary', 'received', o.id, 'Order Received') : ''}
        ${canRate ? actionButton(' primary', 'review', o.id, 'Rate') : ''}
        ${isClosed ? actionButton('', 'rebuy', o.id, 'Buy Again') : ''}`;
}

function sellerButtons(o) {
  let buttons = '';
  if (o.status === 'verifying') {
    buttons = actionButton(' primary', 'payconfirm', o.id, 'Confirm payment received', ' data-a="confirm"')
      + actionButton(' danger', 'payconfirm', o.id, 'Not received', ' data-a="reject"');
  } else if (o.status === 'toship') {
    buttons = actionButton(' primary', 'sstatus', o.id, 'Mark as Out for Delivery', ' data-s="shipping"')
      + actionButton(' danger', 'cancel', o.id, 'Cancel');
  }
  return `${buttons}
        ${o.status === 'shipping' ? actionButton(' primary', 'sstatus', o.id, 'Mark Delivered', ' data-s="completed"') : ''}`;
}

function orderCard(o, viewer) {
  const isBuyer = viewer === 'buyer';
  const position = TIMELINE_POSITION[o.status];
  const shopLink = isBuyer ? `🏪 <a href="#/shop/${o.shopId}"><b>${esc(shop(o.shopId)?.name || 'Shop')}</b></a> · ` : '';
  const customer = isBuyer ? '' : ` · 👤 ${esc(o.name)} (${esc(o.phone)})`;
  const items = o.items.map(i => `<div class="item" style="padding:8px 0">${thumb(i)}<div style="flex:1"><a href="#/product/${i.pid}">${esc(i.name)}</a><div class="small muted">${i.opt === 'Standard' ? '' : esc(i.opt) + ' · '}x${i.qty}</div></div><span class="price">${money(i.price * i.qty)}</span></div>`).join('');
  const timeline = `<div class="timeline">${TIMELINE_STEPS.map((step, i) => `<span class="${i <= position ? 'done' : ''}">${step}</span>`).join('')}</div>`;
  const refundNote = o.status === 'cancelled' && o.paid ? ' <b style="color:#c0392b">⚠️ Paid – refund needed</b>' : '';
  const verifyNote = !isBuyer && o.status === 'verifying' ? ` <b style="color:#a86a00">· buyer says they paid – check your account for ${money(o.total)} (reference ${o.id})</b>` : '';

  return `<div class="card order" style="padding:0"><div class="ohd"><span>${shopLink}<b>Order #${o.id}</b> · <span class="small muted">${new Date(o.created).toLocaleString()}</span>${customer}</span><span class="status ${o.status}">${STATUS[o.status]}</span></div>
    <div class="ob">${items}
      ${o.status !== 'cancelled' ? timeline : ''}
      <div class="small muted">📅 ${esc(o.date)} · ${esc(o.slot)} · ${esc(SHIPPING[o.ship].name)} · ${esc(payLabel(o))}${refundNote}${verifyNote}<br>📍 ${esc(o.address)}${o.msg ? `<br>🎂 Cake message: “${esc(o.msg)}”` : ''}${o.note ? `<br>📝 ${esc(o.note)}` : ''}</div></div>
    <div class="of"><span>Order total: <b class="price" style="font-size:20px">${money(o.total)}</b></span><span class="row wrap">
      ${isBuyer ? buyerButtons(o) : sellerButtons(o)}
    </span></div></div>`;
}

views.orders = query => {
  const user = me();
  if (!user) return needLogin('#/orders');
  // sellers manage orders in the Seller Centre
  if (user.role === 'seller') {
    nav('#/seller?tab=orders');
    return '';
  }
  const tab = query.tab || 'all';
  const mine = DB.orders.filter(o => o.userId === user.id).sort((a, b) => b.created - a.created);
  const list = tab === 'all' ? mine : mine.filter(o => o.status === tab);
  const tabs = [['all', 'All'], ...Object.entries(STATUS)].map(([key, label]) => {
    const count = key === 'all' ? '' : ` (${mine.filter(o => o.status === key).length})`;
    return `<a class="${tab === key ? 'on' : ''}" href="#/orders?tab=${key}">${label}${count}</a>`;
  }).join('');
  return `<div class="tabs">${tabs}</div>
  ${list.length ? list.map(o => orderCard(o, 'buyer')).join('') : emptyBox('🧾', 'No orders yet', 'Start shopping', '#/')}`;
};

/* ---------- payment page ---------- */
const needsPayment = o => o.pay === 'fpx' || o.pay === 'qr';

// orders from the same checkout (different shops) are created a few milliseconds apart
function otherUnpaidOrders(orderId) {
  const order = findOrder(orderId);
  if (!order) return [];
  return DB.orders.filter(o => o.id !== orderId && o.userId === order.userId && Math.abs(o.created - order.created) < 60
    && o.status === 'pending' && needsPayment(o));
}

views.pay = id => {
  const user = me();
  if (!user) return needLogin('#/pay/' + id);
  const order = DB.orders.find(o => o.id === id && o.userId === user.id);
  if (!order) return emptyBox('🧾', 'Order not found', 'My orders', '#/orders');
  const waiting = order.status === 'pending' || order.status === 'verifying';
  if (!waiting || !needsPayment(order)) {
    return `<div class="card empty"><div class="big">✅</div><p>Nothing to pay for this order (${STATUS[order.status]}).</p><a class="btn primary" href="#/orders">My orders</a></div>`;
  }
  return `<div class="card paybox"><div class="section-title">${order.pay === 'qr' ? '📱 Pay with DuitNow QR' : '🏦 Online Banking (FPX)'}</div><div id="payBody" class="center muted" style="padding:30px">Loading…</div></div>`;
};

const bankPage = o => `<div class="demonote">🧪 <b>Demo</b> – this simulates your bank&rsquo;s approval page. No real money is moved.</div>
      <div class="center" style="padding:18px 0"><div class="small muted" style="margin-bottom:6px">Paying <b>${esc(shop(o.shopId)?.name || '')}</b></div><div class="fpxbank">🏦 ${esc(o.bank)}</div><div class="qramount">${money(o.total)}</div><div class="small muted">Order #${esc(o.id)} · CakeSell</div></div>
      <div class="row wrap" style="justify-content:center"><button class="btn primary lg" data-act="demopay" data-id="${o.id}" data-r="success">Approve payment</button><button class="btn lg" data-act="demopay" data-id="${o.id}" data-r="fail">Reject</button><button class="btn danger lg" data-act="cancel" data-id="${o.id}">Cancel order</button></div>`;

function qrInstructions(payment, orderId) {
  if (payment.status === 'verifying') {
    return `<div class="okbox" style="margin-top:16px">⏳ Thanks! Waiting for the shop to confirm your payment. We&rsquo;ll update your order as soon as they do.</div><div class="center" style="margin-top:12px"><a class="btn primary" href="#/orders">My orders</a></div>`;
  }
  const minutesLeft = Math.max(0, Math.round((payment.payBy - Date.now()) / 60000));
  return `<ol class="steps"><li>Open your banking or e-wallet app and choose <b>Scan QR</b> (DuitNow QR).</li><li>Scan the code above &ndash; the amount <b>${money(payment.amount)}</b> is already filled in. This QR is only for this order.</li><li>Finish the payment, then tap <b>I&rsquo;ve paid</b> below.</li></ol>
          <div class="small muted center">Please pay within about ${minutesLeft} minutes or the order is released.</div>
          <div class="row wrap" style="justify-content:center;margin-top:14px"><button class="btn primary lg" data-act="claimpaid" data-id="${orderId}">I&rsquo;ve paid</button><button class="btn danger lg" data-act="cancel" data-id="${orderId}">Cancel order</button></div>`;
}

function qrPage(payment, qr, orderId) {
  const more = otherUnpaidOrders(orderId).length;
  const demoNote = payment.demo ? `<div class="demonote">🧪 <b>Demo QR</b> – the shop hasn&rsquo;t uploaded its payment QR yet, so this code can&rsquo;t actually be paid.</div>` : '';
  const moreNote = more ? `<div class="warnbox" style="margin-bottom:10px">This checkout has <b>${more} more shop order${more > 1 ? 's' : ''}</b> to pay after this one.</div>` : '';
  return `${demoNote}
      ${moreNote}
      <div class="center"><div class="qrwrap">${qr.createSvgTag({ cellSize: 6, margin: 3, scalable: true })}</div>
        <div class="qramount">${money(payment.amount)}</div><div class="small muted">Pay to <b>${esc(payment.shop)}</b> · Reference <b>${esc(payment.ref)}</b></div></div>
      ${qrInstructions(payment, orderId)}`;
}

async function initPay(id) {
  const order = findOrder(id);
  const box = $('#payBody');
  if (!order || !box) return;
  if (order.pay === 'fpx') {
    box.className = '';
    box.innerHTML = bankPage(order);
    return;
  }
  try {
    const payment = await api(`orders/${id}/qr`);
    await loadScript('js/vendor/qrcode.js');
    const qr = qrcode(0, 'M');
    qr.addData(payment.payload);
    qr.make();
    box.className = '';
    box.innerHTML = qrPage(payment, qr, id);
  } catch (error) {
    box.innerHTML = `<p class="muted">${esc(error.message)}</p><a class="btn" href="#/orders">My orders</a>`;
  }
}

/* ---------- accounts ---------- */
views.login = () => `<div class="card authbox"><h2>Log In</h2><form data-form="login" class="form">
  <div><label>Email</label><input name="email" type="email" required autocomplete="username"></div>
  <div><label>Password</label><input name="password" type="password" required autocomplete="current-password"></div>
  <button class="btn primary block">LOG IN</button></form>
  <p class="small muted">Demo: <a href="#" data-act="fill" data-e="demo@cake.com" data-p="demo123" style="color:var(--brand)">Buyer</a> · <a href="#" data-act="fill" data-e="seller@cake.com" data-p="seller123" style="color:var(--brand)">Seller</a></p>
  <p>New to CakeSell? <a href="#/register" style="color:var(--brand)">Sign Up</a></p></div>`;

views.register = () => `<div class="card authbox"><h2>Sign Up</h2><form data-form="register" class="form">
  <div><label>Full name</label><input name="name" required></div><div><label>Email</label><input name="email" type="email" required></div>
  <div><label>Password (min 6)</label><input name="password" type="password" minlength="6" required></div>
  <div><label>I want to</label><select name="role" data-chg="role"><option value="buyer">Buy cakes</option><option value="seller">Sell cakes &ndash; open my shop</option></select></div>
  <div id="shopFields" class="form" hidden><div><label>Shop name</label><input name="shopName" minlength="2" maxlength="60"></div><div><label>City</label><input name="city" maxlength="60"></div>
    <p class="small muted" style="margin:0">Your shop goes live straight away. You can add products and upload your payment QR in Seller Centre.</p></div>
  <button class="btn primary block">SIGN UP</button></form><p>Have an account? <a href="#/login" style="color:var(--brand)">Log In</a></p></div>`;

const openShopForm = () => `<form data-form="openshop" class="form"><div class="two-c"><div><label>Shop name</label><input name="shopName" required minlength="2" maxlength="60"></div><div><label>City</label><input name="city" required maxlength="60"></div></div>
  <button class="btn primary">Open my shop</button><p class="small muted" style="margin:0">Your shop goes live straight away. Add products, upload your DuitNow QR and manage orders in Seller Centre.</p></form>`;

views.account = () => {
  const user = me();
  if (!user) return needLogin('#/account');
  const shopSection = user.role === 'seller'
    ? `<hr><a class="btn outline" href="#/seller">Go to Seller Centre</a>`
    : `<hr><h3 style="margin-top:0">Sell your cakes on CakeSell</h3>${openShopForm()}`;
  return `<div class="card authbox" style="max-width:560px"><h2>My Profile</h2><form data-form="profile" class="form">
    <div><label>Name</label><input name="name" required value="${esc(user.name)}"></div><div><label>Email</label><input value="${esc(user.email)}" disabled></div>
    <div><label>Phone</label><input name="phone" value="${esc(user.phone || '')}"></div><div><label>Default address</label><textarea name="address" rows="2">${esc(user.address || '')}</textarea></div>
    <div><label>New password (leave blank to keep)</label><input name="password" type="password" minlength="6"></div>
    <button class="btn primary">Save</button></form>
    ${shopSection}</div>`;
};

views.help = () => {
  const questions = [
    ['How do I order?', 'Pick a cake, choose a size, add to cart, then check out with your address and preferred delivery date.'],
    ['How much notice is needed?', 'Please order at least 1 day ahead so we can bake it fresh for you.'],
    ['Can I cancel?', 'Yes, while the order is still “To Ship” from My Orders.'],
    ['Can I buy from several shops at once?', 'Yes. You get one order per shop, and each shop delivers its own order, so shipping is charged per shop.']
  ];
  if (DB.vouchers.length) questions.push(['Vouchers', DB.vouchers.map(v => `${esc(v.code)} (${esc(v.desc)})`).join(', ') + '.']);
  questions.push(['How do I sell on CakeSell?', 'Sign up and choose “Sell cakes – open my shop”, or open a shop from your profile. Your shop goes live straight away: add products, upload your DuitNow QR and manage orders in Seller Centre.']);

  return `<div class="card"><h2>Help Centre</h2>
  ${questions.map(([question, answer]) => `<h4>${question}</h4><p class="muted">${answer}</p>`).join('')}</div>`;
};

/* ---------- messages (buyer <-> shop) ---------- */
const chatMessages = (shopId, buyerId) => DB.messages.filter(m => m.shopId === shopId && m.buyerId === buyerId);
const messageIds = messages => messages.map(m => m.id).join(',');

function mediaHtml({ media }) {
  if (!media) return '';
  const url = esc(media.url);
  if (media.type === 'image') return `<a href="${url}" target="_blank" rel="noopener"><img class="chatimg" src="${url}" alt="photo" loading="lazy"></a>`;
  if (media.type === 'video') return `<video class="chatvid" src="${url}" controls preload="metadata" playsinline></video>`;
  return `<audio class="chataud" src="${url}" controls preload="metadata"></audio>`;
}

function messageHtml(m) {
  const product = m.pid && prod(m.pid);
  const productLink = product ? `<a class="msgprod" href="#/product/${product.id}">${thumb(product)}<span>${esc(product.name)}</span></a>` : '';
  const bubble = m.body ? `<div class="bubble">${esc(m.body).replace(/\n/g, '<br>')}</div>` : '';
  return `<div class="msg ${m.from === openChat.side ? 'mine' : 'theirs'}">${productLink}${mediaHtml(m)}${bubble}<div class="small muted">${formatTime(m.created)}</div></div>`;
}

function threadHtml(messages) {
  return messages.map(messageHtml).join('') || '<div class="muted" style="text-align:center;padding:30px">No messages yet – say hello 👋</div>';
}

function chatBox(shopId, buyerId, messages, productId, side, title) {
  openChat = { shopId, buyerId, side };
  const product = productId && prod(productId);
  const about = product ? `<div class="small muted" style="margin-bottom:6px">About: <b>${esc(product.name)}</b> <input type="hidden" name="pid" value="${product.id}"></div>` : '';
  const placeholder = side === 'buyer' ? 'Type your special request, e.g. custom message, design, flavour…' : 'Reply to the customer…';
  return `<div class="card chat"><div class="chathead"><b>${esc(title)}</b></div><div id="msgthread" class="msgthread" data-sig="${messageIds(messages)}">${threadHtml(messages)}</div>
    <form data-form="sendmsg" class="chatform" data-shop="${shopId}" data-buyer="${buyerId}">${about}
    <div id="recbar" class="recbar" hidden><span class="recdot"></span> Recording… <b id="rectime">0:00</b><span style="flex:1"></span><button type="button" class="btn sm outline" data-act="reccancel">Cancel</button><button type="button" class="btn sm primary" data-act="recstop">Send voice</button></div>
    <div id="composer" class="row" style="gap:8px;align-items:flex-end"><button type="button" class="iconbtn" data-act="attach" title="Send a photo or video">📎</button><input type="file" id="chatfile" accept="image/*,video/*" hidden><button type="button" class="iconbtn" data-act="rec" title="Record a voice message">🎤</button><textarea name="body" rows="2" maxlength="1000" placeholder="${placeholder}" style="flex:1"></textarea><button class="btn primary">Send</button></div></form></div>`;
}

// one entry per conversation, with its newest message time and unread count
function conversations(messages, keyName, theirSide) {
  const byKey = new Map();
  for (const m of messages) {
    const entry = byKey.get(m[keyName]) || { id: m[keyName], buyerName: m.buyerName, last: 0, unread: 0 };
    entry.last = Math.max(entry.last, m.created);
    if (m.from === theirSide && !m.read) entry.unread++;
    byKey.set(m[keyName], entry);
  }
  return [...byKey.values()].sort((a, b) => b.last - a.last);
}

const unreadDot = count => count ? `<i class="dot">${count}</i>` : '';

views.messages = query => {
  const user = me();
  if (!user) return needLogin('#/messages' + (query.shop ? '?shop=' + query.shop : ''));
  const mine = DB.messages.filter(m => m.buyerId === user.id);
  const list = conversations(mine, 'shopId', 'seller');

  // a shop opened from "Chat with seller" goes to the top, even before the first message
  if (query.shop && shop(query.shop) && query.shop !== user.shopId) {
    const index = list.findIndex(c => c.id === query.shop);
    const [chosen] = index >= 0 ? list.splice(index, 1) : [{ id: query.shop, unread: 0 }];
    list.unshift(chosen);
  }
  if (!list.length) return `<h2 class="section-title">Messages</h2>${emptyBox('💬', 'No messages yet. Open a shop or product and tap “Chat with seller” to ask for a special request.')}`;

  const currentId = list[0].id;
  const links = list.map(({ id, unread }) => {
    const sh = shop(id);
    if (!sh) return '';
    return `<a class="conv ${id === currentId ? 'on' : ''}" href="#/messages?shop=${id}">${avatar(sh)}<span><b>${esc(sh.name)}</b></span>${unreadDot(unread)}</a>`;
  }).join('');
  const current = shop(currentId);
  const chat = current ? chatBox(currentId, user.id, chatMessages(currentId, user.id), query.pid, 'buyer', current.name) : '';
  return `<h2 class="section-title">Messages</h2><div class="chatwrap"><div class="convlist card">${links}</div>${chat}</div>`;
};

function sellerMessages(sellerShop, query) {
  const list = conversations(DB.messages.filter(m => m.shopId === sellerShop.id), 'buyerId', 'buyer');
  if (!list.length) return emptyBox('💬', 'No customer messages yet. Customers can message your shop for special requests.');

  const current = list.find(c => c.id === query.buyer) || list[0];
  const links = list.map(c => `<a class="conv ${c.id === current.id ? 'on' : ''}" href="#/seller?tab=messages&buyer=${c.id}"><div class="avatar">🙂</div><span><b>${esc(c.buyerName)}</b></span>${unreadDot(c.unread)}</a>`).join('');
  const chat = chatBox(sellerShop.id, current.id, chatMessages(sellerShop.id, current.id), '', 'seller', current.buyerName);
  return `<div class="chatwrap"><div class="convlist card">${links}</div>${chat}</div>`;
}

const onChatPage = () => /^#\/messages/.test(location.hash) || /^#\/seller\?tab=messages/.test(location.hash);

async function markRead() {
  if (!openChat || !me()) return;
  const unread = chatMessages(openChat.shopId, openChat.buyerId).filter(m => m.from !== openChat.side && !m.read);
  if (!unread.length) return;
  try {
    await api('messages/read', 'POST', { shopId: openChat.shopId, buyerId: openChat.buyerId });
    unread.forEach(m => { m.read = true; });
    updateBadges();
  } catch (error) {
    // not worth interrupting the user; they stay unread and are retried on the next visit
    console.warn('Could not mark messages as read', error);
  }
}

// updates the open conversation without touching what the user is typing; false if no chat is on screen
function refreshThread() {
  const box = $('#msgthread');
  if (!openChat || !box) return false;
  const messages = chatMessages(openChat.shopId, openChat.buyerId);
  const ids = messageIds(messages);
  if (box.dataset.sig === ids) return true;   // nothing new, so leave playing audio and video alone
  box.innerHTML = threadHtml(messages);
  box.dataset.sig = ids;
  box.scrollTop = box.scrollHeight;
  return true;
}

async function showSentMessage() {
  await refresh();
  if (!refreshThread()) rerender();
  updateBadges();
}

async function sendMedia(blob, mime) {
  const form = $('[data-form=sendmsg]');
  if (!openChat || !blob) return;
  const caption = form ? form.elements.body.value.trim() : '';
  const productId = form?.elements.pid ? form.elements.pid.value : '';
  const params = new URLSearchParams({ shopId: openChat.shopId, buyerId: openChat.buyerId });
  if (productId) params.set('pid', productId);
  if (caption) params.set('text', caption);

  toast('Sending…');
  const response = await fetch('/api/messages/media?' + params, {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': mime, 'X-Media-Upload': '1' }, body: blob
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Upload failed');
  if (form) form.elements.body.value = '';
  await showSentMessage();
}

async function sendChatFile(file) {
  try {
    if (file.type.startsWith('image/')) {
      await sendMedia(await resizeToBlob(file), 'image/jpeg');
      return;
    }
    if (!file.type.startsWith('video/')) {
      toast('Please choose a photo or a video');
      return;
    }
    if (file.size > 10e6) {
      toast('That video is too large – please send one under 10 MB (about 30 seconds).');
      return;
    }
    await sendMedia(file, file.type);
  } catch (error) {
    toast(error.message);
  }
}

/* ---------- voice messages ---------- */
function showRecordingBar(recording) {
  const bar = $('#recbar'), composer = $('#composer');
  if (bar) bar.hidden = !recording;
  if (composer) composer.hidden = recording;
}

function updateRecordingTime() {
  const seconds = Math.floor((Date.now() - recorder.startedAt) / 1000);
  const label = $('#rectime');
  if (label) label.textContent = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  if (seconds >= 120 && recorder.media) recorder.media.stop();
}

async function finishRecording(media, stream) {
  stream.getTracks().forEach(track => track.stop());
  clearInterval(recorder.timer);
  showRecordingBar(false);
  recorder.media = null;
  if (recorder.cancelled) return;
  if (Date.now() - recorder.startedAt < 600) {
    toast('Hold on a little longer to record');
    return;
  }
  const mime = media.mimeType || 'audio/webm';
  try {
    await sendMedia(new Blob(recorder.chunks, { type: mime }), mime.split(';')[0]);
  } catch (error) {
    toast(error.message);
  }
}

async function startRecording() {
  if (!navigator.mediaDevices || !window.MediaRecorder) {
    toast('Voice messages are not supported in this browser');
    return;
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    toast('Please allow microphone access to record a voice message');
    return;
  }
  // browsers support different audio formats
  const mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find(type => MediaRecorder.isTypeSupported(type));
  const media = new MediaRecorder(stream, mimeType ? { mimeType } : {});
  recorder.media = media;
  recorder.chunks = [];
  recorder.cancelled = false;
  media.ondataavailable = event => {
    if (event.data.size) recorder.chunks.push(event.data);
  };
  media.onstop = () => finishRecording(media, stream);
  media.start();
  recorder.startedAt = Date.now();
  showRecordingBar(true);
  recorder.timer = setInterval(updateRecordingTime, 250);
}

/* ---------- pictures and QR codes ---------- */
function drawScaled(image, max, fillWhite) {
  const scale = Math.min(1, max / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(image.width * scale);
  canvas.height = Math.round(image.height * scale);
  const context = canvas.getContext('2d');
  if (fillWhite) {
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const failed = () => reject(new Error('Could not read that image'));
    reader.onerror = failed;
    reader.onload = () => {
      const image = new Image();
      image.onerror = failed;
      image.onload = () => resolve(image);
      image.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

async function resizeToBlob(file, max = 1280) {
  const canvas = drawScaled(await loadImage(file), max, false);
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Could not process image')), 'image/jpeg', .82);
  });
}

// passes a smaller JPEG data URL to the callback; admin.js uses this too
function readImage(file, callback, max = 500, onError) {
  loadImage(file).then(
    image => callback(drawScaled(image, max, true).toDataURL('image/jpeg', .78)),   // JPEG has no transparency
    error => {
      if (onError) onError(error);
      else console.warn(error.message);
    });
}

// reads the QR in an uploaded screenshot or photo, entirely in the browser
async function decodeQrImage(file) {
  await loadScript('js/vendor/jsqr.js');
  const bitmap = await createImageBitmap(file);
  // jsQR can miss a code at one size and find it at another
  for (const maxWidth of [1000, 640, 420, 1600]) {
    const scale = Math.min(1, maxWidth / bitmap.width);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const context = canvas.getContext('2d');
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    const result = jsQR(pixels.data, pixels.width, pixels.height);
    if (result?.data) return result.data;
  }
  return null;
}

async function uploadQr(file) {
  if (!file) return;
  try {
    const payload = await decodeQrImage(file);
    if (!payload) throw new Error('Could not read a QR code from that picture. Try a clearer, uncropped screenshot of your DuitNow QR.');
    await api('shop/qr', 'POST', { payload });
    await refresh();
    toast('QR saved – buyers will now pay to this QR');
    rerender();
  } catch (error) {
    toast(error.message || 'Could not save the QR');
  }
}

// reads one field of the EMV QR text, where each field is a 2-digit tag, 2-digit length, then the value
function emvField(payload, wanted) {
  let i = 0;
  while (i + 4 <= payload.length) {
    const tag = payload.slice(i, i + 2);
    const length = parseInt(payload.slice(i + 2, i + 4), 10);
    if (!(length >= 0)) return '';
    if (tag === wanted) return payload.slice(i + 4, i + 4 + length);
    i += 4 + length;
  }
  return '';
}

/* ---------- Seller Centre ---------- */
// % change of the last 7 days against the 7 before; null when there is nothing to compare with
function weekChange(orders, valueOf) {
  const week = 7 * 864e5, now = Date.now();
  let current = 0, previous = 0;
  for (const order of orders) {
    const age = now - new Date(order.created).getTime();
    if (age >= 0 && age < week) current += valueOf(order);
    else if (age >= week && age < 2 * week) previous += valueOf(order);
  }
  return previous > 0 ? Math.round((current - previous) / previous * 100) : null;
}

function trendBadge(change) {
  if (change === null) return '';
  let direction = '', arrow = '→';
  if (change > 0) {
    direction = 'up';
    arrow = '↗';
  } else if (change < 0) {
    direction = 'down';
    arrow = '↘';
  }
  return `<span class="kpi-trend ${direction}">${arrow} ${Math.abs(change)}% <small>vs previous 7 days</small></span>`;
}

function statCard(title, value, icon, change = null) {
  return `<div class="kpi"><div class="kpi-top"><span class="kpi-title">${title}</span><span class="kpi-icon"><svg viewBox="0 0 24 24" aria-hidden="true">${STAT_ICONS[icon]}</svg></span></div><b>${value}</b>${trendBadge(change)}</div>`;
}

function shopSettingsCard(s) {
  return `<div class="card"><div class="section-title">Shop settings</div><form data-form="shopinfo" class="form"><div class="two-c"><div><label>Shop name</label><input name="name" value="${esc(s.name)}" required></div><div><label>City</label><input name="city" value="${esc(s.city)}" required></div></div><div><label>Shop photo</label><div class="row" style="align-items:center;gap:12px"><div id="shopphotoprev">${avatar(s, 'big')}</div><div><input type="file" id="shopphoto" accept="image/*"><div class="small muted" style="margin:4px 0">Shown on your shop page, product pages and the Shops list.</div><button type="button" class="btn sm outline" data-act="rmshopphoto">Remove photo</button></div></div></div><div><label>About</label><textarea name="about" rows="2">${esc(s.about)}</textarea></div><div><button class="btn primary">Save settings</button></div></form></div>`;
}

function qrCard() {
  const merchant = DB.shopQr ? emvField(DB.shopQr, '59') : '';
  const status = DB.shopQr
    ? `<div class="okbox">✅ QR saved${merchant ? ` – merchant: <b>${esc(merchant)}</b>` : ''}</div>`
    : `<div class="warnbox">⚠️ No QR uploaded yet – buyers currently see a <b>demo QR that cannot be paid</b>. Upload yours to accept QR payments.</div>`;
  return `<div class="card"><div class="section-title">DuitNow QR payments</div>
      <p class="small muted" style="margin-top:0">Upload a screenshot or photo of <b>your own DuitNow QR</b> (from your banking or e-wallet app). For every order, buyers see your QR with the <b>exact amount already filled in</b> and a <b>different reference each time</b>. After they pay, you confirm it in the <b>Orders</b> tab once the money shows in your account.</p>
      ${status}
      <div class="row wrap" style="margin-top:10px"><input type="file" id="qrfile" accept="image/*" style="max-width:340px">${DB.shopQr ? '<button class="btn sm danger" data-act="qrremove">Remove QR</button>' : ''}</div></div>`;
}

function dashboardTab(s, orders, products) {
  const sales = orders.filter(o => o.status !== 'cancelled');
  const revenue = sales.reduce((sum, o) => sum + o.total, 0);
  const stats = [
    statCard('Revenue', money(revenue), 'money', weekChange(sales, o => o.total)),
    statCard('Total orders', orders.length, 'bag', weekChange(orders, () => 1)),
    statCard('To ship', orders.filter(o => o.status === 'toship').length, 'truck'),
    statCard('Products', products.length, 'box')
  ].join('');
  const lowStock = products.filter(p => p.stock < 10).map(p => `<div>${p.emoji} ${esc(p.name)} – <b>${p.stock}</b> left</div>`).join('');

  return `<div class="kpis">${stats}</div>
    ${shopSettingsCard(s)}
    ${qrCard()}
    <div class="card"><div class="section-title">Low stock</div>${lowStock || '<span class="muted">All stocked up 👍</span>'}</div>`;
}

function productsTab(products) {
  const rows = products.map(p => `<tr><td><div class="item">${thumb(p)}<div>${esc(p.name)}<div class="small muted">${DB.categories.find(c => c.id === p.cat)?.name}</div></div></div></td><td>${money(minPrice(p))}${p.options.length > 1 ? '+' : ''}</td><td>${p.stock}</td><td>${p.sold}</td><td><button class="btn sm" data-act="editprod" data-id="${p.id}">Edit</button> <button class="btn sm danger" data-act="delprod" data-id="${p.id}">Delete</button></td></tr>`).join('');
  return `<div class="card"><div class="row" style="justify-content:space-between;margin-bottom:10px"><div class="section-title" style="margin:0">Products (${products.length})</div><button class="btn primary" data-act="editprod" data-id="">+ Add product</button></div><div class="overflow"><table class="dtable"><tr><th>Product</th><th>Price</th><th>Stock</th><th>Sold</th><th></th></tr>
    ${rows}</table></div></div>`;
}

views.seller = query => {
  const user = me();
  if (!user) return needLogin('#/seller');
  if (user.role !== 'seller') return `<div class="card authbox" style="max-width:520px"><h2>🏪 Open your shop</h2><p class="muted">Sell your cakes to customers on CakeSell. It&rsquo;s free to open and goes live straight away.</p>${openShopForm()}</div>`;

  const s = shop(user.shopId);
  const tab = query.tab || 'dashboard';
  const orders = DB.orders.filter(o => o.shopId === s.id).sort((a, b) => b.created - a.created);
  const products = DB.products.filter(p => p.shopId === s.id);
  const unread = unreadFor('seller');
  const tabs = [
    ['dashboard', 'Dashboard'],
    ['products', 'Products'],
    ['orders', `Orders${orders.some(o => o.status === 'verifying') ? ' ⚠️' : ''}`],
    ['messages', `Messages${unread ? ` (${unread})` : ''}`]
  ].map(([key, label]) => `<a class="${tab === key ? 'on' : ''}" href="#/seller?tab=${key}">${label}</a>`).join('');

  let body = '';
  if (tab === 'dashboard') body = dashboardTab(s, orders, products);
  else if (tab === 'products') body = productsTab(products);
  else if (tab === 'messages') body = sellerMessages(s, query);
  else if (tab === 'orders') body = orders.length ? orders.map(o => orderCard(o, 'seller')).join('') : emptyBox('📦', 'No orders yet');

  return `<h2 style="margin-top:0;font-family:var(--serif)">${s.img ? '' : esc(s.emoji) + ' '}Seller Centre – ${esc(s.name)} <a class="btn sm outline" href="#/shop/${s.id}" style="vertical-align:middle">View my shop</a></h2><div class="tabs">${tabs}</div>${body}`;
};

function sizeBoxes(prices) {
  return SIZES.map((size, i) => {
    const on = size in prices;
    return `<div class="sizebox">
        <button type="button" class="opt ${on ? 'on' : ''}" data-act="togglesize" data-k="${i}" aria-pressed="${on}">${size}</button>
        <input type="number" name="price_${i}" min="0.01" step="0.01" placeholder="Price (RM)" ${on ? 'required' : 'disabled'} value="${on ? prices[size] : ''}"></div>`;
  }).join('');
}

const productPreview = src => `<img src="${esc(src)}" alt="" style="height:90px;border-radius:4px">`;

function productModal(id) {
  const p = id ? prod(id) : { name: '', cat: 'cake', stock: 10, desc: '', options: [], img: '' };
  const prices = Object.fromEntries(p.options.map(o => [o.label, o.price]));
  const isCake = p.cat === 'cake';
  const singlePrice = !isCake && p.options[0] ? p.options[0].price : '';

  modal(`<h3>${id ? 'Edit' : 'Add'} product</h3><form data-form="product" data-id="${id || ''}" class="form">
    <div><label>Product name</label><input name="name" required maxlength="100" value="${esc(p.name)}"></div>
    <div><label>Category</label><select name="cat">${DB.categories.map(c => `<option value="${c.id}" ${c.id === p.cat ? 'selected' : ''}>${c.name}</option>`).join('')}</select></div>
    <div id="priceOnly" ${isCake ? 'hidden' : ''}><label>Price (RM)</label>
      <input type="number" name="price_one" min="0.01" step="0.01" placeholder="Price (RM)" ${isCake ? 'disabled' : 'required'} value="${singlePrice}"></div>
    <div id="sizeOnly" ${isCake ? '' : 'hidden'}><label>Sizes &amp; prices – tap to choose one or both</label>
      <div class="sizepick">${sizeBoxes(prices)}</div>
      <div class="small muted" style="margin-top:6px">Buyers will only see the sizes you select.</div></div>
    <div><label>Picture ${id ? '(choose a new file to replace)' : ''}</label><input type="file" accept="image/*" id="pimgfile" ${id ? '' : 'required'}>
      <div id="pimgprev" style="margin-top:8px">${p.img ? productPreview(p.img) : ''}</div></div>
    <div class="two-c"><div><label>Stock</label><input name="stock" type="number" min="0" required value="${p.stock}"></div><div></div></div>
    <div><label>Description</label><textarea name="desc" rows="3" required maxlength="2000">${esc(p.desc)}</textarea></div>
    <div class="row" style="justify-content:flex-end"><button type="button" class="btn" data-act="closeModal">Cancel</button><button class="btn primary">Save</button></div></form>`);

  productImage = p.img || '';
  $('#pimgfile').onchange = event => {
    const file = event.target.files[0];
    if (!file) return;
    readImage(file, dataUrl => {
      productImage = dataUrl;
      $('#pimgprev').innerHTML = productPreview(dataUrl);
    });
  };
}

function reviewModal(orderId) {
  const order = findOrder(orderId);
  const toReview = order.items.filter(i => !(order.reviewed || {})[i.pid]);
  const ratingOptions = [5, 4, 3, 2, 1].map(n => `<option value="${n}">${'★'.repeat(n)} (${n})</option>`).join('');
  const fields = toReview.map(i => `<div><b>${esc(i.name)}</b><div class="row" style="margin:6px 0"><select name="r_${i.pid}" style="width:auto">${ratingOptions}</select></div><textarea name="t_${i.pid}" rows="2" placeholder="Share your experience"></textarea></div>`).join('');
  modal(`<h3>Rate products</h3><form data-form="review" data-id="${orderId}" class="form">${fields}
      <div class="row" style="justify-content:flex-end"><button type="button" class="btn" data-act="closeModal">Cancel</button><button class="btn primary">Submit</button></div></form>`);
}

/* ---------- admin (screens live in admin.js) ---------- */
const admin = window.CakeAdmin({ api, esc, modal, closeModal, toast, refresh, rerender, readImage });
views.admin = query => DB.isAdmin ? admin.view(query) : views.notfound();

/* ---------- router ---------- */
function renderPage(page, param, query) {
  if (!page) return views.home();
  if (page === 'product') return views.product(param);
  if (page === 'pay') return views.pay(param);
  if (page === 'shop') return views.shop(param, query);
  if (views[page]) return views[page](query);
  return views.notfound();
}

function navKey(page, query) {
  if (page === 'search') return query.cat ? 'cat:' + query.cat : 'search';
  if (page === 'shop') return 'shops';
  return page || 'home';
}

function playEnterAnimation() {
  const app = $('#app');
  app.classList.remove('enter');
  void app.offsetWidth;   // forces a reflow so the animation restarts
  app.classList.add('enter');
}

function route() {
  const [path, queryText] = (location.hash.slice(1) || '/').split('?');
  const query = Object.fromEntries(new URLSearchParams(queryText || ''));
  const [page, param] = path.split('/').filter(Boolean);
  if (page !== 'admin') admin.reset();

  const html = renderPage(page, param, query);
  if (html) $('#app').innerHTML = html;   // empty means the page redirected somewhere else
  if (page === 'pay') initPay(param);
  if (shownHash !== location.hash) {
    shownHash = location.hash;
    playEnterAnimation();
  }

  if (page === 'search') {
    $('#searchInput').value = query.q || '';
    if (query.q) $('#searchBar').hidden = false;
  }
  $('#mainnav').classList.remove('open');
  $('#userDrop').hidden = true;
  const active = navKey(page, query);
  document.querySelectorAll('#mainnav a').forEach(link => link.classList.toggle('on', link.dataset.h === active));
  $('#pagenav').hidden = !page;   // Back / Home bar on every page except the home page
  updateBadges();
  window.scrollTo(0, 0);

  if (!onChatPage()) return;
  const thread = $('#msgthread');
  if (thread) thread.scrollTop = thread.scrollHeight;
  markRead();
}

function rerender() {
  const y = scrollY;
  route();
  scrollTo(0, y);
}

/* ---------- click actions (data-act="...") ---------- */
function swallow(event) {
  event.preventDefault();
  event.stopPropagation();
}

function changeDrawerQty(button) {
  const item = findCartItem(button.dataset.k);
  if (!item) return;
  item.qty += Number(button.dataset.d);
  const { stock } = prod(item.pid);
  if (item.qty <= 0) {
    DB.cart = DB.cart.filter(c => c !== item);
  } else if (item.qty > stock) {
    item.qty = stock;
    toast(`Only ${stock} in stock`);
  }
  save();
  updateBadges();
  renderDrawer();
  if (/^#\/cart/.test(location.hash)) rerender();
}

function setCartQty(key, qty) {
  const item = findCartItem(key);
  item.qty = Math.max(1, Math.min(prod(item.pid).stock, qty));
  save();
  rerender();
}

function toggleSize(button) {
  const input = button.parentElement.querySelector('input');
  const on = !button.classList.contains('on');
  button.classList.toggle('on', on);
  button.setAttribute('aria-pressed', on);
  input.disabled = !on;
  input.required = on;
  if (on) input.focus();
  else input.value = '';
}

function toggleWishlist(id) {
  const index = DB.wishlist.indexOf(id);
  if (index < 0) {
    DB.wishlist.push(id);
    toast('Added to wishlist ♥');
  } else {
    DB.wishlist.splice(index, 1);
    toast('Removed from wishlist');
  }
  save();
  rerender();
}

async function logout() {
  await api('logout', 'POST');
  Object.assign(DB, { me: null, orders: [], messages: [], cart: [], wishlist: [], voucher: '', next: '' });
  save();
  toast('Logged out');
  nav('#/');
  await refresh();
  route();
}

function buyNow(id) {
  productPage.qty = Number($('#pdQty').value) || 1;
  DB.cart.forEach(c => { c.sel = false; });
  if (!addToCart(id, productPage.qty, productPage.opt)) return;
  DB.cart.forEach(c => { c.sel = c.pid === id && c.opt === productPage.opt; });
  save();
  nav('#/checkout');
}

function applyVoucherCode() {
  keepCheckoutFields();
  const code = $('#vcode').value.trim().toUpperCase();
  const found = DB.vouchers.some(v => v.code === code);
  if (code && !found) toast('Voucher not found');
  DB.voucher = found ? code : '';
  save();
  rerender();
}

function applyPriceFilter() {
  const form = $('[data-form=pricefilter]');
  const query = { ...hashQuery(), min: form.min.value, max: form.max.value };
  const filled = Object.entries(query).filter(([, value]) => value);
  nav('#/search?' + new URLSearchParams(filled));
}

function fillDemoCard() {
  $('#cc-name').value = 'DEMO BUYER';
  $('#cc-number').value = '4242 4242 4242 4242';
  $('#cc-exp').value = '12/34';
  $('#cc-cvv').value = '123';
  keepCheckoutFields();
}

async function demoPay(id, result) {
  const response = await api(`orders/${id}/demo-pay`, 'POST', { result });
  await refresh();
  if (!response.paid) {
    toast('The bank rejected the payment (demo). You can try again or cancel.');
    rerender();
    return;
  }
  const [next] = otherUnpaidOrders(id);
  toast(next ? 'Payment approved (demo) – now the next shop 🎉' : 'Payment approved (demo) 🎉');
  nav(next ? '#/pay/' + next.id : '#/orders?tab=toship');
}

async function claimPaid(id) {
  await api(`orders/${id}/claim-paid`, 'POST');
  await refresh();
  const [next] = otherUnpaidOrders(id);
  toast(next ? 'Thanks! Now pay the next shop.' : 'Thanks! The shop will confirm your payment shortly.');
  if (next) nav('#/pay/' + next.id);
  else rerender();
}

// most order buttons do the same three things: call the API, reload, show a message
async function updateAndRedraw(path, body, message) {
  await api(path, 'POST', body);
  await refresh();
  toast(message);
  rerender();
}

function rebuy(id) {
  DB.cart.forEach(c => { c.sel = false; });
  let added = 0;
  for (const item of findOrder(id).items) {
    if (prod(item.pid) && addToCart(item.pid, item.qty, item.opt)) added++;
  }
  if (added) nav('#/cart');
}

const clickActions = {
  closeModalBg: (el, event) => { if (event.target === el) closeModal(); },
  closeModal: () => closeModal(),
  togglenav: () => $('#mainnav').classList.toggle('open'),
  togglesearch: () => {
    const bar = $('#searchBar');
    bar.hidden = !bar.hidden;
    if (!bar.hidden) $('#searchInput').focus();
  },
  usermenu: (el, event) => {
    swallow(event);
    $('#userDrop').hidden = !$('#userDrop').hidden;
  },
  back: () => {
    if (history.length > 1) history.back();
    else nav('#/');
  },
  logout: () => logout(),
  fill: (el, event) => {
    swallow(event);
    $('[name=email]').value = el.dataset.e;
    $('[name=password]').value = el.dataset.p;
  },

  opencart: () => renderDrawer(),
  closedrawer: () => closeDrawer(),
  closedrawerbg: (el, event) => { if (event.target === el) closeDrawer(); },
  dqty: el => changeDrawerQty(el),
  dcheckout: () => {
    DB.cart.forEach(c => { c.sel = true; });
    save();
    closeDrawer();
    nav('#/checkout');
  },

  wish: (el, event) => {
    swallow(event);
    toggleWishlist(el.dataset.id);
  },
  quickadd: (el, event) => {
    swallow(event);
    const p = prod(el.dataset.id);
    if (p.options.length > 1) nav('#/product/' + p.id);
    else if (addToCart(p.id, 1, p.options[0].label)) renderDrawer();
  },
  opt: el => {
    productPage.opt = el.dataset.v;
    rerender();
  },
  pdqty: el => {
    const qty = (Number($('#pdQty').value) || 1) + Number(el.dataset.d);
    productPage.qty = Math.max(1, Math.min(prod(productPage.id).stock, qty));
    rerender();
  },
  addcart: el => {
    productPage.qty = Number($('#pdQty').value) || 1;
    if (addToCart(el.dataset.id, productPage.qty, productPage.opt)) toast('Added to cart 🛒');
  },
  buynow: el => buyNow(el.dataset.id),

  selall: () => {
    const checkAll = !cartItems().every(i => i.sel);
    DB.cart.forEach(c => { c.sel = checkAll; });
    save();
    rerender();
  },
  selshop: el => {
    DB.cart.forEach(c => {
      if (prod(c.pid)?.shopId === el.dataset.id) c.sel = el.checked;
    });
    save();
    rerender();
  },
  selitem: el => {
    findCartItem(el.dataset.k).sel = el.checked;
    save();
    rerender();
  },
  cqty: el => setCartQty(el.dataset.k, findCartItem(el.dataset.k).qty + Number(el.dataset.d)),
  cdel: el => {
    DB.cart = DB.cart.filter(c => cartKey(c) !== el.dataset.k);
    save();
    rerender();
  },
  cdelsel: () => {
    DB.cart = DB.cart.filter(c => !c.sel);
    save();
    rerender();
  },
  voucher: el => {
    DB.voucher = DB.voucher === el.dataset.c ? '' : el.dataset.c;
    save();
    rerender();
  },
  tocheckout: () => nav('#/checkout'),
  applyv: () => applyVoucherCode(),
  applyPrice: () => applyPriceFilter(),
  democard: () => fillDemoCard(),

  gopay: el => nav('#/pay/' + el.dataset.id),
  paynow: async el => {
    const { payUrl } = await api(`orders/${el.dataset.id}/pay`, 'POST');
    location.href = payUrl;
  },
  demopay: el => demoPay(el.dataset.id, el.dataset.r),
  claimpaid: el => claimPaid(el.dataset.id),
  payconfirm: el => {
    const message = el.dataset.a === 'confirm' ? 'Payment confirmed – order moved to To Ship' : 'Marked as not received – the buyer can pay again';
    return updateAndRedraw(`orders/${el.dataset.id}/payment`, { action: el.dataset.a }, message);
  },
  cancel: async el => {
    if (!confirm('Cancel this order?')) return;
    await updateAndRedraw(`orders/${el.dataset.id}/status`, { status: 'cancelled' }, 'Order cancelled');
  },
  received: el => updateAndRedraw(`orders/${el.dataset.id}/status`, { status: 'completed' }, 'Thanks! Rate your cake 🌟'),
  sstatus: el => updateAndRedraw(`orders/${el.dataset.id}/status`, { status: el.dataset.s }, 'Order updated'),
  rebuy: el => rebuy(el.dataset.id),
  review: el => reviewModal(el.dataset.id),

  togglesize: el => toggleSize(el),
  editprod: el => productModal(el.dataset.id),
  delprod: async el => {
    if (!confirm('Delete this product?')) return;
    await api('products/' + el.dataset.id, 'DELETE');
    await refresh();
    rerender();
  },
  qrremove: async () => {
    if (!confirm('Remove your payment QR? Buyers will then see a demo QR that cannot be paid.')) return;
    await updateAndRedraw('shop/qr', { payload: '' }, 'QR removed');
  },
  rmshopphoto: () => {
    newShopPhoto = '';
    $('#shopphotoprev').innerHTML = avatar({ emoji: '🧁', img: '' }, 'big');
    if ($('#shopphoto')) $('#shopphoto').value = '';
    toast('Photo removed – press Save settings');
  },

  attach: () => $('#chatfile').click(),
  rec: () => startRecording(),
  recstop: () => recorder.media?.stop(),
  reccancel: () => {
    recorder.cancelled = true;
    recorder.media?.stop();
  }
};

document.addEventListener('click', async event => {
  if (!event.target.closest('.usermenu')) $('#userDrop').hidden = true;
  const el = event.target.closest('[data-act]');
  if (!el) return;
  const { act } = el.dataset;
  try {
    if (act.startsWith('adm-')) await admin.click(act, el);
    else await clickActions[act]?.(el, event);
  } catch (error) {
    toast(error.message || 'Something went wrong');
  }
});

/* ---------- keyboard, typing and change events ---------- */
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  closeDrawer();
  closeModal();
  $('#userDrop').hidden = true;
});

// formats the demo card fields as the buyer types
document.addEventListener('input', event => {
  const input = event.target;
  const digits = max => input.value.replace(/\D/g, '').slice(0, max);
  if (input.id === 'cc-number') input.value = digits(16).replace(/(.{4})/g, '$1 ').trim();
  if (input.id === 'cc-cvv') input.value = digits(3);
  if (input.id === 'cc-exp') {
    const value = digits(4);
    input.value = value.length > 2 ? value.slice(0, 2) + '/' + value.slice(2) : value;
  }
});

function showPriceFields(category) {
  const isCake = category === 'cake';
  $('#sizeOnly').hidden = !isCake;
  $('#priceOnly').hidden = isCake;
  const singlePrice = $('#priceOnly').querySelector('input');
  singlePrice.disabled = isCake;
  singlePrice.required = !isCake;
  $('#sizeOnly').querySelectorAll('.sizebox').forEach(box => {
    const on = box.querySelector('.opt').classList.contains('on');
    const input = box.querySelector('input');
    input.disabled = !isCake || !on;
    input.required = isCake && on;
  });
}

function showShopFields(isSeller) {
  const box = $('#shopFields');
  box.hidden = !isSeller;
  box.querySelectorAll('input').forEach(input => {
    input.required = isSeller;
    if (!isSeller) input.value = '';
  });
}

function previewShopPhoto(file) {
  readImage(file, dataUrl => {
    newShopPhoto = dataUrl;
    $('#shopphotoprev').innerHTML = `<div class="avatar big"><img src="${dataUrl}" alt=""></div>`;
  });
}

const changeActions = {
  ship: input => {
    keepCheckoutFields();
    checkout.ship = input.value;
    rerender();
  },
  pay: input => {
    keepCheckoutFields();
    checkout.pay = input.value;
    if (input.value !== 'card') checkout.card = {};
    rerender();
  },
  bank: () => {
    keepCheckoutFields();
    rerender();
  },
  role: input => showShopFields(input.value === 'seller'),
  cqty: input => setCartQty(input.dataset.k, parseInt(input.value) || 1)
};

document.addEventListener('change', event => {
  const input = event.target;
  const { chg, sel } = input.dataset;
  if (chg) {
    changeActions[chg]?.(input);   // admin.js listens for its own data-chg values
    return;
  }
  if (input.name === 'cat' && $('#sizeOnly')) showPriceFields(input.value);
  if (input.id === 'pdQty') productPage.qty = Math.max(1, Math.min(prod(productPage.id).stock, parseInt(input.value) || 1));
  if (input.id === 'shopphoto' && input.files[0]) previewShopPhoto(input.files[0]);
  if (sel === 'sortprice' && input.value) nav('#/search?' + new URLSearchParams({ ...hashQuery(), sort: input.value }));

  // file inputs are cleared so the same file can be picked again
  if (input.id === 'qrfile') {
    const file = input.files[0];
    input.value = '';
    uploadQr(file);
  }
  if (input.id === 'chatfile' && input.files[0]) {
    const file = input.files[0];
    input.value = '';
    sendChatFile(file);
  }
});

/* ---------- form submits (data-form="...") ---------- */
function goAfterLogin(fallback) {
  const next = DB.next;
  DB.next = '';
  save();
  nav(next || fallback);
  route();
}

function productOptions(data) {
  if (data.cat !== 'cake') {
    const price = Number(data.price_one);
    return price > 0 ? [{ label: 'Standard', price }] : [];
  }
  // a disabled size has no price_ field, which makes its price NaN
  return SIZES.map((label, i) => ({ label, price: Number(data['price_' + i]) })).filter(o => o.price > 0);
}

const submitActions = {
  login: async data => {
    await api('login', 'POST', { email: data.email, password: data.password });
    await refresh();
    toast('Welcome back, ' + DB.me.name);
    goAfterLogin(DB.me.role === 'seller' ? '#/seller' : '#/');
  },
  register: async data => {
    await api('register', 'POST', data);
    await refresh();
    toast('Account created!');
    goAfterLogin(data.role === 'seller' ? '#/seller' : '#/');
  },
  openshop: async data => {
    await api('seller/open', 'POST', { name: data.shopName, city: data.city });
    await refresh();
    toast('Your shop is open! 🎉 Add your first product.');
    nav('#/seller?tab=products');
  },
  profile: async data => {
    await api('profile', 'POST', data);
    await refresh();
    toast('Profile saved');
    updateBadges();
  },
  placeorder: data => placeOrder(data),
  review: async (data, form) => {
    const order = findOrder(form.dataset.id);
    const reviews = order.items
      .filter(i => data['r_' + i.pid])
      .map(i => ({ pid: i.pid, rating: Number(data['r_' + i.pid]), text: data['t_' + i.pid] || '' }));
    await api('reviews', 'POST', { orderId: order.id, reviews });
    await refresh();
    closeModal();
    toast('Thanks for your review!');
    rerender();
  },
  sendmsg: async (data, form) => {
    const textbox = form.elements.body;
    const text = textbox.value.trim();
    if (!text) return;
    await api('messages', 'POST', { shopId: form.dataset.shop, buyerId: form.dataset.buyer, body: text, pid: data.pid || undefined });
    textbox.value = '';
    await showSentMessage();
  },
  shopinfo: async data => {
    const body = { ...data };
    if (newShopPhoto !== undefined) body.photo = newShopPhoto;
    await api('shop', 'POST', body);
    newShopPhoto = undefined;
    await refresh();
    toast('Shop settings saved');
  },
  product: async (data, form) => {
    const options = productOptions(data);
    if (!options.length) {
      toast(data.cat === 'cake' ? 'Choose at least one size (6 inch or 8 inch) and enter its price' : 'Enter the price');
      return;
    }
    if (!productImage) {
      toast('Please upload a picture of the product');
      return;
    }
    await api('products', 'POST', {
      id: form.dataset.id || undefined, name: data.name, cat: data.cat, options, stock: data.stock, desc: data.desc, img: productImage
    });
    await refresh();
    closeModal();
    toast('Product saved');
    rerender();
  }
};

document.addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.target;
  if (form.id === 'searchForm') {
    nav('#/search?' + new URLSearchParams({ q: $('#searchInput').value.trim() }));
    return;
  }
  const name = form.dataset.form;
  const data = Object.fromEntries(new FormData(form));
  const button = form.querySelector('button:not([type=button])');
  if (button) button.disabled = true;   // stops a double click sending the form twice

  try {
    if (name?.startsWith('adm-')) await admin.submit(name, form);
    else await submitActions[name]?.(data, form);
  } catch (error) {
    toast(error.message || 'Something went wrong');
    // stock or vouchers may have changed, which is often why it failed
    await refresh().catch(refreshError => console.warn('Could not reload', refreshError));
    if (name === 'placeorder') {
      keepCheckoutFields();
      rerender();
    }
  } finally {
    if (button) button.disabled = false;
  }
});

/* ---------- start up ---------- */
window.addEventListener('hashchange', async () => {
  route();
  const hash = location.hash;
  // always show fresh shared data on these pages
  const showsSharedData = /^#\/(orders|messages)/.test(hash) || /^#\/seller\?tab=(orders|products|messages)/.test(hash);
  if (!showsSharedData) return;
  try {
    await refresh();
  } catch (error) {
    console.warn('Could not reload', error);
    return;
  }
  if (location.hash === hash) rerender();
});

// keeps new orders, stock and messages up to date while the page is open
async function sync() {
  if (document.hidden) return;
  try {
    await refresh();
  } catch (error) {
    console.warn('Could not reload', error);
    return;
  }
  updateBadges();
  if (/^#\/orders/.test(location.hash) || /^#\/seller\?tab=orders/.test(location.hash)) {
    rerender();
  } else if (onChatPage()) {
    refreshThread();
    markRead();
  }
}

async function handlePaymentReturn() {
  const params = new URLSearchParams(location.search);
  const sessionId = params.get('session_id');
  if (!sessionId) {
    if (params.get('payment') !== 'cancelled') return;
    history.replaceState(null, '', location.pathname + '#/orders?tab=pending');
    toast('Payment not completed. You can pay or cancel from My Orders.');
    return;
  }
  history.replaceState(null, '', location.pathname + '#/orders?tab=toship');
  try {
    const result = await api('orders/confirm-payment', 'POST', { sessionId });
    await refresh();
    toast(result.paid ? 'Payment received – thank you! 🎉' : 'Payment is being confirmed – we will update your order shortly.');
  } catch (error) {
    toast(error.message);
  }
}

async function start() {
  loadLocal();
  try {
    await refresh();
  } catch (error) {
    toast('Cannot reach the server – ' + error.message);
  }
  await handlePaymentReturn();
  route();
  setInterval(sync, 20000);
  document.addEventListener('visibilitychange', sync);
}

start();
})();
