"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const finance = require("../web/assets/finance");
const paper = require("../web/assets/portfolio");

const FEES = { status: "available", rate: 0.05, exponent: 1 };
const FREE = { status: "available", rate: 0, exponent: 1 };
const AT = "2026-12-28T12:00:00.000Z";
const MARKET = {
  conditionId: "0xabc", eventId: "e1", question: "=HYPERLINK(\"x\"), \"q\"", category: "Economy", url: "https://polymarket.com",
  outcomes: ["Yes", "No"], clobTokenIds: ["1", "2"], endDate: "2027-01-01T00:00:00Z", resolution: { status: "pending" }
};
const DECISION = { status: "ANALYZE", reason: "ok", estimate: 0.7, marketProbability: 0.5, interval: [0.6, 0.8], value: { expectedValue: 1 }, engine: "v1" };
const open = (state, id = "a", capital = 100, outcomeIndex = 0, price = 0.5, fees = FREE) => paper.openPosition(state, {
  id, market: MARKET, outcomeIndex, execution: finance.buy([{ price, size: 1e5 }], capital, fees), decision: DECISION, at: AT
});
const resolved = payouts => ({ ...MARKET, resolution: { status: "resolved", payouts } });

test("buying, selling and settling reconcile to the cent", () => {
  let state = open(paper.create(1000, AT), "a", 100, 0, 0.5, FEES);
  const cost = state.positions[0].cost;
  assert.equal(finance.toMicro(state.cash) + finance.toMicro(cost), 1000000000n);
  const half = Math.floor(state.positions[0].shares / 2);
  state = paper.sellPosition(state, { id: "s", positionId: "1", execution: finance.sell([{ price: 0.6, size: 1e5 }], half, FEES), at: AT });
  state = paper.settle(state, resolved([1, 0]), AT);
  assert.equal(state.positions.length, 0);
  const { realized } = paper.performance(state);
  assert.equal(finance.toMicro(state.cash), 1000000000n + finance.toMicro(realized));
});

test("operations are idempotent and leave the previous state untouched", () => {
  const start = paper.create(1000, AT);
  const once = open(start);
  assert.equal(open(once), once);
  assert.equal(start.positions.length, 0);
  const settled = paper.settle(once, resolved([1, 0]), AT);
  assert.equal(settled.cash, 1100);
  assert.deepEqual(paper.settle(settled, resolved([1, 0]), "2026-12-29T00:00:00Z"), settled);
  assert.equal(paper.settle(once, MARKET, AT), once);
});

test("YES, NO and 50/50 resolutions pay the right side", () => {
  const no = open(paper.create(1000, AT), "n", 100, 1, 0.25);
  assert.equal(no.positions[0].tokenId, "2");
  assert.equal(paper.settle(no, resolved([0, 1]), AT).cash, 1300);
  assert.equal(paper.settle(no, resolved([1, 0]), AT).cash, 900);
  assert.equal(paper.settle(no, resolved([0.5, 0.5]), AT).cash, 1100);
  // Last fair market price: 400 contracts redeem at 0.36.
  assert.equal(paper.settle(no, resolved([0.64, 0.36]), AT).cash, 1044);
});

test("rejects blocked, unaffordable and unexecutable purchases", () => {
  const state = paper.create(50, AT);
  assert.throws(() => open(state), /capital disponible/);
  const attempt = (decision, execution) => paper.openPosition(state, { id: "x", market: MARKET, outcomeIndex: 0, decision, execution, at: AT });
  assert.throws(() => attempt({ ...DECISION, status: "RISK_BLOCKED", reason: "límite" }, finance.buy([{ price: 0.5, size: 10 }], 1, FREE)), /límite/);
  assert.throws(() => attempt(DECISION, finance.buy([], 1, FREE)), /ejecutable/);
  assert.throws(() => paper.create(0), paper.PortfolioError);
  assert.throws(() => paper.validate({ ...state, cash: -1 }), paper.PortfolioError);
  assert.equal(paper.validate(JSON.parse(JSON.stringify(state))).cash, 50);
});

test("limit orders reserve cash, fill in parts, never reuse a book and refund on cancel", () => {
  const args = { id: "o", market: MARKET, outcomeIndex: 0, capital: 100, limitPrice: 0.5, fees: FREE, decision: DECISION, at: AT };
  let state = paper.placeOrder(paper.create(1000, AT), args);
  assert.equal(paper.placeOrder(state, args), state);
  assert.equal(state.cash, 900);
  const book = (sourceTimestamp, price, size) => ({ status: "available", tokenId: "1", sourceTimestamp, asks: [{ price, size }], bids: [] });
  assert.equal(paper.matchOrder(state, "o", book("1", 0.51, 1000), AT), state);
  state = paper.matchOrder(state, "o", book("2", 0.5, 40), AT);
  assert.equal(state.orders[0].reserved, 80);
  assert.equal(state.positions[0].shares, 40);
  assert.equal(paper.matchOrder(state, "o", book("2", 0.5, 40), AT), state);
  const cancelled = paper.cancelOrder(state, "o", AT);
  assert.equal(cancelled.cash, 980);
  assert.equal(paper.cancelOrder(cancelled, "o", AT), cancelled);
  const filled = paper.matchOrder(state, "o", book("3", 0.4, 1000), AT);
  assert.equal(filled.orders[0].status, "filled");
  assert.equal(filled.positions[0].shares, 240);
  assert.equal(filled.cash, 900);
});

