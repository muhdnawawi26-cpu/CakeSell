/* Voucher rules. A row is { code, type, value, min_spend, max_discount, expires, active }
   (max_discount 0 = no cap, expires '' = never). No database access here, so it can be tested on its own. */
const MY_OFFSET = 8 * 3600e3;   // Malaysia is UTC+8, no daylight saving
const TYPES = ['percent', 'fixed', 'ship'];
const money = n => 'RM' + (Math.round(n * 100) / 100).toFixed(2).replace(/\.00$/, '');   // same format as the storefront

export const todayMY = (now = Date.now()) => new Date(now + MY_OFFSET).toISOString().slice(0, 10);

// the expiry date itself still counts
export const isUsable = (row, now = Date.now()) => !!row.active && (!row.expires || todayMY(now) <= row.expires);

export function calcDiscount(row, subtotal, shipFee) {
  if (row.type === 'percent') return { discount: Math.min(subtotal * row.value / 100, row.max_discount || Infinity, subtotal), shipDisc: 0 };
  if (row.type === 'fixed') return { discount: Math.min(row.value, subtotal), shipDisc: 0 };
  return { discount: 0, shipDisc: shipFee };
}

export function describe(row) {
  const what = row.type === 'percent' ? `${row.value}% off` : row.type === 'fixed' ? `${money(row.value)} off` : 'Free shipping';
  const limits = [row.min_spend > 0 && `min. spend ${money(row.min_spend)}`, row.max_discount > 0 && `max ${money(row.max_discount)}`].filter(Boolean);
  return limits.length ? `${what} (${limits.join(', ')})` : what;
}

export const publicVoucher = row => ({ code: row.code, type: row.type, value: row.value, min: row.min_spend, max: row.max_discount, desc: describe(row) });

const blank = x => x === undefined || x === null || String(x).trim() === '';
function amount(x, label) {   // blank means none
  if (blank(x)) return 0;
  const n = Math.round(Number(x) * 100) / 100;
  if (!(n >= 0 && n < 100000)) throw new Error(`Invalid ${label}`);
  return n;
}
const realDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;

export function parseVoucher(input) {
  const code = String(input.code ?? '').trim().toUpperCase(), type = String(input.type ?? '');
  if (!/^[A-Z0-9]{3,20}$/.test(code)) throw new Error('Code must be 3 to 20 letters or digits');
  if (!TYPES.includes(type)) throw new Error('Choose a voucher type');
  let value = 0;
  if (type === 'percent') {
    value = amount(input.value, 'percentage');
    if (!(value >= 1 && value <= 100)) throw new Error('Percentage must be between 1 and 100');
  } else if (type === 'fixed') {
    value = amount(input.value, 'amount');
    if (!(value > 0)) throw new Error('Amount must be more than 0');
  }
  const expires = String(input.expires ?? '').trim();
  if (expires && !realDate(expires)) throw new Error('Invalid expiry date');
  return {
    code, type, value, min_spend: amount(input.min, 'minimum spend'),
    max_discount: type === 'percent' ? amount(input.max, 'maximum discount') : 0, expires, active: input.active ? 1 : 0
  };
}
