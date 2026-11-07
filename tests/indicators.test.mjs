import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sma, ema, bollinger, rsi, macd } from '../docs/js/indicators.js';

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} !~ ${b}`);

test('SMA and EMA', () => {
  assert.deepEqual(sma([1, 2, 3, 4, 5], 3), [null, null, 2, 3, 4]);
  const e = ema([1, 2, 3, 4, 5], 3); // seed 2, k = 0.5
  assert.deepEqual(e.slice(0, 2), [null, null]);
  close(e[2], 2); close(e[3], 3); close(e[4], 4);
});

test('Bollinger bands on a constant series collapse to the mean', () => {
  const b = bollinger([5, 5, 5, 5], 2, 2);
  assert.deepEqual(b.upper, [null, 5, 5, 5]);
  const b2 = bollinger([1, 3], 2, 1);
  close(b2.upper[1], 3); close(b2.lower[1], 1);
});

test('RSI: all gains = 100, symmetric moves = 50', () => {
  assert.equal(rsi([1, 2, 3, 4, 5], 3)[3], 100);
  const r = rsi([10, 11, 10, 11, 10, 11, 10], 2);
  close(r[2], 50);
});

test('MACD signal starts after both EMAs exist', () => {
  const vals = Array.from({ length: 60 }, (_, i) => 100 + i);
  const m = macd(vals);
  assert.equal(m.line[24], null);
  assert.ok(m.line[25] !== null);
  assert.equal(m.signal[32], null);
  assert.ok(m.signal[33] !== null);
  close(m.hist[59], m.line[59] - m.signal[59]);
});
