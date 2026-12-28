"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  MarketDataError,
  calculateConfidence,
  calculateGbmProjection,
  calculateIntelligence,
  calculateWalletConcentration,
  fetchMarkets,
  fetchMarketsById,
  fetchOrderBook,
  fetchPriceHistory,
  normalizeMarket,
  normalizeRegionalSources
} = require("../serverless/market-data");
const { parseIds, parsePagination } = require("../api/markets");
const { createWebServer } = require("../scripts/web_server");
const { simpleAverage, formatChange, classifyLifecycle, freshness } = require("../web/assets/market-math");

const RAW_MARKET = {
  id: "42",
  conditionId: "0xabc",
  question: "Will Bitcoin reach 150k?",
  slug: "bitcoin-150k",
  outcomes: '["Yes", "No"]',
  outcomePrices: '["0.63", "0.37"]',
  volumeNum: 120000,
  volume24hr: 4200,
  liquidity: "25000.5",
  endDate: "2027-01-01T00:00:00Z",
  updatedAt: "2026-07-26T12:30:00Z",
  events: [{ slug: "bitcoin-price-in-2027" }]
};

test("calculates an unweighted sample average", () => {
  assert.equal(simpleAverage([0.2, 0.5, 0.8]), 0.5);
  assert.equal(simpleAverage([]), null);
  assert.equal(simpleAverage([0.2, null, "bad", 0.8]), 0.5);
});

test("formats material change without positive or negative zero", () => {
  assert.equal(formatChange(-0.001), "Sin cambio material");
  assert.equal(formatChange(0), "Sin cambio material");
  assert.equal(formatChange(0.051), "+5 %");
  assert.equal(formatChange(null), "Sin dato");
  assert.equal(formatChange(undefined), "Sin dato");
});

test("classifies explicit lifecycle before inferring a passed deadline", () => {
  const now = Date.parse("2026-07-28T12:00:00Z");
  assert.deepEqual(classifyLifecycle({ lifecycle: { resolved: true }, endDate: "2027-01-01" }, now), { code: "resolved", label: "Resuelto" });
  assert.deepEqual(classifyLifecycle({ lifecycle: { active: true }, endDate: "2026-07-27" }, now), { code: "deadline_conflict", label: "Activo tras plazo" });
  assert.deepEqual(classifyLifecycle({ lifecycle: { active: true }, endDate: "2026-07-29" }, now), { code: "open", label: "Abierto" });
  assert.deepEqual(classifyLifecycle({ lifecycle: {}, endDate: "2026-07-29" }, now), { code: "unconfirmed", label: "Estado no confirmado" });
});

test("reports source freshness without treating clock skew as stale", () => {
  const now = Date.parse("2026-07-28T12:00:00Z");
  assert.equal(freshness("2026-07-28T11:30:00Z", now).label, "Hace 30 min");
  assert.equal(freshness("2026-07-26T12:00:00Z", now).code, "stale");
  assert.equal(freshness("2026-07-29T12:00:00Z", now).code, "invalid");
  assert.equal(freshness("2026-07-28T12:03:00Z", now).label, "Actualizado ahora");
  assert.equal(freshness(null, now).code, "unknown");
});

test("normalizes Gamma string arrays, numbers, category, and URL", () => {
  const market = normalizeMarket(RAW_MARKET);
  assert.equal(market.probability, 0.63);
  assert.equal(market.category, "Crypto");
  assert.equal(market.liquidity, 25000.5);
  assert.equal(market.url, "https://polymarket.com/event/bitcoin-price-in-2027");
  assert.equal(market.updatedAt, "2026-07-26T12:30:00Z");
  assert.deepEqual(market.lifecycle, { active: null, closed: null, resolved: null, acceptingOrders: null });
});

test("preserves explicit Gamma lifecycle fields", () => {
  const market = normalizeMarket({ ...RAW_MARKET, active: false, closed: true, resolved: false, acceptingOrders: false });
  assert.deepEqual(market.lifecycle, { active: false, closed: true, resolved: false, acceptingOrders: false });
});

