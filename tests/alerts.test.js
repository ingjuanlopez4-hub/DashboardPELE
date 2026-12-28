"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const alerts = require("../web/assets/alerts");

const FREE = { status: "available", rate: 0, exponent: 1 };
const decision = { id: "d1", tokenId: "1", conditionId: "0xa", outcomeIndex: 0, outcome: "Yes", question: "¿Sí?", probability: 0.5, result: null };
const market = (bestBid, bestAsk, extra = {}) => ({ yesIndex: 0, bestBid, bestAsk, fees: FREE, ...extra });
const signals = (quote, extra = {}) => alerts.valueSignals({ decisions: [decision], positions: [], markets: new Map([["0xa", quote]]), books: {}, isOpen: () => true, ...extra });
const run = (steps, state = alerts.empty()) => steps.reduce((current, step, index) => alerts.update(current, step, `t${index}`), state);
const risk = extra => ({ equity: 1000, committed: 0, drawdown: 0, consecutiveLosses: 0, byCategory: {}, byEvent: {}, ...extra });

test("the expected return alert needs 5 % net of fees", () => {
  // 0.5 / 0.476 − 1 = 5.04 %; 0.5 / 0.477 − 1 = 4.8 %: neither on nor off.
  assert.equal(signals(market(0.47, 0.476))[0].active, true);
  assert.equal(signals(market(0.47, 0.477))[0].active, null);
  assert.equal(signals(market(0.49, 0.5))[0].active, false);
  // The 5 % fee rate adds 0.0125 a share: 0.5 / 0.4885 − 1 = 2.4 %.
  assert.equal(signals(market(0.47, 0.476, { fees: { ...FREE, rate: 0.05 } }))[0].active, null);
  assert.equal(signals(market(0.47, 0.476, { fees: { status: "unavailable" } }))[0].active, null);
  assert.equal(signals(market(0.47, 0.476), { isOpen: () => false })[0].active, null);
});

test("NO is bought at one minus the YES bid", () => {
  const no = { ...decision, outcomeIndex: 1, outcome: "No" };
  // Buying NO costs 0.4 with a YES bid of 0.6: 0.5 / 0.4 − 1 = 25 %.
  const [signal] = signals(market(0.6, 0.62), { decisions: [no] });
  assert.equal(signal.active, true);
  assert.match(signal.label, /25 %/);
  assert.equal(signals(market(null, 0.62), { decisions: [no] })[0].active, null);
});

test("an alert fires once and rearms only when the advantage is gone", () => {
  const [off, between, on] = [market(0.49, 0.5), market(0.47, 0.48), market(0.39, 0.4)].map(quote => signals(quote));
  assert.equal(run([on]).events.length, 0, "the first reading is what the user has just seen");
  assert.equal(run([off, on]).events.length, 1);
  assert.equal(run([off, on, on, between, on, signals(undefined), on]).events.length, 1);
  assert.equal(run([off, on, off, on]).events.length, 2);
  const changed = signals(market(0.39, 0.4), { decisions: [{ ...decision, id: "d2" }] });
  assert.equal(run([off, on, changed]).events.length, 1, "a new estimate starts again");
});

test("a held position compares the whole exit with the estimate", () => {
  const position = { tokenId: "1", shares: 100 };
  const exit = (...bids) => signals(market(0.49, 0.5), { positions: [position], books: { 1: { bids: bids.map(([price, size]) => ({ price, size })) } } })[0];
  assert.equal(exit([0.52, 100]).active, true);
  assert.equal(exit([0.51, 100]).active, null);
  assert.equal(exit([0.5, 100]).active, false);
  // The best bid alone is not enough: 10 × 0.6 + 90 × 0.4 = 42 for 100 shares.
  assert.equal(exit([0.6, 10], [0.4, 90]).active, false);
  assert.equal(exit([0.6, 10]).active, null);
});

test("risk alerts follow the limits of the decision engine", () => {
  const at = value => alerts.riskSignals({ risk: risk({ committed: value, byCategory: { Economy: value }, byEvent: { e1: value } }), eventNames: { e1: "Inflación" } });
  const active = value => at(value).filter(signal => signal.active).map(signal => signal.key);
  assert.deepEqual(active(100), []);
  assert.deepEqual(active(101), ["risk:event:e1"]);
  assert.deepEqual(active(501), ["risk:total", "risk:category:Economy", "risk:event:e1"]);
  assert.match(at(101).at(-2).label, /Inflación.*10,1 %.*10 %/);
  // An existing breach is reported at once, and 9.5 % of 10 % does not rearm it.
  assert.equal(run([at(101)]).events.length, 1);
  assert.equal(run([at(101), at(95), at(101)]).events.length, 1);
  assert.equal(run([at(101), at(90), at(101)]).events.length, 2);
  const losses = alerts.riskSignals({ risk: risk({ consecutiveLosses: 5, drawdown: 0.16 }), eventNames: {} });
  assert.deepEqual(losses.filter(signal => signal.active).map(signal => signal.key), ["risk:drawdown", "risk:losses"]);
});

test("damaged storage starts empty and the history is capped", () => {
  for (const saved of [null, 3, { version: 1 }, { version: 1, active: {}, events: [{ label: "x", at: "t", href: "javascript:alert(1)" }] }]) {
    assert.deepEqual(alerts.restore(saved), alerts.empty());
  }
  const on = alerts.riskSignals({ risk: risk({ drawdown: 0.2 }), eventNames: {} });
  const off = alerts.riskSignals({ risk: risk(), eventNames: {} });
  const state = run(Array.from({ length: 120 }, (_, index) => index % 2 ? off : on));
  assert.equal(state.events.length, 50);
  assert.deepEqual(alerts.restore(JSON.parse(JSON.stringify(state))), state);
});
