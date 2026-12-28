"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const finance = require("../web/assets/finance");
const { bidsAtLimit, riskChecks, decide, sensitivity, DEFAULT_LIMITS } = require("../web/assets/decision");

const NO_FEES = { status: "available", rate: 0, exponent: 1 };
const FEES = { status: "available", rate: 0.05, exponent: 1 };
const near = (actual, expected, tolerance = 1e-6) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);

test("walks the book, averages the price by size and respects the budget", () => {
  const result = finance.buy([{ price: "0.52", size: "100" }, { price: "0.50", size: "100" }], 76, NO_FEES);
  assert.equal(result.status, "filled");
  assert.equal(result.shares, 150);
  assert.equal(result.total, 76);
  near(result.averagePrice, 76 / 150);
  assert.equal(result.bestPrice, 0.5);
  assert.equal(result.levels, 2);
});

test("does not deduct the spread on top of the ask", () => {
  // Bid 0.40 / ask 0.50, p = 0.60: one share costs 0.50 and pays 0.60 on average.
  const value = finance.expectedValue(finance.buy([{ price: 0.5, size: 1000 }], 100, NO_FEES), 0.6);
  near(value.expectedRoi, 0.2);
  near(value.expectedValue, 20);
  assert.equal(value.maxLoss, 100);
  assert.equal(value.maxProfit, 100);
  assert.equal(value.breakEven, 0.5);
  near(value.lossProbability, 0.4);
});

test("fees follow the published curve and reduce the net value", () => {
  assert.equal(finance.takerFee(100, 0.5, FEES), 1.25);
  assert.equal(finance.takerFee(100, 0.9, FEES), 0.45);
  near(finance.takerFee(100, 0.5, { ...FEES, exponent: 2 }), 0.3125);
  const execution = finance.buy([{ price: 0.5, size: 1000 }], 100, FEES);
  assert.ok(execution.total <= 100 && execution.total > 99.999);
  near(execution.shares, 100 / 0.5125, 1e-4);
  near(execution.total, execution.notional + execution.fees);
  const value = finance.expectedValue(execution, 0.5);
  assert.ok(value.expectedValue < 0);
  near(value.grossExpectedValue, 0, 1e-4);
  near(value.breakEven, 0.5125, 1e-5);
});

test("reports partial fills, empty books and prices near the limits", () => {
  const partial = finance.buy([{ price: 0.5, size: 10 }], 100, NO_FEES);
  assert.equal(partial.status, "partial");
  assert.equal(partial.total, 5);
  assert.equal(partial.unfilled, 95);
  assert.equal(finance.expectedValue(partial, 0.6).capital, 5);
  assert.equal(finance.buy([], 100, NO_FEES).status, "no_liquidity");
  assert.equal(finance.expectedValue(finance.buy([], 100, NO_FEES), 0.6).status, "insufficient_data");
  const cheap = finance.buy([{ price: 0.001, size: 1e6 }], 10, FEES);
  assert.ok(cheap.shares > 9500 && cheap.shares < 10000);
  const dear = finance.expectedValue(finance.buy([{ price: 0.999, size: 1e6 }], 10, FEES), 0.999);
  assert.ok(dear.expectedValue < 0 && dear.maxProfit > 0);
});

test("missing, negative or malformed inputs are insufficient, never zero", () => {
  const asks = [{ price: 0.5, size: 10 }];
  for (const capital of [0, -1, null, "", NaN, Infinity]) assert.equal(finance.buy(asks, capital, NO_FEES).status, "insufficient_data");
  for (const bad of [null, [{ price: null, size: 1 }], [{ price: 0, size: 1 }], [{ price: 1, size: 1 }], [{ price: 0.5, size: -1 }]]) {
    assert.deepEqual(finance.buy(bad, 10, NO_FEES).reasons, ["invalid_order_book"]);
  }
  assert.deepEqual(finance.buy(asks, 10, { status: "unavailable" }).reasons, ["fee_schedule_not_published"]);
  const execution = finance.buy(asks, 1, NO_FEES);
  for (const p of [null, "", -0.1, 1.1, NaN]) assert.equal(finance.expectedValue(execution, p).status, "insufficient_data");
  assert.equal(finance.indicativeExecution(null, NO_FEES).status, "insufficient_data");
  assert.equal(finance.indicativeExecution(0.5, FEES).effectivePrice, 0.5125);
});

