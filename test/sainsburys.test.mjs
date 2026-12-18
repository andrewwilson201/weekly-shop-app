import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sainsburys } from '../worker/sainsburys.mjs';

const fake = (status, text) => {
  const s = new Sainsburys({ log: () => {} });
  s.ctx = { cookies: async () => [] };
  s.calls = [];
  s.page = { evaluate: async (_fn, a) => { s.calls.push(Date.now()); return { status, text }; } };
  return s;
};

test('an Access Denied page is reported as a block, without the HTML', async () => {
  const s = fake(403, '<HTML><HEAD><TITLE>Access Denied</TITLE></HEAD><BODY>Reference #18.46dfda17</BODY></HTML>');
  await assert.rejects(s.basket('2026-12-19'), e => e.blocked && e.status === 403 && !/HTML/.test(e.message) && e.detail === '');
  assert.equal(s.calls.length, 1, 'a refused basket call is not tried a second way');
});

test('other errors keep what Sainsbury\'s said', async () => {
  const s = fake(400, JSON.stringify({ errors: [{ message: 'This product cannot be purchased at this time' }] }));
  await assert.rejects(s.add('123', 1, '2026-12-19'), e => !e.blocked && e.status === 400 && /cannot be purchased/.test(e.detail));
});

test('calls are spaced out', async () => {
  const s = fake(200, '{"products":[]}');
  for (let i = 0; i < 3; i++) await s.search('milk');
  for (let i = 1; i < s.calls.length; i++) assert.ok(s.calls[i] - s.calls[i - 1] >= 440);
});
