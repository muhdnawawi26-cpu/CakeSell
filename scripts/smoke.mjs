// End-to-end check against a local `wrangler dev` (needs .dev.vars with ADMIN_EMAIL=owner@example.test).
// Use a throwaway database: it creates accounts, a shop, a product and orders.
const BASE = 'http://localhost:8787/api/';
const IMG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAA//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AN//Z';
let failed = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + extra}`); if (!ok) failed++; };

function client() {
  let cookie = '';
  return async (path, method = 'GET', body) => {
    const r = await fetch(BASE + path, { method, headers: { Cookie: cookie, ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }) }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const type = r.headers.get('content-type') || '';
    return { status: r.status, type, data: type.includes('json') ? await r.json() : null };
  };
}
async function account(email, name) {
  const c = client(), password = 'smoke-pass-1';
  const r = await c('register', 'POST', { name, email, password });
  if (r.status !== 200) await c('login', 'POST', { email, password });
  return c;
}

const anon = client();
const owner = await account('owner@example.test', 'Owner');
const user = await account('buyer@example.test', 'Buyer');
const baker = await account('baker@example.test', 'Baker');

check('admin data 401 logged out', (await anon('admin/data')).status === 401);
check('admin data 403 normal user', (await user('admin/data')).status === 403);
check('admin write 403 normal user', (await user('admin/vouchers', 'POST', { isNew: true, code: 'HACK', type: 'fixed', value: 99, active: true })).status === 403);
check('admin data 200 owner', (await owner('admin/data')).status === 200);
check('isAdmin only for owner', (await owner('bootstrap')).data.isAdmin === true && (await user('bootstrap')).data.isAdmin === false && (await anon('bootstrap')).data.isAdmin === false);

const mine = async () => (await owner('admin/data')).data.banners.filter(b => b.title.startsWith('Smoke '));
const shown = async () => (await anon('bootstrap')).data.banners.filter(b => b.title.startsWith('Smoke ')).map(b => b.title).join();
for (const x of await mine()) await owner('admin/banners/' + x.id, 'DELETE');
for (const title of ['Smoke A', 'Smoke B']) check(`add ${title}`, (await owner('admin/banners', 'POST', { title, link: '#/shops', active: true, img: IMG })).status === 200);
const [a, b] = await mine();
await owner(`admin/banners/${b.id}/move`, 'POST', { dir: 'up' });
check('move up reorders the home page', (await shown()) === 'Smoke B,Smoke A', await shown());
check('edit without new picture', (await owner('admin/banners', 'POST', { id: a.id, title: 'Smoke A', link: '', active: false })).status === 200);
check('switched-off banner is hidden', (await shown()) === 'Smoke B', await shown());
const pic = await anon(b.img.replace('/api/', ''));
check('banner image served', pic.status === 200 && pic.type === 'image/jpeg', `${pic.status} ${pic.type}`);
check('javascript: link rejected', (await owner('admin/banners', 'POST', { title: 'Smoke X', link: 'javascript:alert(1)', active: true, img: IMG })).status === 400);
for (const x of await mine()) await owner('admin/banners/' + x.id, 'DELETE');
check('banners deleted', (await mine()).length === 0);

const voucher = { isNew: true, code: 'SMOKE5', type: 'fixed', value: 5, min: 20, max: '', expires: '', active: true };
const codes = async () => (await anon('bootstrap')).data.vouchers.map(v => v.code);
await owner('admin/vouchers/SMOKE5', 'DELETE');
check('create voucher', (await owner('admin/vouchers', 'POST', voucher)).status === 200);
check('voucher offered to buyers', (await codes()).includes('SMOKE5'));
check('duplicate code 409', (await owner('admin/vouchers', 'POST', voucher)).status === 409);

// checkout with a real product
if (!(await baker('bootstrap')).data.me.shopId) await baker('seller/open', 'POST', { name: 'Smoke Bakery', city: 'Ipoh' });
const shopId = (await baker('bootstrap')).data.me.shopId;
await baker('products', 'POST', { name: 'Smoke Cookie', cat: 'cookies', options: [{ label: 'Standard', price: 25 }], stock: 20, desc: 'test', img: IMG });
const item = (await anon('bootstrap')).data.products.find(p => p.shopId === shopId);
const order = (code, qty = 1) => user('orders', 'POST', { items: [{ pid: item.id, opt: 'Standard', qty }], ship: 'standard', pay: 'cod', voucher: code, name: 'Buyer', phone: '0123456789', address: '1 Jalan Test', date: '2099-01-01', slot: '10am', msg: '', note: '' });
const stock = async () => (await anon('bootstrap')).data.products.find(p => p.id === item.id).stock;

const good = await order('smoke5');
check('order with voucher succeeds', good.status === 200, JSON.stringify(good.data));
const placed = (await user('bootstrap')).data.orders.find(o => o.id === good.data.ids?.[0]);
check('discount applied (25 + 8 - 5)', placed?.total === 28 && placed?.discount === 5, JSON.stringify(placed));

const before = await stock();
check('unknown code rejected', (await order('NOPE123')).status === 400);
await owner('admin/vouchers', 'POST', { ...voucher, isNew: false, min: 100 });
const low = await order('SMOKE5');
check('below minimum rejected', low.status === 400 && /minimum spend of RM100/.test(low.data.error), JSON.stringify(low.data));
await owner('admin/vouchers', 'POST', { ...voucher, isNew: false, expires: '2020-01-01' });
check('expired voucher hidden', !(await codes()).includes('SMOKE5'));
const old = await order('SMOKE5');
check('expired code rejected', old.status === 400 && old.data.error === 'This voucher is no longer available', JSON.stringify(old.data));
check('rejected orders leave stock alone', (await stock()) === before);
check('order without voucher still works', (await order('')).status === 200);

check('delete voucher', (await owner('admin/vouchers/SMOKE5', 'DELETE')).status === 200);
check('edit missing voucher 404', (await owner('admin/vouchers', 'POST', { ...voucher, isNew: false })).status === 404);
await baker('products/' + item.id, 'DELETE');

console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
process.exit(failed ? 1 : 0);
