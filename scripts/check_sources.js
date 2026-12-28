"use strict";

/*
 * Compares live answers with what PELE assumes about each source. The tests use
 * synthetic answers, so only this notices that a provider changed its contract.
 * Exit code: 0 as expected, 1 something changed. A source that does not answer
 * is reported as unchecked, never as correct.
 */
const { fetchOrderBook, fetchPriceHistory, normalizeMarket } = require("../serverless/market-data");

const GAMMA = "https://gamma-api.polymarket.com/markets";
const SAMPLE = 20;

async function readMarkets(query, request) {
  const response = await request(`${GAMMA}?limit=${SAMPLE}&include_tag=true&${query}`, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`Gamma HTTP ${response.status}`);
  const rows = await response.json();
  if (!Array.isArray(rows) || !rows.length) throw new Error("Gamma no devolvió mercados");
  return rows.map(normalizeMarket);
}

/* Share of items that pass; a few odd markets are normal, many are a change. */
function share(name, items, test, minimum = 0.8) {
  const passed = items.filter(test).length;
  return { name, passed, total: items.length, ok: items.length > 0 && passed / items.length >= minimum };
}

const checkOpen = markets => [
  share("Dos contratos por mercado", markets, market => market.clobTokenIds.length === 2),
  share("Probabilidad entre 0 y 1", markets, market => market.probability >= 0 && market.probability <= 1 && market.probability !== null),
  share("Compra por debajo de venta", markets, market => market.bestBid !== null && market.bestAsk !== null && market.bestBid < market.bestAsk),
  share("Comisión publicada", markets, market => market.fees.status === "available"),
  // The bot and the backtest assume these two values.
  share("Comisión con exponente 1 y tasa hasta 0,05", markets.filter(market => market.fees.status === "available" && market.fees.rate > 0),
    market => market.fees.exponent === 1 && market.fees.rate <= 0.05, 1),
  share("Orden mínima y tick", markets, market => market.minimumOrderSize > 0 && market.tickSize > 0),
  share("Fecha de actualización", markets, market => Number.isFinite(Date.parse(market.updatedAt)))
];

const checkResolved = markets => [
  share("Pagos que suman 1", markets, market => market.resolution.status === "resolved"
    && Math.abs(market.resolution.payouts.reduce((sum, value) => sum + value, 0) - 1) < 1e-9)
];

async function checkContracts(markets, request) {
  const sample = markets.filter(market => market.clobTokenIds.length === 2).slice(0, 8);
  const settled = await Promise.all(sample.map(async market => {
    const token = market.clobTokenIds[market.yesIndex];
    const [book, history] = await Promise.allSettled([fetchOrderBook(token, request), fetchPriceHistory(token, "1d", request)]);
    return { market, book: book.value, history: history.value };
  }));
  const books = settled.filter(item => item.book?.status === "available" && item.book.asks.length);
  return [
    share("Libros leídos", settled, item => item.book),
    // Both are read seconds apart, so a small move is not an error.
    share("La venta del libro coincide con Gamma (±2 centavos)", books, ({ book, market }) => Math.abs(book.asks[0].price - market.bestAsk) <= 0.0200001),
    share("Hora del libro publicada", books, ({ book }) => Math.abs(Date.now() - Number(book.sourceTimestamp)) < 86400000),
    share("Historial de precios", settled, item => item.history?.status === "available"),
    share("El último precio está cerca del libro (±5 centavos)", books.filter(item => item.history?.status === "available"),
      ({ history, market }) => Math.abs(history.points.at(-1)[1] - market.probability) <= 0.05)
  ];
}

async function checkYahoo(request) {
  const response = await request("https://query1.finance.yahoo.com/v8/finance/chart/WALMEX.MX?interval=1d&range=1mo", {
    headers: { "User-Agent": "PELE-dashboard/1.0" }, signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error(`Yahoo HTTP ${response.status}`);
  const chart = (await response.json())?.chart?.result?.[0];
  const holds = (name, value) => ({ name, passed: Number(Boolean(value)), total: 1, ok: Boolean(value) });
  return [
    holds("Moneda", chart?.meta?.currency === "MXN"),
    holds("Zona horaria", chart?.meta?.exchangeTimezoneName === "America/Mexico_City"),
    holds("Cierres con fecha", chart?.timestamp?.length > 10 && chart.timestamp.length === chart.indicators?.quote?.[0]?.close?.length),
    holds("Cierre ajustado por dividendos", chart?.indicators?.adjclose?.[0]?.adjclose?.length === chart?.timestamp?.length)
  ];
}

async function run(request = fetch, log = console.log) {
  let markets = [];
  const groups = [
    ["Mercados abiertos (Gamma)", async () => checkOpen(markets = await readMarkets("closed=false&order=volume24hr&ascending=false", request))],
    ["Mercados resueltos (Gamma)", async () => checkResolved(await readMarkets("closed=true&order=closedTime&ascending=false&volume_num_min=10000", request))],
    ["Libros e historial (CLOB y Data API)", async () => markets.length ? checkContracts(markets, request) : Promise.reject(new Error("sin mercados"))],
    ["Yahoo Finance", async () => checkYahoo(request)]
  ];
  const outcome = { changed: 0, unchecked: 0 };
  for (const [name, check] of groups) {
    log(name);
    try {
      for (const result of await check()) {
        // An empty sample says nothing about the source.
        const mark = result.total === 0 ? "SIN COMPROBAR" : result.ok ? "OK" : "CAMBIO";
        if (mark === "CAMBIO") outcome.changed += 1;
        if (mark === "SIN COMPROBAR") outcome.unchecked += 1;
        log(`  ${mark}  ${result.name}: ${result.passed} de ${result.total}`);
      }
    } catch (error) {
      outcome.unchecked += 1;
      log(`  SIN COMPROBAR  ${error.message}`);
    }
  }
  return outcome;
}

if (require.main === module) {
  run().then(({ changed, unchecked }) => {
    console.log(`${changed} cambios, ${unchecked} sin comprobar`);
    // If nothing could be read, the check itself failed.
    process.exitCode = changed || unchecked >= 4 ? 1 : 0;
  });
}

module.exports = { checkOpen, checkResolved, run, share };
