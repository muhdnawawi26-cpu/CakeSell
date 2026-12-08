import { test } from 'node:test';
import assert from 'node:assert/strict';
import { todayMY, isUsable, calcDiscount, describe, publicVoucher, parseVoucher } from '../src/voucher.js';

const v = o => ({ code: 'X10', type: 'percent', value: 10, min_spend: 50, max_discount: 30, expires: '', active: 1, ...o });
const base = { code: 'abc', type: 'fixed', value: '5', min: '', max: '', expires: '', active: true };

test('percent is capped', () => {
  assert.deepEqual(calcDiscount(v(), 100, 8), { discount: 10, shipDisc: 0 });
  assert.deepEqual(calcDiscount(v(), 1000, 8), { discount: 30, shipDisc: 0 });
  assert.deepEqual(calcDiscount(v({ max_discount: 0 }), 1000, 8), { discount: 100, shipDisc: 0 });
});
test('fixed never exceeds subtotal', () => assert.deepEqual(calcDiscount(v({ type: 'fixed', value: 50 }), 20, 8), { discount: 20, shipDisc: 0 }));
test('ship removes the shipping fee', () => assert.deepEqual(calcDiscount(v({ type: 'ship', value: 0 }), 70, 16), { discount: 0, shipDisc: 16 }));
test('expiry day counts, in Malaysia time', () => {
  const row = v({ expires: '2026-12-31' });
  assert.equal(todayMY(Date.parse('2026-12-31T16:00:00Z')), '2027-01-01');
  assert.equal(isUsable(row, Date.parse('2026-12-31T15:59:59Z')), true);
  assert.equal(isUsable(row, Date.parse('2026-12-31T16:00:00Z')), false);
});
test('switched off is unusable', () => assert.equal(isUsable(v({ active: 0 })), false));
test('descriptions', () => {
  assert.equal(describe(v()), '10% off (min. spend RM50, max RM30)');
  assert.equal(describe(v({ type: 'fixed', value: 5, min_spend: 30, max_discount: 0 })), 'RM5 off (min. spend RM30)');
  assert.equal(describe(v({ type: 'ship', value: 0, min_spend: 0, max_discount: 0 })), 'Free shipping');
});
test('public shape matches what the browser reads', () => assert.deepEqual(publicVoucher(v()),
  { code: 'X10', type: 'percent', value: 10, min: 50, max: 30, desc: '10% off (min. spend RM50, max RM30)' }));
test('parse normalises', () => assert.deepEqual(parseVoucher(base),
  { code: 'ABC', type: 'fixed', value: 5, min_spend: 0, max_discount: 0, expires: '', active: 1 }));
test('parse ignores value and cap where they do not apply', () => {
  assert.equal(parseVoucher({ ...base, max: '9' }).max_discount, 0);
  assert.equal(parseVoucher({ ...base, type: 'ship', value: '7' }).value, 0);
});
test('parse rejects bad input', () => {
  for (const bad of [{ code: 'ab' }, { code: 'A'.repeat(21) }, { code: 'NO SPACE' }, { type: 'bogo' },
    { value: '' }, { value: 'abc' }, { value: 0 }, { value: -1 }, { type: 'percent', value: 101 }, { type: 'percent', value: 0.5 },
    { min: -1 }, { min: 'x' }, { type: 'percent', value: 5, max: -2 }, { expires: '2026-02-31' }, { expires: 'soon' }])
    assert.throws(() => parseVoucher({ ...base, ...bad }), Error, JSON.stringify(bad));
});