test("preserves identifiers needed for public market structure analytics", () => {
  const market = normalizeMarket({
    ...RAW_MARKET,
    clobTokenIds: '["yes-token","no-token"]',
    negRisk: false,
    resolutionSource: "https://www.tse.jus.br/eleicoes/resultados"
  });
  assert.equal(market.conditionId, "0xabc");
  assert.deepEqual(market.clobTokenIds, ["yes-token", "no-token"]);
  assert.deepEqual(market.outcomes, ["Yes", "No"]);
  assert.equal(market.marketStructure.openInterest.status, "unavailable");
  assert.equal(market.regionalSources.items[0].publisher, "Tribunal Superior Eleitoral");
});

test("accepts only allowlisted regional resolution URLs", () => {
  const sources = normalizeRegionalSources({
    resolutionSource: "https://resultados.servel.cl/eleccion",
    events: [
      { resolutionSource: "https://servel.cl.evil.test/resultados" },
      { resolutionSource: "javascript:alert(1)" }
    ]
  });
  assert.equal(sources.status, "available");
  assert.equal(sources.items.length, 1);
  assert.equal(sources.items[0].country, "CL");
});

test("does not classify Ethiopia as crypto because it contains eth", () => {
  const market = normalizeMarket({
    question: "Will the Prime Minister of Ethiopia win the elections?",
    outcomes: '["Yes", "No"]',
    outcomePrices: '["0.5", "0.5"]'
  });
  assert.equal(market.category, "Politics");
});

test("uses Gamma sports metadata before keyword classification", () => {
  const market = normalizeMarket({
    question: "New York vs Philadelphia",
    sportsMarketType: "moneyline",
    outcomes: '["New York", "Philadelphia"]',
    outcomePrices: '["0.4", "0.6"]'
  });
  assert.equal(market.category, "Sports");
});

test("calculates an explainable confidence score from free public metrics", () => {
  const confidence = calculateConfidence({
    liquidityNum: 1000000,
    volume24hr: 250000,
    spread: 0.01,
    oneDayPriceChange: 0.01,
    competitive: 0.9
  });
  assert.equal(confidence.score, 96);
  assert.equal(confidence.level, "high");
  assert.equal(confidence.coverage, 100);
  assert.deepEqual(confidence.factors.map(factor => factor.key), [
    "liquidity", "activity", "spread", "stability", "competition"
  ]);
});

test("renormalizes confidence when optional market metrics are missing", () => {
  const confidence = calculateConfidence({ liquidityNum: 1000000 });
  assert.equal(confidence.score, 100);
  assert.equal(confidence.coverage, 25);
  assert.equal(confidence.factors.length, 1);
});

test("keeps absent metrics distinct from real zero values", () => {
  const absent = normalizeMarket({ question: "No observations", outcomes: '["Yes", "No"]', outcomePrices: "[]" });
  const zero = normalizeMarket({
    question: "Observed zero", outcomes: '["Yes", "No"]', outcomePrices: '["0", "1"]',
    volumeNum: 0, volume24hr: 0, liquidityNum: 0, spread: 0
  });
  assert.equal(absent.probability, null);
  assert.equal(absent.volume, null);
  assert.equal(absent.liquidity, null);
  assert.equal(absent.confidence.score, null);
  assert.equal(absent.confidence.level, "unknown");
  assert.equal(absent.gbm.reason, "missing_price");
  assert.equal(absent.signalDossier.status, "insufficient_data");
  assert.equal(zero.probability, 0);
  assert.equal(zero.volume, 0);
  assert.equal(zero.liquidity, 0);
  assert.equal(zero.spread, 0);
});

test("builds a verifiable signal dossier with provenance and explicit triggers", () => {
  const market = normalizeMarket({
    ...RAW_MARKET, oneDayPriceChange: 0.08, spread: 0.06, bestBid: 0.58, bestAsk: 0.64,
    competitive: 0.8
  });
  assert.equal(market.signalDossier.status, "attention");
  assert.deepEqual(market.signalDossier.triggers.map(trigger => trigger.code), ["price_move_24h", "wide_spread"]);
  assert.equal(market.signalDossier.provenance.marketId, "0xabc");
  assert.equal(market.signalDossier.provenance.source, "gamma");
  assert.ok(market.signalDossier.evidence.some(item => item.kind === "model"));
});

