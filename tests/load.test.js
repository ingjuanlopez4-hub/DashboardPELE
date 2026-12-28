"use strict";

/* Wide margins: these catch quadratic code and lost requests, not slow machines. */
const test = require("node:test");
const assert = require("node:assert/strict");
const paper = require("../web/assets/portfolio");
const { createWebServer } = require("../scripts/web_server");

const AT = "2026-12-28T12:00:00.000Z";

test("a portfolio with 20,000 trades is measured in under two seconds", () => {
  const trades = [];
  for (let index = 0; index < 10000; index += 1) {
    const contract = { tokenId: String(index % 200), category: `c${index % 9}`, conditionId: `m${index}` };
    trades.push({ ...contract, id: `b${index}`, kind: "BUY", shares: 10, amount: 5, fees: 0, realized: null });
    trades.push({ ...contract, id: `s${index}`, kind: "SELL", shares: 10, amount: 4, fees: 0, realized: -1 });
  }
  const state = { ...paper.create(1000, AT), trades };
  const start = performance.now();
  assert.equal(paper.exposure(state, paper.valuation(state, {})).consecutiveLosses, 10000);
  assert.equal(paper.performance(state).realized, -10000);
  assert.equal(paper.toCsv(state).trimEnd().split("\r\n").length, 20001, "every trade and the header");
  assert.ok(performance.now() - start < 2000);
});

test("300 simultaneous order books are all answered, each with its own contract", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, options) => {
    const url = new URL(String(input));
    if (url.hostname === "127.0.0.1") return realFetch(input, options);
    await new Promise(resolve => setTimeout(resolve, 20));
    return new Response(JSON.stringify({ asset_id: url.searchParams.get("token_id"), timestamp: "1", bids: [], asks: [{ price: "0.5", size: "1" }] }));
  };
  const server = createWebServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const answers = await Promise.all(Array.from({ length: 300 }, async (_, index) => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api/book?token=${index}`);
      return [response.status, (await response.json()).tokenId];
    }));
    answers.forEach((answer, index) => assert.deepEqual(answer, [200, String(index)]));
  } finally {
    globalThis.fetch = realFetch;
    server.closeAllConnections();
    server.close();
  }
});
