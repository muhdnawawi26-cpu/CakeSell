/* Platform owner's API: home page banners and vouchers. Only the account named by ADMIN_EMAIL gets in. */
import { SEED } from './seed.js';
import { HttpError, json, uid } from './http.js';
import { parseBanner, MAX_BANNERS } from './banner.js';
import { parseVoucher, describe } from './voucher.js';

const BANNER_LIST = 'SELECT id, title, link, active, position, updated FROM banners ORDER BY position, id';
// demo accounts have their passwords in the code, so they can never be admin
const DEMO_EMAILS = new Set(SEED.users.map(u => u.email.toLowerCase()));

export function isAdmin(env, user) {
  const adminEmail = String(env.ADMIN_EMAIL || '').trim().toLowerCase();
  const email = String(user?.email || '').toLowerCase();
  return !!adminEmail && email === adminEmail && !DEMO_EMAILS.has(email);
}

export const bannerUrl = banner => `/api/bannerimg/${banner.id}?v=${banner.updated}`;

// the rule modules throw plain errors, which should reach the browser as 400
function parseOrReject(parse) {
  try {
    return parse();
  } catch (error) {
    throw new HttpError(400, error.message);
  }
}

async function adminData(env) {
  const [banners, vouchers] = await Promise.all([
    env.DB.prepare(BANNER_LIST).all(),
    env.DB.prepare('SELECT * FROM vouchers ORDER BY code').all()
  ]);
  return {
    banners: banners.results.map(b => ({ id: b.id, title: b.title, link: b.link, active: !!b.active, img: bannerUrl(b) })),
    vouchers: vouchers.results.map(v => ({
      code: v.code, type: v.type, value: v.value, min: v.min_spend, max: v.max_discount,
      expires: v.expires, active: !!v.active, desc: describe(v)
    }))
  };
}

async function saveBanner(env, body) {
  const id = body.id ? String(body.id) : '';
  const banner = parseOrReject(() => parseBanner(body, !id));
  const now = Date.now();

  if (id) {
    const values = [banner.title, banner.link, banner.active, now];
    if (banner.image) values.push(banner.image);
    const result = await env.DB.prepare(`UPDATE banners SET title=?, link=?, active=?, updated=?${banner.image ? ', image=?' : ''} WHERE id=?`)
      .bind(...values, id).run();
    if (!result.meta.changes) throw new HttpError(404, 'Banner not found');
    return;
  }

  const existing = await env.DB.prepare('SELECT COUNT(*) AS n, COALESCE(MAX(position), 0) AS last FROM banners').first();
  if (existing.n >= MAX_BANNERS) throw new HttpError(400, `You can have at most ${MAX_BANNERS} banners`);
  await env.DB.prepare('INSERT INTO banners (id, title, image, link, position, active, updated) VALUES (?,?,?,?,?,?,?)')
    .bind(uid('bn'), banner.title, banner.image, banner.link, existing.last + 1, banner.active, now).run();
}

async function moveBanner(env, id, direction) {
  if (direction !== 'up' && direction !== 'down') throw new HttpError(400, 'Invalid direction');
  const { results } = await env.DB.prepare(BANNER_LIST).all();
  const ids = results.map(b => b.id);
  const from = ids.indexOf(id);
  if (from < 0) throw new HttpError(404, 'Banner not found');
  const to = from + (direction === 'up' ? -1 : 1);
  if (to < 0 || to >= ids.length) return;

  [ids[from], ids[to]] = [ids[to], ids[from]];
  await env.DB.batch(ids.map((bannerId, index) =>
    env.DB.prepare('UPDATE banners SET position = ? WHERE id = ?').bind(index + 1, bannerId)));
}

async function saveVoucher(env, body) {
  const voucher = parseOrReject(() => parseVoucher(body));
  const values = [voucher.type, voucher.value, voucher.min_spend, voucher.max_discount, voucher.expires, voucher.active];

  if (body.isNew) {
    const result = await env.DB.prepare('INSERT OR IGNORE INTO vouchers (code, type, value, min_spend, max_discount, expires, active) VALUES (?,?,?,?,?,?,?)')
      .bind(voucher.code, ...values).run();
    if (!result.meta.changes) throw new HttpError(409, 'That code already exists');
    return;
  }
  const result = await env.DB.prepare('UPDATE vouchers SET type=?, value=?, min_spend=?, max_discount=?, expires=?, active=? WHERE code=?')
    .bind(...values, voucher.code).run();
  if (!result.meta.changes) throw new HttpError(404, 'Voucher not found');
}

export async function handleAdmin(env, user, method, path, body) {
  if (!user) throw new HttpError(401, 'Please log in');
  if (!isAdmin(env, user)) throw new HttpError(403, 'Admin only');
  const done = () => json({ ok: true });

  if (method === 'GET' && path === 'admin/data') return json(await adminData(env));
  if (method === 'POST' && path === 'admin/banners') {
    await saveBanner(env, body);
    return done();
  }
  if (method === 'POST' && path === 'admin/vouchers') {
    await saveVoucher(env, body);
    return done();
  }

  const move = /^admin\/banners\/([\w-]+)\/move$/.exec(path);
  if (method === 'POST' && move) {
    await moveBanner(env, move[1], body.dir);
    return done();
  }
  const banner = /^admin\/banners\/([\w-]+)$/.exec(path);
  if (method === 'DELETE' && banner) {
    await env.DB.prepare('DELETE FROM banners WHERE id = ?').bind(banner[1]).run();
    return done();
  }
  const voucher = /^admin\/vouchers\/([A-Z0-9]+)$/.exec(path);
  if (method === 'DELETE' && voucher) {
    await env.DB.prepare('DELETE FROM vouchers WHERE code = ?').bind(voucher[1]).run();
    return done();
  }
  throw new HttpError(404, 'Not found');
}
