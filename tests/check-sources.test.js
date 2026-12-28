"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { run } = require("../scripts/check_sources");

const now = () => Date.now();
function source({ exponent = 1, ask = "0.51", yahoo = 200, payouts = '["1","0"]', minimum = 5 } = {}) {
  return async input => {
    const url = new URL(String(input));
    const json = (payload, status = 200) => new Response(JSON.stringify(payload), { status });
    if (url.hostname === "gamma-api.polymarket.com") {
      const closed = url.searchParams.get("closed") === "true";
      return json([{
        id: "1", conditionId: `0x${"1".repeat(64)}`, question: "¿?", slug: "m", outcomes: '["Yes","No"]', clobTokenIds: '["11","12"]',
        outcomePrices: closed ? payouts : '["0.5","0.5"]', bestBid: 0.49, bestAsk: 0.51, orderMinSize: minimum, orderPriceMinTickSize: 0.01, closed, active: !closed,
        umaResolutionStatus: closed ? "resolved" : null, updatedAt: new Date().toISOString(), feesEnabled: true, feeSchedule: { rate: 0.05, exponent, takerOnly: true }
      }]);
    }
    if (url.hostname === "clob.polymarket.com") return json({ asset_id: "11", timestamp: String(now()), bids: [{ price: "0.49", size: "5" }], asks: [{ price: ask, size: "5" }] });
    if (url.hostname === "data-api.polymarket.com") {
      const end = Math.floor(now() / 1000);
      return json({ data: [2, 1].map(step => ({ timestamp: end - step * 300, price: 0.5, resolution_seconds: 300 })) });
    }
    const timestamp = Array.from({ length: 20 }, (_, index) => index);
    return json({ chart: { result: [{ timestamp, meta: { currency: "MXN", exchangeTimezoneName: "America/Mexico_City" }, indicators: { quote: [{ close: timestamp }], adjclose: [{ adjclose: timestamp }] } }] } }, yahoo);
  };
}
const check = async options => {
  const lines = [];
  const outcome = await run(source(options), line => lines.push(line));
  return { ...outcome, lines };
};

test("a source that keeps its contract passes, and each change is noticed", async () => {
  assert.deepEqual({ ...await check(), lines: null }, { changed: 0, unchecked: 0, lines: null });
  for (const [options, expected] of [[{ exponent: 2 }, /CAMBIO.*exponente/], [{ ask: "0.6" }, /CAMBIO.*coincide con Gamma/], [{ payouts: '["1","1"]' }, /CAMBIO.*suman 1/], [{ minimum: null }, /CAMBIO.*Orden mínima/]]) {
    const { changed, lines } = await check(options);
    assert.equal(changed, 1, JSON.stringify(options));
    assert.match(lines.join("\n"), expected);
  }
});

test("a source that does not answer is unchecked, not correct", async () => {
  const { changed, unchecked, lines } = await check({ yahoo: 429 });
  assert.deepEqual([changed, unchecked], [0, 1]);
  assert.match(lines.at(-1), /SIN COMPROBAR.*429/);
});