test("builds intelligence only from observed Gamma metrics", () => {
  const intelligence = calculateIntelligence({
    oneHourPriceChange: "0.01",
    oneDayPriceChange: "0.05",
    oneWeekPriceChange: "-0.03",
    volume24hr: 50000,
    liquidityNum: 25000
  }, 0.6);

  assert.deepEqual(intelligence.points, [
    { hoursAgo: 168, probability: 0.63 },
    { hoursAgo: 24, probability: 0.5499999999999999 },
    { hoursAgo: 1, probability: 0.59 },
    { hoursAgo: 0, probability: 0.6 }
  ]);
  assert.equal(intelligence.activityRatio, 2);
  assert.equal(intelligence.source, "gamma");
  assert.equal(Object.hasOwn(intelligence, "whaleShare"), false);
  assert.equal(Object.hasOwn(intelligence, "external"), false);
});

test("reports unavailable intelligence instead of inventing values", () => {
  const intelligence = calculateIntelligence({}, 0.42);
  assert.deepEqual(intelligence.points, [{ hoursAgo: 0, probability: 0.42 }]);
  assert.equal(intelligence.change24h, null);
  assert.equal(intelligence.activityRatio, null);
  assert.equal(intelligence.activityScore, null);
  assert.equal(intelligence.activityLevel, "unknown");
});

test("calculates top-wallet concentration per outcome against open interest", () => {
  const concentration = calculateWalletConcentration([
    { token: "yes-token", holders: [
      { proxyWallet: "0xA", amount: 20 },
      { proxyWallet: "0xa", amount: 5 },
      { proxyWallet: "0xB", amount: 15 },
      { proxyWallet: "0xC", amount: 10 }
    ] },
    { token: "no-token", holders: [{ proxyWallet: "0xD", amount: 30 }] }
  ], 100, { clobTokenIds: ["yes-token", "no-token"], outcomes: ["Yes", "No"], negRisk: false });
  assert.equal(concentration.status, "available");
  assert.equal(concentration.outcomes[0].sampleSize, 3);
  assert.equal(concentration.outcomes[0].top1Share, 0.25);
  assert.equal(concentration.outcomes[0].top5Share, 0.5);
  assert.equal(concentration.marketTop5Share, 0.5);
});

test("does not publish concentration with an invalid denominator or negative-risk market", () => {
  const market = { clobTokenIds: ["yes-token"], outcomes: ["Yes"], negRisk: false };
  assert.equal(calculateWalletConcentration([], 0, market).status, "unavailable");
  assert.equal(calculateWalletConcentration([], 100, { ...market, negRisk: true }).status, "unsupported_market_type");
  assert.equal(calculateWalletConcentration([
    { token: "yes-token", holders: [{ proxyWallet: "0xA", amount: 102 }] }
  ], 100, market).status, "inconsistent");
});

test("runs deterministic GBM paths in log-odds space", () => {
  const raw = {
    conditionId: "gbm-market",
    endDate: "2027-07-26T00:00:00Z",
    oneDayPriceChange: 0.03,
    oneWeekPriceChange: -0.02,
    spread: 0.01,
    bestBid: 0.59,
    bestAsk: 0.60
  };
  const now = Date.parse("2026-07-26T00:00:00Z");
  const first = calculateGbmProjection(raw, 0.6, now);
  const second = calculateGbmProjection(raw, 0.6, now);

  assert.deepEqual(first, second);
  assert.equal(first.status, "available");
  assert.equal(first.model, "gbm_log_odds");
  assert.equal(first.paths, 1000);
  assert.equal(first.horizonDays, 365);
  assert.equal(first.calibration, "gamma");
  assert.ok(first.p05 < first.median);
  assert.ok(first.median < first.p95);
  assert.ok(first.mean > 0 && first.mean < 1);
});

test("marks GBM assumptions and short-term exclusions explicitly", () => {
  const now = Date.parse("2026-07-26T00:00:00Z");
  const assumed = calculateGbmProjection({ id: "assumed", endDate: "2026-08-26T00:00:00Z" }, 0.5, now);
  const shortTerm = calculateGbmProjection({ id: "short", endDate: "2026-07-30T00:00:00Z" }, 0.5, now);

  assert.equal(assumed.status, "available");
  assert.equal(assumed.calibration, "assumed");
  assert.deepEqual(assumed.volatilitySources, ["default_assumption"]);
  assert.equal(shortTerm.status, "unavailable");
  assert.equal(shortTerm.reason, "short_term_market");
});

