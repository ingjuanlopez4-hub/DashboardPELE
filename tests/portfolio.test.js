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
  const book = (sourceTimestamp, price, size) => ({ status: "available", tokenId: "1", sourceTimestamp, fetchedAt: AT, asks: [{ price, size }], bids: [] });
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
  state = paper.matchOrder(state, "o", { status: "available", tokenId: "1", sourceTimestamp: "1", fetchedAt: AT, bids: [], asks: [{ price: 0.29, size: 40 }] }, AT);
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

const quote = (changes = {}) => ({ status: "available", tokenId: "1", sourceTimestamp: "1", fetchedAt: AT, bids: [{ price: 0.49, size: 10 }], asks: [{ price: 0.5, size: 10 }], ...changes });

test("bids already sold to are not sold to again, and selling creates no wealth", () => {
  let state = open(paper.create(1000, AT), "a", 50);
  const book = quote();
  const equity = () => paper.valuation(state, { 1: book }, { 1: FREE }).equity;
  // 950 in cash and 10 of 100 contracts at 0.49.
  assert.equal(equity(), 954.9);
  const sell = (id, now) => paper.sellPosition(state, { id, positionId: "1", execution: finance.sell(paper.remaining(state, now).bids, state.positions[0].shares, FREE), book: now, at: AT });
  state = sell("s1", book);
  assert.equal(state.cash, 954.9);
  assert.equal(equity(), 954.9);
  assert.throws(() => sell("s2", { ...book, sourceTimestamp: "2" }), /No hay órdenes de compra/);
  // Four more contracts appear at that price: only those are new.
  state = sell("s3", quote({ sourceTimestamp: "3", bids: [{ price: 0.49, size: 14 }] }));
  assert.equal(state.positions[0].shares, 86);
  // The level disappears and comes back: those are other orders.
  state = paper.observe(state, quote({ bids: [] }));
  assert.equal(paper.remaining(state, book).bids[0].size, 10);
});

test("purchases and pending orders share the same displayed asks", () => {
  let state = paper.create(1000, AT);
  for (const id of ["x", "y"]) state = paper.placeOrder(state, { id, market: MARKET, outcomeIndex: 0, capital: 5, limitPrice: 0.5, fees: FREE, decision: DECISION, at: AT });
  state = paper.matchOrder(state, "x", quote(), AT);
  state = paper.matchOrder(state, "y", quote(), AT);
  assert.equal(state.positions[0].shares, 10);
  assert.deepEqual(state.orders.map(order => order.status), ["filled", "open"]);
  const asks = [{ price: 0.5, size: 10 }, { price: 0.6, size: 100 }];
  const execution = paper.quoteBuy(state, quote({ asks }), 6, FREE);
  assert.equal(execution.averagePrice, 0.6);
  assert.ok(Math.abs(execution.slippage - 0.1) < 1e-12, "slippage counts from the best displayed price");
  assert.equal(paper.settle(state, resolved([1, 0]), AT).taken["1"], undefined);
});

test("an order never fills against an old book", () => {
  const state = paper.placeOrder(paper.create(1000, AT), { id: "o", market: MARKET, outcomeIndex: 0, capital: 5, limitPrice: 0.5, fees: FREE, decision: DECISION, at: AT });
  const later = seconds => new Date(Date.parse(AT) + seconds * 1000).toISOString();
  assert.equal(paper.matchOrder(state, "o", quote(), later(61)), state);
  assert.equal(paper.matchOrder(state, "o", quote({ fetchedAt: undefined }), AT), state);
  assert.equal(paper.matchOrder(state, "o", quote(), later(60)).orders[0].status, "filled");
  // The clock of this device decides, whatever the server's says.
  assert.equal(paper.matchOrder(state, "o", quote({ receivedAt: later(300) }), later(310)).orders[0].status, "filled");
});

test("a limit price must follow the tick of the market", () => {
  const place = (limitPrice, tickSize) => paper.placeOrder(paper.create(1000, AT), { id: "o", market: { ...MARKET, tickSize }, outcomeIndex: 0, capital: 5, limitPrice, fees: FREE, decision: DECISION, at: AT });
  assert.throws(() => place(0.505, 0.01), /múltiplo de 0,01/);
  assert.equal(place(0.29, 0.01).orders.length, 1);
  assert.equal(place(0.505, 0.001).orders.length, 1);
  assert.equal(place(0.505, null).orders.length, 1);
});

test("a long history keeps the peak and the worst fall", () => {
  let state = paper.create(1000, AT);
  for (const value of [1500, 900, 1600]) state = paper.markEquity(state, value, AT);
  for (let index = 0; index < 9000; index += 1) state = paper.markEquity(state, 1280 + index % 2, AT);
  assert.ok(state.equity.length <= 2000);
  assert.equal(state.equity[0].value, 1000);
  // From 1600 to 1280 there are 20 %, and from 1500 to 900, 40 %.
  const value = { ...paper.valuation(state, {}), equity: 1280 };
  assert.equal(paper.exposure(state, value).drawdown, 0.2);
  assert.equal(paper.performance(state).drawdown, 0.4);
});

test("the current fall counts before it is stored", () => {
  const state = paper.create(1000, AT);
  assert.equal(paper.exposure(state, { ...paper.valuation(state, {}), equity: 800 }).drawdown, 0.2);
});

test("a position sold in parts is one loss, not several", () => {
  let state = open(paper.create(1000, AT), "a", 100);
  const sell = (id, price, shares) => { state = paper.sellPosition(state, { id, positionId: "1", execution: finance.sell([{ price, size: 1e5 }], shares, FREE), at: AT }); };
  const streak = () => paper.exposure(state, paper.valuation(state, {})).consecutiveLosses;
  for (const id of ["1", "2", "3", "4"]) sell(id, 0.4, 50);
  assert.equal(streak(), 1);
  state = open(state, "b", 100);
  sell("5", 0.4, 200);
  assert.equal(streak(), 2);
  state = open(state, "c", 100);
  sell("6", 0.4, 100);
  sell("7", 0.7, 100);
  assert.equal(streak(), 0, "−10 and +20 make a winning position");
});

test("an advantage over the market needs more than a better average", () => {
  const build = estimates => ({ ...paper.create(1000, AT), decisions: estimates.map(([probability, payout, eventId], index) => ({
    conditionId: `c${index}`, eventId: eventId ?? `e${index}`, probability, marketProbability: 0.5, result: { payout }
  })) });
  // Brier of 0.16 when right and 0.36 when wrong, against 0.25.
  const calls = (right, wrong, event) => [...Array(right).fill([0.6, 1, event]), ...Array(wrong).fill([0.6, 0, event])];
  const lucky = paper.performance(build(calls(18, 12))).versusMarket;
  // (18 × 0.09 − 12 × 0.11) / 30 = 0.01, far inside its interval.
  assert.ok(Math.abs(lucky.mean - 0.01) < 1e-12 && lucky.low < 0 && lucky.high > 0);
  const good = paper.performance(build(calls(38, 2))).versusMarket;
  assert.ok(good.low > 0);
  // Forty contracts of one event are a single piece of evidence.
  assert.equal(paper.performance(build(calls(38, 2, "same"))).versusMarket, null);
});