test("valuation uses executable bids and admits missing marks", () => {
  const state = open(paper.create(1000, AT));
  const book = { status: "available", bids: [{ price: 0.4, size: 1e5 }], asks: [] };
  const value = paper.valuation(state, { 1: book }, { 1: FREE });
  assert.equal(value.equity, 980);
  assert.equal(value.unrealized, -20);
  assert.equal(paper.valuation(state, {}, {}).equity, null);
  assert.equal(paper.valuation(state, { 1: { ...book, bids: [] } }, { 1: FREE }).equity, 900);
  const rows = paper.stress(value);
  assert.equal(rows.at(-1).loss, 80);
  assert.equal(rows[0].loss, 16);
});

test("scores only prior forecasts, once per market, against the market price", () => {
  let state = paper.recordDecision(open(paper.create(1000, AT)), { id: "later", market: MARKET, outcomeIndex: 0, decision: { ...DECISION, estimate: 0.99 }, at: AT });
  state = paper.settle(state, resolved([1, 0]), AT);
  const result = paper.performance(state);
  assert.equal(result.forecasts, 1);
  assert.ok(Math.abs(result.brier - 0.09) < 1e-12);
  assert.equal(result.marketBrier, 0.25);
  assert.ok(Math.abs(result.logLoss + Math.log(0.7)) < 1e-12);
  assert.equal(result.sufficientSample, false);
  assert.equal(result.calibration[3].count, 1);
  assert.equal(paper.performance(paper.create(10, AT)).brier, null);
});

test("drawdown, losing streaks and exposure feed the risk engine", () => {
  assert.deepEqual(paper.drawdown([100, 120, 90, 110].map(value => ({ value }))), { current: 10 / 120, maximum: 0.25 });
  let state = open(paper.create(1000, AT));
  const risk = paper.exposure(state, paper.valuation(state, {}));
  assert.equal(risk.equity, 1000);
  assert.equal(risk.byEvent.e1, 100);
  state = paper.settle(state, resolved([0, 1]), AT);
  assert.equal(paper.exposure(state, paper.valuation(state, {})).consecutiveLosses, 1);
});

test("CSV escapes quotes and neutralises spreadsheet formulas", () => {
  const csv = paper.toCsv(open(paper.create(1000, AT)));
  assert.ok(csv.includes(`"'=HYPERLINK(""x""), ""q"""`));
  assert.ok(csv.startsWith("at,kind,question"));
});

test("a backup is imported only if its movements explain it", () => {
  const market = { ...MARKET, conditionId: `0x${"a".repeat(64)}` };
  const buy = (state, id, outcomeIndex) => paper.openPosition(state, { id, market, outcomeIndex, execution: finance.buy([{ price: 0.37, size: 1e5 }], 70, FEES), decision: DECISION, at: AT });
  let state = buy(buy(paper.create(1000, AT), "a", 0), "b", 1);
  state = paper.sellPosition(state, { id: "s", positionId: "1", execution: finance.sell([{ price: 0.41, size: 1e5 }], 33.333333, FEES), at: AT });
  state = paper.placeOrder(state, { id: "o", market, outcomeIndex: 0, capital: 50, limitPrice: 0.3, fees: FEES, decision: DECISION, at: AT });
  state = paper.matchOrder(state, "o", { status: "available", tokenId: "1", sourceTimestamp: "1", asks: [{ price: 0.29, size: 40 }] }, AT);
  const read = value => paper.parseBackup(JSON.stringify(value));
  assert.equal(state.orders[0].status, "open", "part of the order is still reserved");
  assert.deepEqual(read(state), state);
  const settled = paper.settle(state, { ...market, resolution: { status: "resolved", payouts: [0.64, 0.36] } }, AT);
  assert.deepEqual(read(settled), settled);
  assert.deepEqual(read(paper.create(1000, AT)).trades, []);

  assert.throws(() => paper.parseBackup("no"), /no es una copia/);
  assert.throws(() => read({ ...state, mode: "LIVE" }), /no es una copia/);
  assert.throws(() => read({ ...state, version: 2 }), /otra versión/);
  assert.throws(() => read({ ...state, cash: state.cash + 0.01 }), /efectivo no cuadra/);
  assert.throws(() => read({ ...state, trades: state.trades.slice(1) }), /no cuadran/);
  const [first, ...rest] = state.positions;
  assert.throws(() => read({ ...state, positions: [{ ...first, shares: first.shares + 1 }, ...rest] }), /posiciones no cuadran/);
  assert.throws(() => read({ ...state, positions: rest }), /posiciones no cuadran/);
  for (const broken of [{ conditionId: "x" }, { tokenId: "1&a=b" }, { question: null }, { at: "ayer" }]) {
    assert.throws(() => read({ ...state, decisions: [{ ...state.decisions[0], ...broken }] }), /dañada/);
  }
  assert.throws(() => read({ ...state, trades: [...state.trades, state.trades[0]] }), /dañada/);
});