test("fetches without network and clamps the internal limit", async () => {
  const calls = [];
  const fakeFetch = async (url, options) => {
    calls.push({ url: String(url), options });
    return { ok: true, json: async () => [RAW_MARKET] };
  };
  const markets = await fetchMarkets(999, 300, fakeFetch);
  assert.equal(markets.length, 1);
  assert.match(calls[0].url, /limit=100/);
  assert.match(calls[0].url, /offset=300/);
  assert.equal(calls[0].options.signal.aborted, false);
});

test("enriches markets from batched Polymarket Data API responses", async () => {
  const conditionId = `0x${"a".repeat(64)}`;
  const calls = [];
  const fakeFetch = async url => {
    const href = String(url);
    calls.push(href);
    if (href.startsWith("https://gamma-api.polymarket.com")) {
      return { ok: true, json: async () => [{ ...RAW_MARKET, conditionId, clobTokenIds: '["yes-token","no-token"]' }] };
    }
    if (href.startsWith("https://data-api.polymarket.com/oi")) {
      return { ok: true, json: async () => [{ market: conditionId, value: 100 }] };
    }
    return { ok: true, json: async () => [
      { token: "yes-token", holders: [{ proxyWallet: "0xA", amount: 40 }] },
      { token: "no-token", holders: [{ proxyWallet: "0xB", amount: 25 }] }
    ] };
  };
  const markets = await fetchMarkets(10, 0, fakeFetch);
  assert.equal(calls.length, 3);
  assert.equal(markets.sources.dataApi, "available");
  assert.equal(markets[0].marketStructure.openInterest.value, 100);
  assert.equal(markets[0].marketStructure.walletConcentration.marketTop5Share, 0.4);
  assert.ok(markets[0].signalDossier.evidence.some(item => item.key === "walletConcentration"));
});

test("keeps Gamma markets when supplemental analytics fail", async () => {
  const conditionId = `0x${"b".repeat(64)}`;
  const fakeFetch = async url => {
    if (String(url).startsWith("https://gamma-api.polymarket.com")) {
      return { ok: true, json: async () => [{ ...RAW_MARKET, conditionId, clobTokenIds: '["yes-token","no-token"]' }] };
    }
    throw new Error("analytics offline");
  };
  const markets = await fetchMarkets(10, 0, fakeFetch);
  assert.equal(markets.length, 1);
  assert.equal(markets.sources.dataApi, "unavailable");
  assert.equal(markets[0].marketStructure.openInterest.status, "unavailable");
});

test("wraps network errors in a safe domain error", async () => {
  const offlineFetch = async () => { throw new Error("private upstream detail"); };
  await assert.rejects(fetchMarkets(10, 0, offlineFetch), MarketDataError);
});

test("rejects a non-array Gamma payload", async () => {
  const badFetch = async () => ({ ok: true, json: async () => ({ bad: true }) });
  await assert.rejects(fetchMarkets(10, 0, badFetch), MarketDataError);
});

test("parses and validates public pagination", () => {
  assert.deepEqual(parsePagination("/api/markets?limit=25&offset=50"), { limit: 25, offset: 50 });
  for (const path of [
    "/api/markets?limit=nope",
    "/api/markets?limit=0",
    "/api/markets?limit=101",
    "/api/markets?offset=-1",
    "/api/markets?offset=nope"
  ]) {
    assert.throws(() => parsePagination(path), RangeError);
  }
});

