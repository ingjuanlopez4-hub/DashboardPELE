"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const correlation = require("../web/assets/correlation");
const { buyingBlock } = require("../web/assets/decision");

const HOUR = 3600;
const logistic = value => 1 / (1 + Math.exp(-value));
const series = (value, count = 120, start = 0) => Array.from({ length: count }, (_, index) => [(start + index) * 6 * HOUR, logistic(value(start + index))]);
const wave = index => Math.sin(index * 1.7) + Math.cos(index * index);
const other = index => Math.sin(index * index * 0.7);
const position = (tokenId, eventId, cost = 60) => ({ tokenId, eventId, cost });

test("identical moves correlate fully, opposite ones inversely", () => {
  const a = series(wave);
  assert.ok(correlation.pair(a, a).value > 0.999999);
  // The NO contract of the same market: price 1 − p, log-odds −x.
  assert.ok(correlation.pair(a, a.map(([at, price]) => [at, 1 - price])).value < -0.999999);
});

test("only shared times are compared", () => {
  const late = correlation.pair(series(wave), series(wave, 120, 40));
  assert.equal(late.changes, 79);
  assert.ok(late.value > 0.999999);
  assert.equal(correlation.pair(series(wave), series(wave, 120, 59)).changes, 60);
  assert.equal(correlation.pair(series(wave), series(wave, 120, 60)), null);
});

test("the interval matches a hand-computed case and a flat price has none", () => {
  const steps = pattern => { let level = 0; return Array.from({ length: 101 }, (_, index) => (index ? level += pattern[(index - 1) % pattern.length] / 10 : 0)); };
  const left = steps([1, 1, -1, -1, 1, 1, -1, -1]);
  const right = steps([1, 1, -1, -1, 1, -1, -1, 1]);
  const { value, low, high } = correlation.pair(series(index => left[index], 101), series(index => right[index], 101));
  // Both go up in 50 of 100 changes and coincide in 76: (76 − 24) / 100 = 0.52.
  assert.ok(Math.abs(value - 0.52) < 1e-9, String(value));
  assert.ok(Math.abs(low - Math.tanh(Math.atanh(value) - 1.96 / Math.sqrt(97))) < 1e-9 && high > value);
  assert.equal(correlation.pair(series(wave), series(() => 0.2)), null);
});

test("positions that move together count as one bet", () => {
  const histories = { 1: series(wave), 2: series(index => 2 * wave(index)), 3: series(other), 4: series(index => -wave(index)) };
  const { pairs, groups } = correlation.analyse([position("1", "a"), position("2", "b"), position("3", "c"), position("4", "d")], histories, 1000);
  assert.equal(pairs.length, 6);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].positions.map(item => item.tokenId), ["1", "2"]);
  assert.equal(groups[0].share, 0.12);
  const missing = correlation.analyse([position("1", "a"), position("9", "b")], histories, 1000);
  assert.deepEqual([missing.pairs[0].result, missing.groups], [null, []]);
  // One event is already limited as such.
  assert.deepEqual(correlation.analyse([position("1", "a"), position("2", "a")], histories, 1000), { pairs: [], groups: [] });
});

test("losses stop every purchase", () => {
  const risk = extra => ({ drawdown: 0, consecutiveLosses: 0, ...extra });
  assert.equal(buyingBlock(risk({ drawdown: 0.15, consecutiveLosses: 4 })), null);
  assert.match(buyingBlock(risk({ drawdown: 0.151 })), /15,1 %/);
  assert.match(buyingBlock(risk({ consecutiveLosses: 5 })), /5 pérdidas/);
});
