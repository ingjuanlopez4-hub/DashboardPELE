"use strict";

/*
 * Browser flow against the real handlers. Upstream responses are SYNTHETIC
 * fixtures: this proves the application, not the providers' live contracts.
 * Run with `npm run test:e2e`; needs the `playwright` package and Chromium.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { chromium, devices } = require("playwright");

const id = digit => `0x${digit.repeat(64)}`;
const inDays = days => new Date(Date.now() + days * 86400000).toISOString();
const upstream = { resolved: false, booksDown: false, ratesDown: false, historyDown: false, cheap: false, requests: 0 };

function gammaMarket(digit, question, extra = {}) {
  return {
    id: digit, conditionId: id(digit), question, slug: `m-${digit}`, category: "Economy",
    description: "Se resuelve Sí si la fuente oficial lo confirma antes del cierre. <img src=x onerror=alert(1)>",
    outcomes: '["Yes","No"]', outcomePrices: '["0.50","0.50"]', clobTokenIds: `["${digit}1","${digit}2"]`,
    volumeNum: 2e6, volume24hr: 3e5, liquidityNum: 4e5, spread: 0.01, bestBid: 0.49, bestAsk: 0.5, orderMinSize: 5, orderPriceMinTickSize: 0.01,
    oneDayPriceChange: 0.06, oneWeekPriceChange: -0.02, competitive: 0.9, active: true, closed: false, acceptingOrders: true,
    updatedAt: new Date().toISOString(), endDate: inDays(40), feesEnabled: true, feeSchedule: { rate: 0.05, exponent: 1, takerOnly: true },
    events: [{ id: `e${digit}`, slug: `m-${digit}` }], ...extra
  };
}

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, options) => {
  const url = new URL(String(input));
  const json = (payload, status = 200) => new Response(JSON.stringify(payload), { status });
  if (url.hostname === "127.0.0.1") return realFetch(input, options);
  upstream.requests += 1;
  if (url.hostname === "gamma-api.polymarket.com") {
    const first = gammaMarket("1", "¿Bajará la tasa de referencia en marzo?", upstream.resolved ? { closed: true, active: false, umaResolutionStatus: "resolved", outcomePrices: '["1","0"]' } : upstream.cheap ? { bestBid: 0.29, bestAsk: 0.3 } : {});
    const all = [first, gammaMarket("2", "¿Superará la inflación el 4 % este año?", { feesEnabled: undefined, feeSchedule: undefined })];
    const ids = url.searchParams.getAll("condition_ids");
    return json(ids.length ? all.filter(market => ids.includes(market.conditionId) && String(market.closed) === url.searchParams.get("closed")) : all);
  }
  if (url.hostname === "clob.polymarket.com") {
    if (upstream.booksDown) return json({}, 503);
    return json({ asset_id: url.searchParams.get("token_id"), timestamp: String(Date.now()), bids: [{ price: "0.48", size: "900" }, { price: "0.49", size: "500" }], asks: [{ price: "0.51", size: "800" }, { price: "0.50", size: "500" }] });
  }
  if (url.hostname === "data-api.polymarket.com" && url.pathname === "/v2/prices-history") {
    if (upstream.historyDown) return json({}, 503);
    const width = Number(url.searchParams.get("bucket_seconds"));
    const end = Math.floor(Date.now() / 1000);
    // A month of small moves, so that six-hour changes exist, and a final rise.
    const count = url.searchParams.get("interval") === "1m" ? 1440 : 100;
    const data = Array.from({ length: count }, (_, index) => ({ timestamp: end - (count - index) * width, price: 0.3 + (index < count - 100 ? Math.floor(index / 12) % 5 / 1000 : (index - count + 100) / 500), resolution_seconds: width }));
    return json({ data: [...data, { timestamp: end, price: 1, resolution_seconds: 0 }] });
  }
  if (url.hostname === "query1.finance.yahoo.com") {
    if (upstream.ratesDown) return json({}, 503);
    const seconds = Math.floor(Date.now() / 1000);
    const timestamp = Array.from({ length: 40 }, (_, index) => seconds - (40 - index) * 86400);
    const symbol = decodeURIComponent(url.pathname.split("/").at(-1));
    if (symbol === "BTC-USD") {
      return json({ chart: { result: [{ timestamp, meta: { currency: "USD", exchangeTimezoneName: "UTC" }, indicators: { quote: [{ close: timestamp.map((_, index) => 100 + index) }] } }] } });
    }
    return json({ chart: { result: [{ timestamp, meta: { regularMarketPrice: 20, regularMarketTime: seconds, currency: "MXN" }, indicators: { quote: [{ close: timestamp.map((_, index) => 20 + Math.sin(index)) }] } }] } });
  }
  return json([]);
};

const { createWebServer } = require("../../scripts/web_server");

async function noOverflow(page, label) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= 0, `${label}: ${overflow}px of horizontal overflow`);
}

for (const [name, context] of [
  ["desktop", { viewport: { width: 1280, height: 900 } }], ["tablet", { viewport: { width: 820, height: 1180 } }],
  ["android", devices["Pixel 7"]], ["small", { viewport: { width: 320, height: 640 } }]
]) {
  test(`analyse, simulate, settle and review on ${name}`, async () => {
    Object.assign(upstream, { resolved: false, booksDown: false, ratesDown: false, historyDown: false, cheap: false });
    const server = createWebServer();
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const browser = await chromium.launch();
    try {
      const page = await (await browser.newContext({ ...context, acceptDownloads: true })).newPage();
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      page.on("console", message => /Content.Security.Policy/i.test(message.text()) && errors.push(message.text()));
      page.on("dialog", dialog => { errors.push("unexpected dialog"); dialog.dismiss(); });
      const shot = async step => process.env.PELE_SHOTS && page.screenshot({ path: `${process.env.PELE_SHOTS}/${name}-${step}.png`, fullPage: true });
      const base = `http://127.0.0.1:${server.address().port}`;
      await page.route(/fonts\.(googleapis|gstatic)\.com/, route => route.abort());

      await page.goto(base);
      await page.locator(".market-card").first().waitFor();
      assert.equal(await page.locator(".market-card").count(), 2);
      await noOverflow(page, "center");
      await shot("1-centro");

      await page.locator("#assets-layer > summary").click();
      await page.fill('#assets-form [name="symbols"]', "WALMEX.MX");
      await page.click("#assets-form button");
      await page.getByText("Escribe de 2 a 5 símbolos").waitFor();
      await page.fill('#assets-form [name="symbols"]', "MXN=X, BTC-USD");
      await page.click("#assets-form button");
      await page.getByText("40 sesiones comunes").waitFor();
      const assets = await page.locator("#assets-results").innerText();
      assert.match(assets, /cotiza en MXN/);
      assert.match(assets, /\+39 %/);
      // One dollar in pesos, converted back to dollars, never moves.
      assert.match(assets, /no varía en esta moneda/);
      await noOverflow(page, "asset comparison");
      await shot("1b-activos");
      upstream.ratesDown = true;
      await page.click("#assets-form button");
      await page.locator("#assets-status").getByText("Yahoo no responde").waitFor();
      assert.equal(await page.locator("#assets-results").isHidden(), true);
      upstream.ratesDown = false;

      // A market without a published fee is never evaluated as free.
      await page.goto(`${base}/#analizar/${id("2")}`);
      await page.locator('.verdict[data-status="INSUFFICIENT_DATA"]').waitFor();
      assert.match(await page.locator(".verdict").innerText(), /comisión/);

      await page.goto(`${base}/#centro`);
      await page.locator(".market-card").filter({ hasText: "tasa de referencia" }).locator(".analyze-link").click();
      await page.locator('.verdict[data-status="WATCH"]').waitFor();
      assert.equal(await page.locator("#ticket-simulate").isDisabled(), true);
      const readout = page.locator("#history .chart-readout");
      await readout.waitFor();
      assert.match(await readout.innerText(), /49,8/);
      await page.locator("#history svg").focus();
      await page.keyboard.press("Home");
      assert.match(await readout.innerText(), /30/);
      upstream.historyDown = true;
      await page.locator("#history-range").getByText("1 día").click();
      await page.getByText("El historial no responde").waitFor();
      upstream.historyDown = false;
      await page.locator("#history").getByRole("button", { name: "Reintentar" }).click();
      await page.getByText("Un precio cada 5 min").waitFor();
      // An estimate below the price becomes an alert, once, when the price falls.
      await page.fill('[name="probability"]', "45");
      await page.locator('.verdict[data-status="REJECT"]').waitFor();
      await page.click("#ticket-record");
      await page.getByText("Decisión registrada sin operar").waitFor();
      await page.goto(`${base}/#centro`);
      await page.reload();
      const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem("pele-decision-alerts-v1") || "null"));
      await page.waitForFunction(() => Object.values(JSON.parse(localStorage.getItem("pele-decision-alerts-v1") || "null")?.active || {}).length > 2);
      assert.deepEqual((await stored()).events, []);
      upstream.cheap = true;
      await page.reload();
      await page.locator("#decision-alerts").getByText("Retorno esperado de").waitFor();
      await page.reload();
      await page.locator("#decision-alerts").getByText("Retorno esperado de").waitFor();
      await page.waitForFunction(() => document.querySelector("#portfolio-status").textContent.includes("Última actualización"));
      assert.equal((await stored()).events.length, 1);
      await noOverflow(page, "alerts");
      await shot("1c-avisos");
      await page.click("#alert-clear");
      await page.getByText("Sin avisos.").waitFor();
      upstream.cheap = false;
      await page.goto(`${base}/#analizar/${id("1")}`);
      await page.reload();
      await page.locator('.verdict[data-status="WATCH"]').waitFor();
      await page.fill('[name="probability"]', "70");
      await page.locator('.verdict[data-status="ANALYZE"]').waitFor();
      await page.fill('#ticket [name="capital"]', "500");
      await page.locator('.verdict[data-status="RISK_BLOCKED"]').waitFor();
      assert.equal(await page.locator("#ticket-simulate").isDisabled(), true);
      await page.fill('#ticket [name="capital"]', "20");
      await page.fill('[name="note"]', "Prueba automatizada");
      await noOverflow(page, "analyzer");
      await shot("2-analizador");
      await page.click("#ticket-simulate");
      await page.getByText("Compra simulada registrada").waitFor();
      // The next simulation no longer counts on the contracts just bought.
      await page.getByText("ya tomó de estas órdenes").waitFor();
      await page.selectOption('#ticket [name="type"]', "limit");
      await page.getByText("Precio límite, de 0,01 en 0,01").waitFor();
      await page.fill('[name="limit"]', "0.505");
      assert.equal(await page.locator("#ticket-simulate").isDisabled(), true);
      await page.fill('[name="limit"]', "0.45");
      assert.equal(await page.locator("#ticket-simulate").isDisabled(), false);
      assert.doesNotMatch(await page.locator("#analysis").innerText(), /perdería -/);
      await noOverflow(page, "limit order");
      await shot("2b-limite");
      // One contract is under the minimum of five.
      await page.fill('#ticket [name="capital"]', "1");
      await page.getByText("mínimo 5 contratos").first().waitFor();
      await page.selectOption('#ticket [name="type"]', "market");

      await page.click('.views a[href="#portafolio"]');
      await page.locator("#portfolio").getByRole("button", { name: /Vender/ }).waitFor();
      await noOverflow(page, "portfolio");
      await shot("3-portafolio");
      await page.reload();
      await page.locator("#portfolio").getByRole("button", { name: /Vender/ }).waitFor();
      const single = await page.evaluate(() => {
        const saved = localStorage.getItem("pele-paper-v1");
        const next = JSON.parse(saved);
        next.positions.push({ ...next.positions[0], id: "twin", tokenId: "21", conditionId: next.positions[0].conditionId.replaceAll("1", "2"), eventId: "e2", question: "Otro evento", cost: 90 });
        localStorage.setItem("pele-paper-v1", JSON.stringify(next));
        return saved;
      });
      await page.reload();
      await page.getByText("Cuentan como una sola apuesta").waitFor();
      await noOverflow(page, "correlated positions");
      await shot("3b-correlacion");
      await page.evaluate(saved => localStorage.setItem("pele-paper-v1", saved), single);
      await page.reload();

      await page.selectOption("#portfolio-currency", "MXN");
      await page.getByText("20 MXN por USD").waitFor();
      assert.match(await page.locator("#portfolio").innerText(), /MXN/);
      await noOverflow(page, "portfolio in MXN");
      await shot("4-portafolio-mxn");
      upstream.ratesDown = true;
      await page.reload();
      await page.getByText("Sin tipo de cambio reciente").waitFor();
      assert.doesNotMatch(await page.locator("#portfolio").innerText(), /MXN/);

      upstream.booksDown = true;
      await page.click("#portfolio-refresh");
      await page.getByText("no respondieron").waitFor();
      upstream.booksDown = false;

      upstream.resolved = true;
      await page.click("#portfolio-refresh");
      await page.getByText("Sin posiciones abiertas.").waitFor();
      const state = await page.evaluate(() => JSON.parse(localStorage.getItem("pele-paper-v1")));
      assert.deepEqual(state.trades.map(trade => trade.kind), ["BUY", "SETTLE"]);
      assert.ok(state.cash > 1015 && state.cash < 1020, String(state.cash));
      assert.deepEqual(state.decisions.map(item => item.result.payout), [1, 1]);
      assert.match(await page.locator("#portfolio").innerText(), /Muestra insuficiente: 1 de 30/);
      // A pending order must not buy while losses block new purchases.
      const pending = await page.evaluate(() => {
        const key = "pele-paper-v1";
        const saved = localStorage.getItem(key);
        const next = JSON.parse(saved);
        const { conditionId, eventId, question, category, outcome, tokenId } = next.trades[0];
        next.orders = [{ id: "late", status: "open", conditionId, eventId, question, category, outcome, tokenId, outcomeIndex: 0, limitPrice: 0.6, reserved: 10, fills: 0, fees: { status: "available", rate: 0, exponent: 1 }, at: new Date().toISOString() }];
        next.cash -= 10;
        next.equity.push({ at: new Date().toISOString(), value: 2000 }, { at: new Date().toISOString(), value: 1000 });
        localStorage.setItem(key, JSON.stringify(next));
        return saved;
      });
      upstream.resolved = false;
      await page.reload();
      await page.getByText("En pausa: superaste un límite").waitFor();
      await page.waitForFunction(() => document.querySelector("#portfolio-status").textContent.includes("Última actualización"));
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("pele-paper-v1")).orders[0].fills), 0);
      await page.evaluate(saved => localStorage.setItem("pele-paper-v1", saved), pending);
      await page.reload();
      await page.locator("#portfolio").getByText("Muestra insuficiente").waitFor();
      const [download] = await Promise.all([page.waitForEvent("download"), page.click("#portfolio-csv")]);
      assert.equal(download.suggestedFilename(), "pele-operaciones-simuladas.csv");

      // The backup restores the same portfolio, also over a damaged one.
      const [copy] = await Promise.all([page.waitForEvent("download"), page.click("#portfolio-backup")]);
      const file = await copy.path();
      const before = await page.evaluate(() => localStorage.getItem("pele-paper-v1"));
      await page.evaluate(() => localStorage.setItem("pele-paper-v1", "{broken"));
      await page.reload();
      await page.locator("#import-portfolio > summary").click();
      const replace = page.getByRole("button", { name: "Reemplazar mi portafolio" });
      const wrong = JSON.stringify({ ...JSON.parse(before), cash: 5000 });
      await page.setInputFiles('#portfolio-import [name="file"]', { name: "x.json", mimeType: "application/json", buffer: Buffer.from(wrong) });
      await page.getByText("su efectivo no cuadra").waitFor();
      assert.equal(await replace.isDisabled(), true);
      await page.setInputFiles('#portfolio-import [name="file"]', { name: "pele.json", mimeType: "application/json", buffer: require("node:fs").readFileSync(file) });
      await page.getByText("Copia válida").waitFor();
      await noOverflow(page, "import");
      await shot("5-importar");
      assert.equal(await page.evaluate(() => localStorage.getItem("pele-paper-v1")), "{broken");
      await replace.click();
      await page.getByText("Portafolio importado.").waitFor();
      const restored = JSON.parse(await page.evaluate(() => localStorage.getItem("pele-paper-v1")));
      for (const key of ["cash", "trades", "decisions", "positions"]) assert.deepEqual(restored[key], JSON.parse(before)[key], key);

      await page.evaluate(() => localStorage.setItem("pele-paper-v1", "{broken"));
      await page.goto(`${base}/#centro`);
      await page.reload();
      await page.getByText("está dañado").waitFor();
      assert.equal(await page.evaluate(() => localStorage.getItem("pele-paper-v1")), "{broken");
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
      server.closeAllConnections();
      server.close();
    }
  });
}
