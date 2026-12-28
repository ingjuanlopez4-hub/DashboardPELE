import test from "node:test";
import assert from "node:assert/strict";
import { parseComparisonParameters } from "../api/compare";
import { DailySeries, compareSeries, correlate, fetchComparison, parseSeries } from "../serverless/asset-comparison";

const DAY = 86_400;
const START = Date.parse("2026-01-01T00:00:00Z") / 1000;
const NOW = new Date("2026-12-01T12:00:00Z");
const day = (index: number) => new Date((START + index * DAY) * 1000).toISOString().slice(0, 10);
const near = (actual: number | null, expected: number) => assert.ok(actual !== null && Math.abs(actual - expected) < 1e-5, `${actual} ≠ ${expected}`);

function series(symbol: string, currency: string | null, prices: number[], dates = prices.map((_, index) => day(index))): DailySeries {
  return { symbol, currency, dividendsIncluded: true, closes: new Map(dates.map((date, index) => [date, prices[index]])) };
}
const wave = (count: number, phase = 0) => Array.from({ length: count }, (_, index) => 100 + 5 * Math.sin(index + phase));

test("validates comparison parameters", () => {
  assert.deepEqual(parseComparisonParameters("/api/compare?symbols=aapl, btc-usd,AAPL&currency=MXN"), { symbols: ["AAPL", "BTC-USD"], currency: "MXN", range: "1y" });
  for (const query of ["", "?symbols=AAPL", "?symbols=AAPL,AAPL", "?symbols=A,B,C,D,E,F", "?symbols=AAPL,B!", "?symbols=A,B&currency=XXX", "?symbols=A,B&range=9y"]) {
    assert.throws(() => parseComparisonParameters(`/api/compare${query}`), RangeError);
  }
});

test("correlation matches a hand-computed case", () => {
  // Deviations -1.5,-.5,.5,1.5 and -1.5,.5,-.5,1.5: 4 / 5 = 0.8; atanh(0.8) = 1.098612, margin 1.96 / √1.
  const result = correlate([1, 2, 3, 4], [1, 3, 2, 4]);
  near(result.value, 0.8);
  near(result.low, Math.tanh(1.098612 - 1.96));
  near(result.high, Math.tanh(1.098612 + 1.96));
  assert.deepEqual(correlate([1, 1, 1, 1], [1, 2, 3, 4]), { value: null, low: null, high: null, reason: "constant" });
});

test("aligns by date, not by position", () => {
  const prices = wave(60);
  const full = series("CRYPTO", "USD", prices);
  // The stock has the same prices but skips every weekend-like pair of days.
  const kept = prices.map((_, index) => index).filter(index => index % 7 < 5);
  const stock = series("STOCK", "USD", kept.map(index => prices[index]), kept.map(day));
  const result = compareSeries([full, stock], new Map(), "USD");
  assert.equal(result.returns, kept.length - 1);
  near(result.correlations[0].value, 1);
  assert.equal(result.assets[0].totalReturn, result.assets[1].totalReturn);
});

test("converts to one currency with the rate of each day", () => {
  // Constant 100 MXN; the peso goes from 20 to 25 per dollar: 5 USD to 4 USD, −20 %.
  const rate = Array.from({ length: 41 }, (_, index) => 20 + index / 8);
  const rates = new Map([["MXN", series("MXN=X", "MXN", rate)]]);
  const assets = [series("PESOS", "MXN", rate.map(() => 100)), series("DOLLARS", "USD", rate.map(() => 5))];
  const inUsd = compareSeries(assets, rates, "USD");
  near(inUsd.assets[0].totalReturn, -0.2);
  near(inUsd.assets[0].maxDrawdown, 0.2);
  near(inUsd.assets[1].totalReturn, 0);
  assert.equal(inUsd.correlations[0].reason, "constant");
  const inMxn = compareSeries(assets, rates, "MXN");
  near(inMxn.assets[0].totalReturn, 0);
  near(inMxn.assets[1].totalReturn, 0.25);
});

test("pence are hundredths of a pound", () => {
  const prices = wave(40);
  const rates = new Map([["GBP", series("GBP=X", "GBP", prices.map(() => 0.8))]]);
  const result = compareSeries([series("LON", "GBp", prices.map(price => price * 80)), series("US", "USD", prices)], rates, "USD");
  near(result.correlations[0].value, 1);
  assert.equal(result.assets[0].originalCurrency, "GBP");
});

test("refuses short, undated or unlabelled data", () => {
  assert.throws(() => compareSeries([series("A", "USD", wave(30)), series("B", "USD", wave(30))], new Map(), "USD"), /30 sesiones comunes/);
  assert.throws(() => compareSeries([series("A", null, wave(40)), series("B", "USD", wave(40))], new Map(), "USD"), /moneda de A/);
  // Without a rate no date is usable: never a one-to-one conversion.
  assert.throws(() => compareSeries([series("A", "MXN", wave(40)), series("B", "USD", wave(40))], new Map(), "USD"), /0 sesiones comunes/);
});

test("dates are those of the exchange and today's open session is left out", () => {
  // 23:30 UTC on 5 January is already 6 January in Tokyo.
  const at = (text: string) => Date.parse(text) / 1000;
  const chart = {
    timestamp: [at("2026-01-05T23:30:00Z"), at("2026-01-06T23:30:00Z"), at("2026-01-07T23:30:00Z")],
    meta: { currency: "JPY", exchangeTimezoneName: "Asia/Tokyo" },
    indicators: { quote: [{ close: [10, null, 12] }], adjclose: [{ adjclose: [9, null, 11] }] }
  };
  const parsed = parseSeries("7203.T", chart, new Date("2026-01-08T00:30:00Z"));
  assert.deepEqual([...parsed.closes], [["2026-01-06", 9]]);
  assert.equal(parsed.dividendsIncluded, true);
});

test("fetches each exchange rate once and names the symbol that fails", async () => {
  const requested: string[] = [];
  const chart = (currency: string, phase: number) => ({
    timestamp: wave(60).map((_, index) => START + index * DAY), meta: { currency, exchangeTimezoneName: "UTC" }, indicators: { quote: [{ close: wave(60, phase) }] }
  });
  const fake = async (input: string | URL) => {
    const symbol = decodeURIComponent(new URL(String(input)).pathname.split("/").at(-1)!);
    requested.push(symbol);
    if (symbol === "BUSY") return { ok: false, status: 429, json: async () => ({}) };
    if (symbol === "NOPE") return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ chart: { result: [chart(symbol === "AAPL" ? "USD" : "MXN", symbol.length)] } }) };
  };
  const run = (...symbols: string[]) => fetchComparison({ symbols, currency: "USD", range: "1y" }, fake, NOW);
  const result = await run("AAPL", "WALMEX.MX", "CEMEXCPO.MX");
  assert.deepEqual(requested.sort(), ["AAPL", "CEMEXCPO.MX", "MXN=X", "WALMEX.MX"]);
  assert.equal(result.correlations.length, 3);
  assert.equal(result.assets[0].dividendsIncluded, false);
  await assert.rejects(run("AAPL", "BUSY"), { code: "upstream_unavailable", message: /BUSY/ });
  await assert.rejects(run("AAPL", "NOPE"), { code: "symbol_not_found", message: /NOPE/ });
});