test("reads fee schedules without assuming a missing one is free", () => {
  assert.equal(finance.normalizeFees({ feesEnabled: false }).rate, 0);
  assert.deepEqual(finance.normalizeFees({ feesEnabled: true, feeType: "sports", feeSchedule: { rate: 0.03, exponent: 1, takerOnly: true } }), {
    status: "available", rate: 0.03, exponent: 1, takerOnly: true, type: "sports", source: "gamma"
  });
  for (const raw of [{}, null, { feesEnabled: true }, { feeSchedule: { rate: -1, exponent: 1 } }, { feeSchedule: { rate: 0.05 } }]) {
    assert.equal(finance.normalizeFees(raw).status, "unavailable");
  }
});

test("YES and NO are priced on their own books and cannot both be free money", () => {
  const yes = finance.expectedValue(finance.buy([{ price: 0.62, size: 1000 }], 10, NO_FEES), 0.6);
  const no = finance.expectedValue(finance.buy([{ price: 0.4, size: 1000 }], 10, NO_FEES), 1 - 0.6);
  assert.ok(yes.expectedValue < 0);
  near(no.expectedValue, 0, 1e-5);
});

test("random books conserve money, never exceed depth and round against the user", () => {
  let seed = 7;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  for (let run = 0; run < 500; run += 1) {
    const asks = Array.from({ length: 5 }, () => ({ price: Math.ceil(random() * 998) / 1000, size: Math.round(random() * 1e5) / 100 }));
    const depth = asks.reduce((sum, level) => sum + level.size, 0);
    const capital = Math.round(random() * 1e5) / 100 + 0.01;
    const result = finance.buy(asks, capital, FEES);
    if (result.status === "no_liquidity") continue;
    assert.ok(result.total <= capital + 1e-9 && result.shares <= depth + 1e-6);
    near(result.total, result.notional + result.fees);
    near(result.total + result.unfilled, capital, result.status === "partial" ? 1e-6 : 1e-5);
    const back = finance.sell(asks, result.shares, FEES);
    assert.ok(back.total <= back.notional);
  }
});

const NOW = Date.parse("2026-12-28T12:00:00Z");
const MARKET = { conditionId: "0x1", eventId: "e1", category: "Economy", fees: FEES };
const BOOK = {
  status: "available", fetchedAt: new Date(NOW - 5000).toISOString(),
  bids: [{ price: 0.49, size: 1000 }], asks: [{ price: 0.5, size: 1000 }]
};
const exposure = (changes = {}) => ({
  equity: 1000, cash: 1000, committed: 0, byEvent: {}, byCategory: {}, drawdown: 0, consecutiveLosses: 0, eventKey: market => market.eventId, ...changes
});
const evaluate = (changes = {}) => decide({
  market: MARKET, book: BOOK, execution: finance.buy((changes.book || BOOK).asks, changes.capital || 20, FEES),
  probability: 0.7, margin: 0.1, exposure: exposure(changes.exposure), now: NOW, ...changes.input, ...(changes.book && { book: changes.book })
});

test("every decision state is reachable and explained", () => {
  assert.equal(evaluate().status, "ANALYZE");
  assert.equal(evaluate({ input: { probability: null } }).status, "WATCH");
  assert.equal(evaluate({ input: { probability: 0.5 } }).status, "REJECT");
  assert.equal(evaluate({ input: { probability: 0.55 } }).status, "WAIT");
  assert.equal(evaluate({ input: { open: false } }).status, "INSUFFICIENT_DATA");
  assert.equal(evaluate({ capital: 31 }).status, "RISK_BLOCKED");
  assert.ok(evaluate().reason.includes("No está validada"));
});