test("local web server dispatches API routes instead of returning static 404s", async () => {
  const json = payload => (request, response) => {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify(payload));
  };
  const server = createWebServer({
    markets: json({ markets: [] }),
    projection: json({ symbol: "TEST" })
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address();
    const [home, markets, projection] = await Promise.all([
      fetch(`http://127.0.0.1:${port}/`),
      fetch(`http://127.0.0.1:${port}/api/markets?limit=10&offset=0`),
      fetch(`http://127.0.0.1:${port}/api/projection?symbol=AAPL`)
    ]);
    assert.equal(home.status, 200);
    assert.match(home.headers.get("content-type"), /text\/html/);
    assert.deepEqual(await markets.json(), { markets: [] });
    assert.deepEqual(await projection.json(), { symbol: "TEST" });
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

const watch = require("../web/assets/watch");

test("watch settings preserve legacy defaults and validate each threshold", () => {
  assert.deepEqual(watch.thresholds(), { price: 3, activity: 70, spread: 5 });
  assert.deepEqual(watch.thresholds({ price: 0, activity: 101, spread: 2 }), { price: 3, activity: 70, spread: 2 });
});

test("watch compares consecutive prices and only fires on upward activity and spread crossings", () => {
  const record = { snapshot: { probability: 0.3, activityScore: 69, spread: 0.04 } };
  const current = { probability: 0.27, activityScore: 70, spread: 0.05 };
  const first = watch.evaluate(record, current, "t1");
  assert.deepEqual(first.events.map(event => event.code), ["wide_spread", "activity_pressure", "probability_delta"]);
  assert.deepEqual(watch.evaluate(first, current, "t2").events, first.events);
  const custom = watch.evaluate({ ...record, rules: { price: 4, activity: 71, spread: 6 } }, current, "t1");
  assert.deepEqual(custom.events, []);
});

test("watch skips missing comparisons and ignores older observations", () => {
  const current = { probability: 0.7, spread: 0.1, activityScore: 90, sourceUpdatedAt: "2026-01-02" };
  const first = watch.evaluate({ id: "legacy" }, current, "t1");
  assert.deepEqual(first.events, []);
  assert.equal(watch.evaluate(first, { probability: 0.1, sourceUpdatedAt: "2026-01-01" }, "t2"), first);
  const missing = watch.evaluate(first, { probability: null, spread: null, activityScore: null }, "t3");
  assert.deepEqual(watch.evaluate(missing, current, "t4").events, []);
});

test("watch caps history and deduplicates events for the same source reading", () => {
  const events = Array.from({ length: 20 }, (_, i) => ({ fingerprint: String(i) }));
  const record = { snapshot: { probability: 0.1 }, events };
  const current = { probability: 0.3, sourceUpdatedAt: "2026-01-01" };
  const updated = watch.evaluate(record, current, "t1");
  assert.equal(updated.events.length, 20);
  assert.equal(updated.events.at(-1).fingerprint, "18");
  assert.equal(events[0].fingerprint, "0");
  assert.deepEqual(watch.evaluate({ ...updated, snapshot: record.snapshot }, current, "t2").events, updated.events);
});

const { parseConfig, readMarkets, checkMarket, notifier } = require("../scripts/watch_markets");
const watchId = "0x" + "a".repeat(64);
const watchConfig = { id: watchId, rules: { price: 2, activity: 70, spread: 5 } };

test("monitor exports identifiers and saved rules only and rejects malformed inputs", () => {
  const config = watch.exportRules([{ ...watchConfig, events: ["private"], question: "private" }]);
  assert.deepEqual(parseConfig(config), [watchConfig]);
  assert.throws(() => parseConfig({ version: 1, markets: [watchConfig, watchConfig] }));
  assert.throws(() => parseConfig({ version: 1, markets: [{ id: watchId, rules: {} }] }));
  assert.throws(() => watch.exportRules([{ id: "bad" }]));
});

test("monitor requests specific markets and checks identity before evaluation", async () => {
  const other = "0x" + "b".repeat(64);
  const rows = await readMarkets([watchConfig, { id: other }], async url => {
    assert.deepEqual(url.searchParams.getAll("condition_ids"), [watchId, other]);
    return Response.json([{ ...RAW_MARKET, conditionId: other }]);
  });
  assert.equal(rows.has(watchId), false);
  await assert.rejects(checkMarket(watchConfig, null, rows.get(other), assert.fail), /sin lectura/);
});

test("monitor establishes a baseline, reports a crossing once and resumes from JSON", async () => {
  const raw = { ...RAW_MARKET, conditionId: watchId };
  const initial = await checkMarket(watchConfig, null, raw, assert.fail);
  const next = { ...raw, outcomePrices: "[0.65,0.35]", updatedAt: "2026-07-26T12:35:00Z" };
  const messages = [];
  const saved = await checkMarket(watchConfig, initial, next, message => messages.push(message));
  assert.equal(messages.length, 1);
  assert.match(messages[0], /\+2 pp/);
  await checkMarket(watchConfig, JSON.parse(JSON.stringify(saved)), next, assert.fail);
  assert.equal(initial.events.length, 0);
});

test("Telegram requires both settings and does not expose credentials on failure", async () => {
  const env = { PELE_TELEGRAM_TOKEN: "secret", PELE_TELEGRAM_CHAT_ID: "123" };
  assert.throws(() => notifier({ PELE_TELEGRAM_TOKEN: "secret" }));
  const send = notifier(env, async url => { throw new Error(url); });
  await assert.rejects(send("message"), { message: "Telegram no confirmó la entrega." });
  let payload;
  await notifier(env, async (_, options) => {
    payload = JSON.parse(options.body);
    return Response.json({ ok: true });
  })("sample");
  assert.equal(payload.chat_id, "123");
  assert.equal(payload.text, "sample");
});

test("the GBM projection does not predict a direction", () => {
  const now = Date.parse("2026-07-26T00:00:00Z");
  for (const probability of [0.1, 0.35, 0.5, 0.8]) {
    // Average over independent seeds: 40,000 paths, standard error below 0.003.
    const means = Array.from({ length: 40 }, (_, index) => calculateGbmProjection({
      conditionId: `seed-${index}`, endDate: "2027-07-26T00:00:00Z", oneWeekPriceChange: 0.02
    }, probability, now).mean);
    const mean = means.reduce((sum, value) => sum + value, 0) / means.length;
    assert.ok(Math.abs(mean - probability) < 0.012, `${probability} -> ${mean}`);
  }
});

const ID = `0x${"c".repeat(64)}`;

test("publishes fees, outcome tokens and final resolutions per market", () => {
  const market = normalizeMarket({ ...RAW_MARKET, conditionId: ID, feesEnabled: true, feeSchedule: { rate: 0.05, exponent: 1 }, events: [{ id: 9, slug: "e" }] });
  assert.equal(market.fees.rate, 0.05);
  assert.equal(market.eventId, "9");
  assert.deepEqual(market.outcomePrices, [0.63, 0.37]);
  assert.equal(market.resolution.status, "pending");
  const closed = { ...RAW_MARKET, closed: true, outcomePrices: '["1", "0"]' };
  assert.equal(normalizeMarket(closed).resolution.status, "pending");
  assert.deepEqual(normalizeMarket({ ...closed, umaResolutionStatus: "resolved" }).resolution, { status: "resolved", payouts: [1, 0] });
  assert.equal(normalizeMarket({ ...closed, umaResolutionStatus: "resolved", outcomePrices: '["0.98", "0.05"]' }).resolution.status, "inconsistent");
  // v2 markets use another field and may settle at the last fair market price.
  const v2 = { ...closed, version: "v2", resolutionStatus: "resolved" };
  assert.deepEqual(normalizeMarket(v2).resolution.payouts, [1, 0]);
  assert.deepEqual(normalizeMarket({ ...v2, outcomePrices: '["0.64", "0.36"]' }).resolution.payouts, [0.64, 0.36]);
  assert.equal(normalizeMarket({ ...v2, resolutionStatus: "active" }).resolution.status, "pending");
  assert.equal(normalizeMarket({ ...v2, closed: false }).resolution.status, "pending");
});

test("groups narrow tags under their broad category", () => {
  const tags = labels => labels.map(label => ({ label }));
  assert.equal(normalizeMarket({ ...RAW_MARKET, category: null, tags: tags(["Cuba", "World", "Politics"]) }).category, "Politics");
  assert.equal(normalizeMarket({ ...RAW_MARKET, category: null, tags: tags(["Chess"]) }).category, "Chess");
  assert.equal(normalizeMarket(RAW_MARKET).fees.status, "unavailable");
});

test("looks up open and closed markets by id and ignores unrequested rows", async () => {
  const calls = [];
  const markets = await fetchMarketsById([ID], async url => {
    calls.push(url.searchParams.get("closed"));
    return { ok: true, json: async () => url.searchParams.get("closed") === "true" ? [{ ...RAW_MARKET, conditionId: ID }, RAW_MARKET] : [] };
  });
  assert.deepEqual(calls.sort(), ["false", "true"]);
  assert.deepEqual(markets.map(market => market.conditionId), [ID]);
  assert.deepEqual(parseIds(`/api/markets?ids=${ID},${ID.toUpperCase().replace("0X", "0x")}`), [ID]);
  assert.equal(parseIds("/api/markets"), null);
  for (const ids of ["", "1", `${ID},x`]) assert.throws(() => parseIds(`/api/markets?ids=${ids}`), RangeError);
});

test("normalises order books and rejects inconsistent ones", async () => {
  const reply = (payload, status = 200) => async () => ({ ok: status === 200, status, json: async () => payload });
  const raw = { asset_id: "12", timestamp: "1766900000000", bids: [{ price: "0.4", size: "5" }, { price: "0.45", size: "1" }], asks: [{ price: "0.6", size: "5" }, { price: "0.5", size: "1" }] };
  const book = await fetchOrderBook("12", reply(raw));
  assert.equal(book.bids[0].price, 0.45);
  assert.equal(book.asks[0].price, 0.5);
  assert.equal((await fetchOrderBook("12", reply({}, 404))).status, "unavailable");
  for (const bad of [{ ...raw, asset_id: "13" }, { ...raw, asks: [{ price: "0.3", size: "1" }] }, { ...raw, bids: null }, {}]) {
    await assert.rejects(fetchOrderBook("12", reply(bad)), MarketDataError);
  }
  await assert.rejects(fetchOrderBook("12", reply({}, 500)), MarketDataError);
});

test("price history keeps intervals only and never the settlement", async () => {
  const urls = [];
  const reply = (payload, status = 200) => async url => { urls.push(url); return { ok: status === 200, status, json: async () => payload }; };
  const row = (timestamp, price, resolution_seconds = 1800) => ({ timestamp, price, resolution_seconds });
  const history = await fetchPriceHistory("12", "1w", reply({ data: [row(3600, 0.5), row(1800, 0.4), row(5400, "0.6"), row(7200, 1.2), row(9000, 1, 0)] }));
  assert.deepEqual(history.points, [[1800, 0.4], [3600, 0.5]]);
  assert.equal(history.resolutionSeconds, 1800);
  assert.equal(urls[0].searchParams.get("interval"), "1w");
  assert.equal(urls[0].searchParams.get("bucket_seconds"), "1800");
  assert.equal((await fetchPriceHistory("12", "1d", reply({ data: [] }))).status, "unavailable");
  // The full range arrives hours late: the last day completes it without overlap.
  const full = await fetchPriceHistory("12", "max", async url => reply({ data: url.searchParams.get("interval") === "max" ? [row(0, 0.2, 10800), row(10800, 0.3, 10800)] : [row(9000, 0.9), row(12600, 0.4)] })(url));
  assert.deepEqual(full.points, [[0, 0.2], [10800, 0.3], [12600, 0.4]]);
  for (const bad of [reply({}, 503), reply({}), reply(null)]) await assert.rejects(fetchPriceHistory("12", "1d", bad), MarketDataError);
});

test("the history endpoint validates its parameters", async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  let status = 200;
  globalThis.fetch = async () => ({ ok: status === 200, status, json: async () => ({ data: [{ timestamp: 1, price: 0.4, resolution_seconds: 300 }, { timestamp: 301, price: 0.5, resolution_seconds: 300 }] }) });
  const call = async (url, method = "GET") => {
    const response = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, end(body) { this.body = JSON.parse(body); } };
    await require("../api/history")({ url, method }, response);
    return response;
  };
  assert.equal((await call("/api/history?token=1&range=1d")).body.points.length, 2);
  for (const query of ["", "?token=x", "?token=1&range=2d", "?token=1&range=constructor"]) assert.equal((await call(`/api/history${query}`)).statusCode, 400);
  assert.equal((await call("/api/history?token=1", "POST")).statusCode, 405);
  status = 500;
  const failed = await call("/api/history?token=1");
  assert.equal(failed.statusCode, 502);
  assert.equal(failed.headers["Cache-Control"], "no-store");
});
