import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBanner } from '../src/banner.js';
import { isAdmin } from '../src/admin.js';

const env = { ADMIN_EMAIL: 'Owner@Example.test' };
const img = 'data:image/jpeg;base64,AAAA';
const ok = { title: 'Raya sale', link: '', active: true, img };

test('admin gate', () => {
  assert.equal(isAdmin(env, { email: 'owner@example.test' }), true);
  assert.equal(isAdmin(env, { email: 'other@example.test' }), false);
  assert.equal(isAdmin(env, null), false);
  assert.equal(isAdmin({}, { email: '' }), false);
  assert.equal(isAdmin({ ADMIN_EMAIL: 'seller@cake.com' }, { email: 'seller@cake.com' }), false);
  assert.equal(isAdmin({ ADMIN_EMAIL: 'demo@cake.com' }, { email: 'demo@cake.com' }), false);
});
test('links allowed', () => {
  for (const link of ['', '#/search?cat=cake', 'https://example.test/x']) assert.equal(parseBanner({ ...ok, link }, true).link, link);
});
test('links rejected', () => {
  for (const link of ['javascript:alert(1)', '//evil.test', 'http://x.test', 'data:text/html,x', '/search', 'https://'])
    assert.throws(() => parseBanner({ ...ok, link }, true), Error, link);
});
test('image rules', () => {
  assert.throws(() => parseBanner({ ...ok, img: undefined }, true));
  assert.equal(parseBanner({ ...ok, img: undefined }, false).image, null);
  assert.throws(() => parseBanner({ ...ok, img: '' }, true));
  assert.throws(() => parseBanner({ ...ok, img: 'data:image/svg+xml;base64,AAAA' }, true));
  assert.throws(() => parseBanner({ ...ok, img: img + 'A'.repeat(700000) }, true));
});
test('title required', () => assert.throws(() => parseBanner({ ...ok, title: '  ' }, true)));