test("stale, one-sided and shallow books never produce ANALYZE", () => {
  assert.deepEqual(evaluate({ book: { ...BOOK, fetchedAt: new Date(NOW - 61000).toISOString() } }).missing, ["stale_book"]);
  assert.deepEqual(evaluate({ book: { ...BOOK, bids: [] } }).missing, ["missing_mid"]);
  assert.equal(evaluate({ book: { ...BOOK, asks: [{ price: 0.5, size: 10 }] } }).status, "WAIT");
  assert.equal(evaluate({ book: { ...BOOK, bids: [{ price: 0.3, size: 10 }] } }).status, "WAIT");
});

test("positive expected value does not bypass any risk limit", () => {
  for (const change of [
    { byEvent: { e1: 90 } }, { byCategory: { Economy: 240 } }, { committed: 490 }, { drawdown: 0.2 },
    { consecutiveLosses: DEFAULT_LIMITS.maxConsecutiveLosses }, { cash: 5 }
  ]) assert.equal(evaluate({ exposure: change }).status, "RISK_BLOCKED", JSON.stringify(change));
});

test("sensitivity recomputes execution in each scenario", () => {
  const rows = sensitivity({ asks: BOOK.asks, capital: 150, fees: FEES, probability: 0.6, margin: 0.05 });
  const by = Object.fromEntries(rows.map(row => [row.label, row]));
  const base = by["Caso base"].expectedValue;
  assert.ok(by["Precio +2 centavos"].expectedValue < base);
  assert.ok(by["Comisión ×2"].expectedValue < base);
  assert.equal(by["Capital ×5"].partial, true);
  assert.ok(rows[1].expectedValue < base && rows[2].expectedValue > base);
});

test("blocks orders below the minimum the market accepts", () => {
  const market = { conditionId: "m", category: "Politics", minimumOrderSize: 5 };
  const exposure = { equity: 1000, cash: 1000, committed: 0, byEvent: {}, byCategory: {}, eventKey: () => "e", drawdown: 0, consecutiveLosses: 0 };
  const check = shares => riskChecks({ capital: 1, shares, market, exposure, limits: DEFAULT_LIMITS }).find(item => item.key === "minimum");
  // The exchange counts contracts, not dollars: 1 USDC buys 5 contracts at 0.20.
  assert.equal(check(4.99).passed, false);
  assert.equal(check(5).passed, true);
  assert.match(check(4.99).text, /5 contratos/);
});

test("waits when leaving a cheap contract would cost most of the money", () => {
  const book = { ...BOOK, bids: [{ price: 0.01, size: 5000 }], asks: [{ price: 0.02, size: 5000 }] };
  const result = evaluate({ book, input: { probability: 0.2 } });
  assert.ok(result.spread <= DEFAULT_LIMITS.maxSpread, "one cent passes the spread limit");
  assert.equal(result.status, "WAIT");
  assert.ok(result.roundTripLoss > 0.5);
  assert.ok(result.unfavorable.some(text => text.startsWith("Vender justo después")));
});

test("the age of a book is measured with one clock", () => {
  const book = { ...BOOK, fetchedAt: new Date(NOW + 3600000).toISOString() };
  assert.equal(evaluate({ book: { ...book, receivedAt: new Date(NOW - 61000).toISOString() } }).missing[0], "stale_book");
  assert.equal(evaluate({ book: { ...book, receivedAt: new Date(NOW - 5000).toISOString() } }).status, "ANALYZE");
});

test("the way out counts only the bids that are left", () => {
  assert.equal(evaluate({ input: { bids: [] } }).status, "WAIT");
  assert.equal(evaluate({ input: { bids: [] } }).marketProbability, 0.495);
});

test("a limit order is not credited with bids above its own price", () => {
  // Bid 0.49 and ask 0.50: when the ask reaches 0.45 the bid will be near 0.44.
  assert.deepEqual(bidsAtLimit(BOOK, 0.45), [{ price: 0.44, size: 1000 }]);
  assert.deepEqual(bidsAtLimit(BOOK, 0.6), BOOK.bids);
  assert.deepEqual(bidsAtLimit(BOOK, 0.005), []);
  const execution = finance.buy([{ price: 0.45, size: 1e9 }], 20, FEES);
  assert.ok(evaluate({ input: { execution } }).roundTripLoss < 0);
  assert.ok(evaluate({ input: { execution, bids: bidsAtLimit(BOOK, 0.45) } }).roundTripLoss > 0.02);
});
