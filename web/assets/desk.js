"use strict";

/* Decision center, opportunity analyzer and paper portfolio screens. */
(function exposeDesk(root) {
  const { PeleFinance: finance, PeleDecision: engine, PelePortfolio: paper, PeleAlerts: alerts, PeleCorrelation: correlation } = root;
  const STORAGE_KEY = "pele-paper-v1";
  const ALERTS_KEY = "pele-decision-alerts-v1";
  const DEFAULT_CASH = 1000;
  const $ = selector => document.querySelector(selector);

  const CURRENCY_KEY = "pele-currency";
  /* Presentation only: amounts are stored, traded and exported in USDC. */
  const display = { currency: "USD", rate: 1, asOf: null };
  const decimal = new Intl.NumberFormat("es-ES", { maximumFractionDigits: 2 });
  const known = value => typeof value === "number" && Number.isFinite(value);
  const money = value => known(value)
    ? (value * display.rate).toLocaleString("es-ES", { style: "currency", currency: display.currency, currencyDisplay: display.currency === "USD" ? "symbol" : "code" })
    : "Sin dato";
  const signedMoney = value => known(value) ? `${value > 0 ? "+" : ""}${money(value)}` : "Sin dato";
  const pct = (value, digits = 1) => known(value) ? `${(value * 100).toLocaleString("es-ES", { maximumFractionDigits: digits })} %` : "Sin dato";
  const signedPct = value => known(value) ? `${value > 0 ? "+" : ""}${pct(value)}` : "Sin dato";
  const price = value => known(value) ? `${(value * 100).toLocaleString("es-ES", { maximumFractionDigits: 2 })} ¢` : "Sin dato";
  const time = value => Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString("es-ES", { dateStyle: "short", timeStyle: "short" }) : "Sin fecha";
  const label = outcome => outcome === "Yes" ? "Sí" : outcome;
  const tone = value => !known(value) || value === 0 ? "" : value > 0 ? "up" : "down";
  const newId = () => crypto.randomUUID();
  const now = () => new Date().toISOString();

  const STATUS = {
    ANALYZE: "Merece análisis", WATCH: "Observar", WAIT: "Esperar", REJECT: "Descartar",
    INSUFFICIENT_DATA: "Datos insuficientes", RISK_BLOCKED: "Bloqueada por riesgo"
  };

  /* All external text goes through textContent; nothing here parses HTML. */
  function h(tag, properties, ...children) {
    const element = document.createElement(tag);
    for (const [key, value] of Object.entries(properties || {})) {
      if (value === null || value === undefined || value === false) continue;
      if (key.startsWith("on")) element.addEventListener(key.slice(2), value);
      else element.setAttribute(key, value === true ? "" : value);
    }
    element.append(...children.flat().filter(child => child !== null && child !== undefined));
    return element;
  }

  function table(caption, headers, rows, empty) {
    if (!rows.length) return h("p", { class: "empty-state" }, empty);
    return h("div", { class: "table-scroll", tabindex: "0", role: "region", "aria-label": caption },
      h("table", null, h("caption", null, caption),
        h("thead", null, h("tr", null, headers.map(label => h("th", { scope: "col" }, label)))),
        h("tbody", null, rows.map(cells => h("tr", null, cells.map((cell, index) => {
          const content = cell?.node ?? cell?.text ?? cell;
          return h(index ? "td" : "th", { scope: index ? null : "row", class: cell?.tone || null, "data-label": headers[index] }, content);
        }))))));
  }

  const figure = (title, value, note, className) => h("div", null, h("dt", null, title), h("dd", { class: className || null }, value), note ? h("dd", { class: "note" }, note) : null);

  // ── Persistence ─────────────────────────────────────────────────────────
  const session = { state: null, damaged: null, volatile: false };
  const cache = { markets: new Map(), books: {}, missing: new Set(), refreshedAt: null, error: null, refreshing: false };
  const view = { name: "centro", marketId: null, outcomeIndex: 0, sample: [], sampleState: "loading", book: null, bookError: null, bookRequest: 0, historyRequest: 0, analysis: null };

  function load() {
    if (session.volatile) return;
    let raw = null;
    try { raw = localStorage.getItem(STORAGE_KEY); } catch { session.volatile = true; }
    try {
      session.state = raw ? paper.validate(JSON.parse(raw)) : session.state || paper.create(DEFAULT_CASH);
      session.damaged = null;
    } catch {
      // Keep the damaged copy untouched so that it can still be downloaded.
      session.damaged = raw;
      session.state = paper.create(DEFAULT_CASH);
    }
  }

  /* Re-reads storage first: another tab may have traded since the last render. */
  function mutate(operation) {
    load();
    if (session.damaged) throw new paper.PortfolioError("El portafolio guardado está dañado. Descarga una copia y reinícialo antes de operar.");
    const next = operation(session.state);
    if (next === session.state) return;
    session.state = next;
    if (session.volatile) return;
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { session.volatile = true; }
  }

  /* Storage is the reference, so that two tabs do not repeat an alert. */
  let alertState = alerts.empty();
  function loadAlerts() {
    try { alertState = alerts.restore(JSON.parse(localStorage.getItem(ALERTS_KEY))); } catch { /* keep those of this session */ }
  }
  function saveAlerts(next) {
    alertState = next;
    try { localStorage.setItem(ALERTS_KEY, JSON.stringify(next)); } catch { /* shown until the page closes */ }
  }
  function checkAlerts() {
    if (session.damaged) return;
    loadAlerts();
    const { decisions, positions, orders } = session.state;
    const eventNames = Object.fromEntries([...positions, ...orders].map(item => [item.eventId, item.question]));
    saveAlerts(alerts.update(alertState, [
      ...alerts.valueSignals({ decisions, positions, markets: cache.markets, books: leftBooks(), isOpen: market => PeleMarketMath.classifyLifecycle(market).code === "open" }),
      ...alerts.riskSignals({ risk: paper.exposure(session.state, valuation()), eventNames })
    ], now()));
  }

  const feesByToken = () => Object.fromEntries([...cache.markets.values()].flatMap(market => market.clobTokenIds.map(token => [token, market.fees])));
  const usableBooks = () => Object.fromEntries(Object.entries(cache.books).filter(([, book]) => finance.bookAge(book, Date.now()) < 600));
  const leftBooks = () => Object.fromEntries(Object.entries(usableBooks()).map(([token, book]) => [token, paper.remaining(session.state, book)]));
  const valuation = () => paper.valuation(session.state, usableBooks(), feesByToken());
  const errorText = error => error instanceof paper.PortfolioError ? error.message : "No se pudo completar la operación.";

  // ── Data ────────────────────────────────────────────────────────────────
  async function getJson(url) {
    const response = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error(`API ${response.status}`);
    return response.json();
  }

  const getBook = async token => ({ ...await getJson(`/api/book?token=${token}`), receivedAt: now() });

  /* Without a dated rate the amounts stay in USD: no rate is ever assumed. */
  async function setCurrency(currency) {
    const note = $("#portfolio-rate");
    const next = { currency: "USD", rate: 1, asOf: null };
    note.textContent = "";
    if (currency === "MXN") {
      note.textContent = "Consultando el tipo de cambio…";
      note.hidden = false;
      try {
        const quote = await getJson("/api/projection?symbol=MXN%3DX&paths=500");
        if (quote.currency !== "MXN" || !(quote.currentPrice > 0) || !(Date.now() - Date.parse(quote.dataAsOf) < 5 * 86400000)) throw new Error("rate");
        Object.assign(next, { currency, rate: quote.currentPrice, asOf: quote.dataAsOf });
        note.textContent = `Importes convertidos a ${decimal.format(next.rate)} MXN por USD (Yahoo Finance, ${time(next.asOf)}). Las operaciones y el CSV siguen en USDC, tratado como 1 USD.`;
      } catch { note.textContent = "Sin tipo de cambio reciente: los importes se muestran en USD."; }
    }
    if ($("#portfolio-currency").value !== currency) return;
    Object.assign(display, next);
    $("#portfolio-currency").value = next.currency;
    note.hidden = !note.textContent;
    renderAll();
  }

  async function fetchByIds(ids) {
    for (let index = 0; index < ids.length; index += 20) {
      const payload = await getJson(`/api/markets?ids=${ids.slice(index, index + 20).join(",")}`);
      for (const market of payload.markets) cache.markets.set(market.conditionId, market);
      for (const id of payload.missing) cache.missing.add(id);
    }
  }

  async function refreshPortfolio() {
    if (cache.refreshing || session.damaged) return;
    load();
    const openOrders = session.state.orders.filter(order => order.status === "open");
    const pending = session.state.decisions.filter(item => !item.result);
    const ids = [...new Set([...session.state.positions, ...openOrders, ...pending].map(item => item.conditionId))];
    if (!ids.length) { cache.refreshedAt = now(); checkAlerts(); renderAll(); return; }
    cache.refreshing = true;
    cache.error = null;
    renderStatus();
    try {
      await fetchByIds(ids);
      mutate(state => ids.reduce((next, id) => cache.markets.has(id) ? paper.settle(next, cache.markets.get(id), now()) : next, state));
      const live = [...session.state.positions, ...session.state.orders.filter(order => order.status === "open")];
      const tokens = [...new Set(live.map(item => item.tokenId))];
      const results = [];
      for (let index = 0; index < tokens.length; index += 6) {
        results.push(...await Promise.allSettled(tokens.slice(index, index + 6).map(getBook)));
      }
      tokens.forEach((token, index) => {
        if (results[index].status === "fulfilled" && results[index].value.status === "available") cache.books[token] = results[index].value;
      });
      if (results.some(result => result.status === "rejected")) cache.error = "Algunos libros de órdenes no respondieron.";
      mutate(saved => {
        const state = tokens.reduce((next, token) => paper.observe(next, cache.books[token]), saved);
        const blocked = engine.buyingBlock(paper.exposure(state, paper.valuation(state, usableBooks(), feesByToken())));
        const matched = blocked ? state : state.orders.reduce((next, order) => paper.matchOrder(next, order.id, cache.books[order.tokenId], now()), state);
        const value = paper.valuation(matched, usableBooks(), feesByToken());
        return value.complete ? paper.markEquity(matched, value.equity, now()) : matched;
      });
      cache.refreshedAt = now();
      checkAlerts();
    } catch (error) {
      cache.error = error instanceof paper.PortfolioError ? error.message : "No se pudieron actualizar los precios. Se conservan los últimos datos.";
    } finally {
      cache.refreshing = false;
      renderAll();
    }
  }

  // ── Decision center ─────────────────────────────────────────────────────
  function priorities(value) {
    const items = [];
    const limits = engine.DEFAULT_LIMITS;
    const risk = paper.exposure(session.state, value);
    const blocked = engine.buyingBlock(risk);
    if (blocked) items.push([`${blocked}. Las compras están bloqueadas y las órdenes pendientes no se ejecutan.`, "#portafolio"]);
    for (const [name, amount] of Object.entries(risk.byCategory)) {
      if (amount / risk.equity > limits.maxCategoryPct) items.push([`Concentración en ${name}: ${pct(amount / risk.equity)} del patrimonio.`, "#portafolio"]);
    }
    for (const position of value.positions) {
      const market = cache.markets.get(position.conditionId);
      const link = `#analizar/${position.conditionId}`;
      if (position.liquidation === null && cache.refreshedAt) items.push([`Sin precio de salida: ${position.question}`, link]);
      if (position.partial) items.push([`Liquidez insuficiente para vender toda la posición: ${position.question}`, link]);
      if (market?.resolution?.status === "inconsistent") items.push([`Resolución incoherente en la fuente; no se liquida: ${position.question}`, link]);
      const days = (Date.parse(market?.endDate) - Date.now()) / 86400000;
      if (days >= 0 && days <= 2) items.push([`Cierra en menos de 48 h: ${position.question}`, link]);
    }
    return items;
  }

  function renderCenter() {
    const value = valuation();
    const performance = paper.performance(session.state);
    const risk = paper.exposure(session.state, value);
    const total = value.equity === null ? null : value.equity / session.state.initialCash - 1;
    $("#desk-figures").replaceChildren(
      figure("Patrimonio", value.equity === null ? "Sin valorar" : money(value.equity), value.equity === null ? `${money(value.costEquity)} a coste` : "Valor de liquidación"),
      figure("Disponible", money(value.available)),
      figure("Comprometido", money(value.committed + value.reserved), `${pct(risk.committed / risk.equity)} del patrimonio`),
      figure("Rendimiento neto", signedPct(total), "Desde el inicio", tone(total)),
      figure("Caída máxima", pct(performance.drawdown)),
      figure("Pérdida máxima posible", money(value.committed), "Si fallan todas las posiciones")
    );
    const items = priorities(value);
    $("#priorities").replaceChildren(...items.length
      ? items.map(([text, href]) => h("li", null, h("a", { href }, text)))
      : [h("li", { class: "quiet" }, session.state.positions.length ? "Nada requiere acción en tus posiciones." : "Sin posiciones simuladas. Elige un mercado del radar y analízalo.")]);
    $("#alert-clear").hidden = !alertState.events.length;
    $("#decision-alerts").replaceChildren(...alertState.events.length
      ? alertState.events.slice(0, 10).map(event => h("li", null, h("a", { href: event.href }, h("span", null, h("small", null, time(event.at)), event.label))))
      : [h("li", { class: "quiet" }, "Sin avisos. Aparecerán cuando un mercado con tu estimación llegue a un 5 % de retorno esperado, convenga vender una posición o superes un límite de riesgo.")]);
    const latest = new Map(session.state.decisions.filter(item => !item.result && item.probability !== null).map(item => [item.tokenId, item]));
    const rows = [...latest.values()].map(item => {
      const market = cache.markets.get(item.conditionId);
      const ask = alerts.indicativeAsk(market, item.outcomeIndex);
      const current = market ? finance.expectedValue(finance.indicativeExecution(ask, market.fees), item.probability) : { status: "insufficient_data" };
      const days = (Date.parse(item.endDate) - Date.now()) / 86400000;
      return { item, market, ask, current, days };
    }).sort((a, b) => (b.current.expectedRoi ?? -Infinity) - (a.current.expectedRoi ?? -Infinity));
    $("#opportunities-table").replaceChildren(table("Ordenados por retorno esperado indicativo para un contrato, comisión incluida",
      ["Mercado", "Categoría", "Precio de compra", "Tu estimación", "Ventaja", "Retorno esperado", "Liquidez", "Cierre", "Última decisión", "Acción"],
      rows.map(({ item, market, ask, current, days }) => [
        `${item.question} · ${label(item.outcome)}`, item.category, price(ask), pct(item.probability),
        current.status === "available" ? { text: `${decimal.format((item.probability - current.breakEven) * 100)} pp`, tone: tone(current.expectedRoi) } : "Sin dato",
        { text: signedPct(current.expectedRoi), tone: tone(current.expectedRoi) }, money(market?.liquidity),
        Number.isFinite(days) ? days < 0 ? "Plazo vencido" : `${Math.ceil(days)} d` : "Sin fecha", STATUS[item.status] || item.status,
        { node: h("a", { href: `#analizar/${item.conditionId}` }, "Revisar") }
      ]), "Aún no registras estimaciones. Una oportunidad solo se puede evaluar contra una probabilidad independiente del precio."));
  }

  // ── Analyzer ────────────────────────────────────────────────────────────
  const ticket = () => $("#ticket").elements;
  const inputNumber = (name, scale = 1) => {
    const field = ticket()[name];
    return field.value === "" || !field.validity.valid ? null : Number(field.value) / scale;
  };

  function renderSelect() {
    const select = $("#analyzer-select");
    const options = new Map([...view.sample.map(market => [market.conditionId, market]), ...(view.marketId && cache.markets.has(view.marketId) ? [[view.marketId, cache.markets.get(view.marketId)]] : [])]);
    select.replaceChildren(h("option", { value: "" }, "Elige un mercado"), ...[...options.values()].filter(market => market.conditionId).map(market => h("option", { value: market.conditionId }, market.question)));
    select.value = options.has(view.marketId) ? view.marketId : "";
  }

  async function openMarket(id) {
    view.marketId = id || null;
    view.book = null;
    view.bookError = null;
    $("#analyzer").hidden = true;
    renderSelect();
    if (!id) {
      $("#analyzer-status").textContent = view.sampleState === "error" ? "No hay mercados cargados: la fuente no responde." : "Elige un mercado para ver su libro de órdenes y simular una operación.";
      return;
    }
    if (!/^0x[0-9a-f]{64}$/i.test(id)) { $("#analyzer-status").textContent = "Ese identificador de mercado no es válido."; return; }
    if (!cache.markets.has(id)) {
      $("#analyzer-status").textContent = "Cargando mercado…";
      try { await fetchByIds([id]); } catch { if (view.marketId === id) $("#analyzer-status").textContent = "No se pudo cargar el mercado. Vuelve a intentarlo."; return; }
      if (view.marketId !== id) return;
      if (!cache.markets.has(id)) { $("#analyzer-status").textContent = "Polymarket no publica ese mercado."; return; }
      renderSelect();
    }
    const market = cache.markets.get(id);
    view.outcomeIndex = market.yesIndex;
    ticket().probability.value = "";
    ticket().note.value = "";
    ticket().limit.value = "";
    const tick = market.tickSize > 0 ? market.tickSize : 0.001;
    Object.assign(ticket().limit, { step: tick, min: tick, max: 1 - tick });
    $("#ticket-limit span").textContent = `Precio límite, de ${tick.toLocaleString("es-ES", { maximumFractionDigits: 6 })} en ${tick.toLocaleString("es-ES", { maximumFractionDigits: 6 })}`;
    $("#ticket-output").textContent = "";
    $("#analyzer-status").textContent = "";
    $("#analyzer-meta").textContent = [market.category, PeleMarketMath.classifyLifecycle(market).label, `Cierre ${time(market.endDate)}`].join(" · ");
    $("#analyzer-question").textContent = market.question;
    $("#analyzer-rules").textContent = market.description || "Polymarket no publicó las reglas en esta fuente.";
    $("#analyzer-links").replaceChildren(h("a", { href: market.url, target: "_blank", rel: "noopener noreferrer" }, "Ver reglas oficiales en Polymarket"));
    $("#ticket-outcomes").replaceChildren(...market.outcomes.map((outcome, index) => h("label", null,
      h("input", { type: "radio", name: "outcome", value: index, checked: index === view.outcomeIndex, onchange: () => { view.outcomeIndex = index; view.book = null; ticket().probability.value = ""; renderAnalysis(); loadBook(); loadHistory(); } }),
      h("span", null, label(outcome)))));
    $("#analyzer").hidden = false;
    renderAnalysis();
    loadHistory();
    await loadBook();
  }

  async function loadHistory() {
    const market = cache.markets.get(view.marketId);
    const token = market?.clobTokenIds?.[view.outcomeIndex];
    const range = $("#history-range input:checked").value;
    const request = view.historyRequest += 1;
    const show = (...content) => $("#history").replaceChildren(...content);
    $("#history-title").textContent = `Historial de precio: ${label(market.outcomes[view.outcomeIndex] || "")}`;
    if (!token) return show(h("p", { class: "empty-state" }, "El mercado no publica contratos negociables."));
    show(h("p", { class: "empty-state" }, "Cargando historial…"));
    let history;
    try { history = await getJson(`/api/history?token=${token}&range=${range}`); } catch { history = null; }
    if (request !== view.historyRequest) return;
    if (!history) return show(h("p", { class: "empty-state" }, "El historial no responde. "), h("button", { type: "button", class: "secondary-button", onclick: loadHistory }, "Reintentar"));
    if (history.status !== "available") return show(h("p", { class: "empty-state" }, "Todavía no hay precios suficientes en este periodo."));
    const points = history.points.map(([seconds, value]) => ({ at: new Date(seconds * 1000).toISOString(), value }));
    const change = (points.at(-1).value - points[0].value) * 100;
    const step = history.resolutionSeconds >= 3600 ? `${history.resolutionSeconds / 3600} h` : `${history.resolutionSeconds / 60} min`;
    show(lineChart(points, pct, "Probabilidad implícita"),
      h("p", { class: "desk-note" }, `Cambio en el periodo: ${change > 0 ? "+" : ""}${decimal.format(change)} pp. Un precio cada ${step}${history.range === "max" ? " (30 min en el último día)" : ""}, sin compra ni venta: no indica a cuánto podrías operar. Fuente: Polymarket.`),
      h("details", null, h("summary", null, "Ver los últimos precios"), table("Últimos precios del periodo", ["Hora", "Probabilidad"], points.slice(-24).reverse().map(point => [time(point.at), pct(point.value)]), "")));
  }

  async function loadBook() {
    const market = cache.markets.get(view.marketId);
    const token = market?.clobTokenIds?.[view.outcomeIndex];
    const request = view.bookRequest += 1;
    if (!token) { view.bookError = "El mercado no publica contratos negociables."; renderAnalysis(); return; }
    try {
      const book = await getBook(token);
      if (request !== view.bookRequest) return;
      view.book = book;
      view.bookError = book.status === "available" ? null : "Polymarket no tiene un libro de órdenes para este contrato.";
      if (book.status === "available") cache.books[token] = book;
    } catch {
      if (request !== view.bookRequest) return;
      view.bookError = "El libro de órdenes no responde.";
    }
    renderAnalysis();
  }

  function analyze() {
    const market = cache.markets.get(view.marketId);
    const book = view.book;
    const capital = inputNumber("capital");
    const limit = ticket().type.value === "limit" ? inputNumber("limit") : null;
    const asLimit = ticket().type.value === "limit";
    const left = book?.status === "available" ? paper.remaining(session.state, book) : null;
    const asks = left?.asks ?? null;
    // A resting order is evaluated at its own limit, the worst price it can pay.
    const execution = asLimit
      ? limit && capital ? finance.buy([{ price: limit, size: 1e9 }], capital, market.fees) : finance.insufficient("missing_execution")
      : paper.quoteBuy(session.state, book, capital, market.fees);
    const probability = inputNumber("probability", 100);
    const margin = inputNumber("margin", 100) ?? 0;
    const result = engine.decide({
      market, book, bids: asLimit && limit && left ? engine.bidsAtLimit(left, limit) : left?.bids, execution, probability, margin,
      exposure: paper.exposure(session.state, valuation()), open: PeleMarketMath.classifyLifecycle(market).code === "open"
    });
    return { market, book, left, capital, limit, asLimit, asks, execution, probability, margin, result };
  }

  function bookTable(book) {
    const levels = 6;
    const maximum = Math.max(...[...book.bids.slice(0, levels), ...book.asks.slice(0, levels)].map(level => level.size), 1);
    const side = (title, items, className) => h("div", null, h("h4", null, title),
      h("ol", { class: `depth ${className}` }, items.length ? items.slice(0, levels).map(level => {
        const bar = h("i", { "aria-hidden": "true" });
        bar.style.width = `${level.size / maximum * 100}%`;
        return h("li", null, bar, h("span", null, price(level.price)), h("span", null, `${decimal.format(level.size)} contratos`));
      }) : h("li", null, "Sin órdenes")));
    return h("div", { class: "book" }, side("Compra (bid)", book.bids, "bids"), side("Venta (ask)", book.asks, "asks"));
  }

  function renderAnalysis() {
    if ($("#analyzer").hidden) return;
    const current = analyze();
    view.analysis = current;
    const { market, book, execution, probability, margin, result, asLimit } = current;
    const value = result.value?.status === "available" ? result.value : null;
    const blocked = ["RISK_BLOCKED", "INSUFFICIENT_DATA"].includes(result.status) || current.capital === null || (asLimit && !current.limit);
    $("#ticket-simulate").disabled = blocked || probability === null;
    $("#ticket-record").disabled = result.status === "INSUFFICIENT_DATA" || probability === null;
    $("#ticket-limit").hidden = !asLimit;
    const waiting = !book && !view.bookError;
    const sections = [
      h("section", { class: "verdict", "data-status": waiting ? null : result.status },
        h("p", { class: "eyebrow" }, "Resultado del motor de decisión"),
        h("h3", null, waiting ? "Cargando libro de órdenes…" : STATUS[result.status]),
        h("p", null, waiting ? "" : view.bookError || result.reason),
        h("small", null, `Libro consultado ${book?.fetchedAt ? time(book.fetchedAt) : "—"} · Próxima revisión: ${result.nextReview}`))
    ];
    if (["filled", "partial"].includes(execution.status)) {
      sections.push(h("section", null, h("h3", null, "Qué puedes ganar y perder"),
        h("dl", { class: "figures" },
          figure("Pérdida máxima", money(-execution.total), "Si no ocurre", "down"),
          figure("Ganancia máxima", signedMoney(execution.shares - execution.total), "Si ocurre", "up"),
          figure("Valor esperado neto", signedMoney(value?.expectedValue), value ? `${signedPct(value.expectedRoi)} del capital` : "Requiere tu estimación", tone(value?.expectedValue)),
          figure("Valor esperado bruto", signedMoney(value?.grossExpectedValue), "Antes de comisión"),
          figure("Probabilidad de equilibrio", pct(execution.effectivePrice), "Mínimo para no perder en promedio"),
          figure("Probabilidad de pérdida", pct(value?.lossProbability), "Según tu estimación"))));
      sections.push(h("section", null, h("h3", null, asLimit ? "Ejecución si se cumple el límite" : "Ejecución contra el libro"),
        h("dl", { class: "figures" },
          figure("Precio efectivo", price(execution.effectivePrice), "Comisión incluida"),
          figure("Contratos", decimal.format(execution.shares)),
          figure("Comisión", money(execution.fees), `Tasa ${decimal.format(market.fees.rate)} publicada por el mercado`),
          figure("Deslizamiento", asLimit ? "No aplica" : `${decimal.format(execution.slippage * 100)} ¢`, asLimit ? null : `${execution.levels} ${execution.levels === 1 ? "nivel" : "niveles"} del libro`),
          figure("Capital ejecutable", money(execution.total), execution.status === "partial" ? `Quedan ${money(execution.unfilled)} sin ejecutar` : "Orden completa"))));
    }
    if (result.marketProbability !== null) {
      sections.push(h("section", null, h("h3", null, "Probabilidades"),
        h("dl", { class: "figures" },
          figure("Implícita del mercado", pct(result.marketProbability), `Punto medio · spread ${decimal.format(result.spread * 100)} ¢`),
          figure("Tu estimación", pct(probability), result.interval ? `Margen ${pct(result.interval[0])}–${pct(result.interval[1])}` : "Pendiente"),
          figure("Modelo independiente", "Sin dato", "PELE no tiene un modelo validado para este evento"))));
    }
    if (result.favorable.length || result.unfavorable.length) {
      const list = (title, items, className) => h("div", null, h("h4", null, title), h("ul", { class: className }, items.length ? items.map(item => h("li", null, item)) : h("li", null, "Ninguno")));
      sections.push(h("section", null, h("h3", null, "Evidencia"), h("div", { class: "evidence" }, list("A favor", result.favorable, "for"), list("En contra", result.unfavorable, "against"))));
    }
    if (result.checks.length) {
      sections.push(h("section", null, h("h3", null, "Límites de riesgo"),
        h("ul", { class: "checks" }, result.checks.map(check => h("li", { "data-passed": String(check.passed) }, h("b", null, check.passed ? "Cumple" : "Excede"), ` ${check.text}`))),
        h("small", null, "Límites experimentales para simulación; no están validados con resultados.")));
    }
    if (value && current.asks?.length && !asLimit) {
      const rows = engine.sensitivity({ asks: current.asks, capital: current.capital, fees: market.fees, probability, margin });
      sections.push(h("section", null, h("h3", null, "Si me equivoco"), table("Cada escenario recalcula la ejecución completa", ["Escenario", "Valor esperado", "Retorno esperado", "Ejecución"],
        rows.map(row => [row.label, { text: signedMoney(row.expectedValue), tone: tone(row.expectedValue) }, { text: signedPct(row.expectedRoi), tone: tone(row.expectedRoi) }, row.status !== "available" ? "Sin liquidez" : row.partial ? "Parcial" : "Completa"]), "")));
    }
    if (result.invalidation.length) sections.push(h("section", null, h("h3", null, "La hipótesis deja de ser válida si"), h("ul", null, result.invalidation.map(item => h("li", null, item)))));
    if (book?.status === "available") sections.push(h("section", null, h("h3", null, "Libro de órdenes"), bookTable(book),
      current.left === book ? null : h("p", { class: "desk-note" }, "Los cálculos descuentan los contratos que tu simulación ya tomó de estas órdenes.")));
    $("#analysis").replaceChildren(...sections);
  }

  function submit(operation, success) {
    const output = $("#ticket-output");
    // Recompute at the moment of the click, with what another tab may have
    // traded: never trade on a stale screen.
    load();
    renderAnalysis();
    try {
      operation(view.analysis);
      output.textContent = session.volatile ? `${success} El navegador no permite guardar: se perderá al cerrar.` : success;
      renderAll();
      refreshPortfolio();
    } catch (error) { output.textContent = errorText(error); }
  }

  // ── Portfolio ───────────────────────────────────────────────────────────
  /* One series over time, read with the pointer or the arrow keys. */
  function lineChart(points, format, name) {
    const values = points.map(point => point.value);
    const low = Math.min(...values);
    const range = Math.max(...values) - low || 1;
    const start = Date.parse(points[0].at);
    const span = Date.parse(points.at(-1).at) - start || 1;
    const place = point => [(Date.parse(point.at) - start) / span * 600, 150 - (point.value - low) / range * 140];
    const namespace = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(namespace, "svg");
    svg.setAttribute("viewBox", "0 0 600 160");
    svg.setAttribute("preserveAspectRatio", "none");
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", `${name} de ${format(values[0])} a ${format(values.at(-1))}; mínimo ${format(low)}, máximo ${format(Math.max(...values))}`);
    svg.setAttribute("tabindex", "0");
    const line = document.createElementNS(namespace, "polyline");
    line.setAttribute("points", points.map(point => place(point).join(",")).join(" "));
    const cursor = document.createElementNS(namespace, "line");
    cursor.setAttribute("y1", "0");
    cursor.setAttribute("y2", "160");
    svg.append(line, cursor);
    const readout = h("p", { class: "chart-readout" });
    let selected;
    const select = index => {
      selected = Math.max(0, Math.min(points.length - 1, index));
      const [x] = place(points[selected]);
      cursor.setAttribute("x1", x);
      cursor.setAttribute("x2", x);
      readout.textContent = `${time(points[selected].at)} · ${format(values[selected])}`;
    };
    select(points.length - 1);
    svg.addEventListener("pointermove", event => {
      const box = svg.getBoundingClientRect();
      const x = (event.clientX - box.left) / box.width * 600;
      select(points.reduce((best, point, index) => Math.abs(place(point)[0] - x) < Math.abs(place(points[best])[0] - x) ? index : best, 0));
    });
    svg.addEventListener("keydown", event => {
      const move = { ArrowLeft: selected - 1, ArrowRight: selected + 1, Home: 0, End: points.length - 1 }[event.key];
      if (move === undefined) return;
      event.preventDefault();
      select(move);
      svg.setAttribute("aria-description", readout.textContent);
    });
    return h("figure", { class: "equity" }, h("div", { class: "equity-scale" }, h("span", null, format(Math.max(...values))), h("span", null, format(low))), svg, readout);
  }

  function equityChart(points) {
    if (points.length < 2) return h("p", { class: "empty-state" }, "La curva aparece cuando cambia el valor del portafolio.");
    return lineChart(points, money, "Patrimonio");
  }

  function act(operation) {
    try { mutate(operation); cache.error = null; } catch (error) { cache.error = errorText(error); }
    renderAll();
  }

  async function sell(position) {
    const market = cache.markets.get(position.conditionId);
    try {
      const book = await getBook(position.tokenId);
      if (book.status !== "available" || !market) throw new Error("no book");
      cache.books[position.tokenId] = book;
      act(state => paper.sellPosition(state, { id: newId(), positionId: position.id, execution: finance.sell(paper.remaining(state, book).bids, position.shares, market.fees), book, at: now() }));
      // A refresh would clear the reason why nothing was sold.
      if (!cache.error) await refreshPortfolio();
    } catch { cache.error = "No se pudo consultar el libro para vender. La posición no cambió."; renderAll(); }
  }

  function lesson(performance) {
    if (!performance.forecasts) return "Aún no hay mercados resueltos con una estimación tuya. PELE no puede decir si aciertas.";
    if (!performance.sufficientSample) return `Muestra insuficiente: ${performance.forecasts} de ${performance.minimumSample} mercados resueltos. Las cifras siguientes son descriptivas, no concluyentes.`;
    const { versusMarket, biasInterval } = performance;
    if (!versusMarket) return `Muestra insuficiente: tus mercados resueltos son de menos de ${performance.minimumSample} eventos distintos, y los de un mismo evento no son pruebas independientes.`;
    const compared = versusMarket.low > 0 ? "es menor que el del mercado" : versusMarket.high < 0 ? "es mayor que el del mercado" : "no se distingue del error del mercado: la diferencia puede ser azar";
    const bias = biasInterval.low > 0 ? "Tus estimaciones son demasiado altas" : biasInterval.high < 0 ? "Tus estimaciones son demasiado bajas" : "No se aprecia un sesgo";
    return `Tu error de predicción ${compared}. ${bias}.`;
  }

  /* One request per contract and session: a month of prices changes slowly. */
  const priceHistories = {};
  async function loadHistories() {
    const { positions } = session.state;
    if (new Set(positions.map(item => item.eventId)).size < 2) return;
    const tokens = [...new Set(positions.map(item => item.tokenId))].filter(token => !(token in priceHistories));
    for (let index = 0; index < tokens.length; index += 6) {
      await Promise.all(tokens.slice(index, index + 6).map(async token => {
        try {
          const history = await getJson(`/api/history?token=${token}&range=1m`);
          priceHistories[token] = history.points;
        } catch { /* asked again in the next visit */ }
      }));
    }
    if (tokens.length && view.name === "portafolio") renderPortfolio();
  }

  function correlationSection(positions, equity) {
    if (new Set(positions.map(item => item.eventId)).size < 2) return null;
    const { pairs, groups } = correlation.analyse(positions, priceHistories, equity);
    const limit = engine.DEFAULT_LIMITS.maxEventPct;
    const name = item => `${item.question} · ${label(item.outcome)}`;
    const known = pairs.filter(item => item.result).sort((a, b) => b.result.value - a.result.value);
    const missing = pairs.length - known.length;
    return h("section", null, h("h2", null, "Posiciones que se mueven juntas"),
      ...groups.map(group => h("p", { class: group.share > limit ? "desk-warning" : null }, `Cuentan como una sola apuesta con el ${pct(group.share)} del patrimonio${group.share > limit ? `, por encima del ${pct(limit)} por evento` : ""}: ${group.positions.map(name).join("; ")}.`)),
      table("Cambios de precio cada 6 horas del último mes. 1: juntas; −1: al revés. Un valor bajo no descarta que dependan de lo mismo",
        ["Pareja", "Correlación", "Intervalo del 95 %"],
        known.slice(0, 10).map(({ positions: both, result }) => [both.map(name).join(" y "), decimal.format(result.value), `${decimal.format(result.low)} a ${decimal.format(result.high)}`]),
        "Todavía no hay precios comunes suficientes."),
      missing && known.length ? h("p", { class: "desk-note" }, `${missing} ${missing === 1 ? "pareja" : "parejas"} sin precios suficientes.`) : null);
  }

  function renderPortfolio() {
    const { state } = session;
    const value = valuation();
    const performance = paper.performance(state);
    const orders = state.orders.filter(order => order.status === "open");
    const button = (text, handler, name) => ({ node: h("button", { type: "button", class: "row-action", "aria-label": `${text}: ${name}`, onclick: event => { event.currentTarget.disabled = true; handler(); } }, text) });
    const total = value.equity === null ? null : value.equity - state.initialCash;
    const kind = { BUY: "Compra", SELL: "Venta", SETTLE: "Resolución" };
    $("#portfolio").replaceChildren(
      h("dl", { class: "figures" },
        figure("Resultado total", signedMoney(total), value.equity === null ? "Hay posiciones sin precio" : signedPct(total / state.initialCash), tone(total)),
        figure("Realizado", signedMoney(performance.realized), `${performance.closed} operaciones cerradas`, tone(performance.realized)),
        figure("No realizado", signedMoney(value.unrealized), "A precio de venta actual", tone(value.unrealized)),
        figure("Comisiones", money(performance.fees)),
        figure("Caída máxima", pct(performance.drawdown)),
        figure("Operaciones con ganancia", pct(performance.winRate), performance.profitFactor === null ? "Factor de beneficio: sin dato" : `Factor de beneficio ${decimal.format(performance.profitFactor)}`)),
      h("p", { class: "desk-note" }, `Referencia: no operar habría dejado el patrimonio en ${money(state.initialCash)}. Todo es simulado con precios observados.`),
      h("section", null, h("h2", null, "Patrimonio histórico"), equityChart(state.equity)),
      h("section", null, h("h2", null, "Posiciones"), table("Valor de liquidación vendiendo ahora contra el libro", ["Mercado", "Contratos", "Coste", "Liquidación", "Resultado", "Acción"],
        value.positions.map(position => [`${position.question} · ${label(position.outcome)}`, decimal.format(position.shares), money(position.cost), money(position.liquidation), { text: signedMoney(position.unrealized), tone: tone(position.unrealized) }, button("Vender", () => sell(position), position.question)]), "Sin posiciones abiertas.")),
      ...(orders.length ? [h("section", null, h("h2", null, "Órdenes pendientes"), table(engine.buyingBlock(paper.exposure(state, value)) ? "En pausa: superaste un límite de pérdidas" : "Se revisan mientras PELE está abierto", ["Mercado", "Límite", "Reservado", "Creada", "Acción"],
        orders.map(order => [`${order.question} · ${label(order.outcome)}`, price(order.limitPrice), money(order.reserved), time(order.at), button("Cancelar", () => act(next => paper.cancelOrder(next, order.id, now())), order.question)]), ""))] : []),
      h("section", null, h("h2", null, "Escenarios de estrés"), table("Pérdida sobre el valor actual", ["Escenario", "Pérdida", "Del patrimonio"],
        value.positions.length ? paper.stress(value).map(row => [row.label, money(row.loss), pct(row.share)]) : [], "Sin posiciones que someter a estrés.")),
      ...[correlationSection(value.positions, value.equity ?? value.costEquity)].filter(Boolean),
      h("section", null, h("h2", null, "Informe de aprendizaje"), h("p", null, lesson(performance)),
        performance.forecasts ? table("Menor es mejor. Una estimación por mercado, registrada antes del resultado", ["Medida", "Tú", "Mercado"], [
          ["Error cuadrático (Brier)", performance.brier.toFixed(3), performance.marketBrier.toFixed(3)],
          ["Log loss", performance.logLoss.toFixed(3), performance.marketLogLoss.toFixed(3)]
        ], "") : null,
        performance.forecasts ? table("Calibración", ["Rango estimado", "Mercados", "Estimado", "Ocurrió"], performance.calibration.filter(bin => bin.count).map(bin => [`${pct(bin.from, 0)}–${pct(bin.to, 0)}`, String(bin.count), pct(bin.predicted), pct(bin.observed)]), "") : null),
      h("section", null, h("h2", null, "Resultado por categoría"), table("Operaciones cerradas", ["Categoría", "Operaciones", "Realizado"],
        Object.entries(performance.byCategory).map(([name, item]) => [name, String(item.trades), { text: signedMoney(item.realized), tone: tone(item.realized) }]), "Sin operaciones cerradas.")),
      h("section", null, h("h2", null, "Diario de decisiones"), table("Registradas antes de conocer el resultado. Se muestran las últimas 50", ["Mercado", "Fecha", "Decisión", "Tú", "Mercado (precio)", "Justificación", "Resultado"],
        state.decisions.slice(-50).reverse().map(item => [`${item.question} · ${label(item.outcome)}`, time(item.at), `${STATUS[item.status]}${item.traded ? " · operada" : " · sin operar"}`, pct(item.probability), pct(item.marketProbability), item.note || "Sin justificación", item.result ? item.result.payout === 1 ? "Ocurrió" : item.result.payout === 0 ? "No ocurrió" : `Pagó ${price(item.result.payout)}` : "Pendiente"]), "Sin decisiones registradas.")),
      h("section", null, h("h2", null, "Historial de operaciones"), table("Últimas 50; el CSV las incluye todas", ["Mercado", "Fecha", "Tipo", "Contratos", "Precio", "Comisión", "Importe", "Realizado"],
        state.trades.slice(-50).reverse().map(trade => [`${trade.question} · ${label(trade.outcome)}`, time(trade.at), kind[trade.kind], decimal.format(trade.shares), price(trade.price), money(trade.fees), money(trade.amount), trade.realized === null ? "—" : { text: signedMoney(trade.realized), tone: tone(trade.realized) }]), "Sin operaciones."))
    );
  }

  function renderStatus() {
    $("#portfolio-status").textContent = cache.refreshing ? "Actualizando precios…" : [cache.error, cache.refreshedAt ? `Última actualización ${time(cache.refreshedAt)}.` : null].filter(Boolean).join(" ");
    $("#portfolio-refresh").disabled = cache.refreshing;
    const warning = $("#desk-storage");
    warning.hidden = !session.damaged && !session.volatile;
    warning.textContent = session.damaged ? "El portafolio guardado está dañado y no se modificará. Descarga la copia y reinícialo en Portafolio."
      : "El navegador no permite guardar datos: el portafolio se perderá al cerrar.";
  }

  function renderAll() {
    renderStatus();
    if (view.name === "centro") renderCenter();
    if (view.name === "analizar") renderAnalysis();
    if (view.name === "portafolio") renderPortfolio();
  }

  function route() {
    const [name, id] = decodeURIComponent(location.hash.slice(1)).split("/");
    const next = ["analizar", "portafolio"].includes(name) ? name : "centro";
    const changed = next !== view.name;
    view.name = next;
    for (const section of document.querySelectorAll(".view")) section.hidden = section.id !== `view-${next}`;
    for (const link of document.querySelectorAll(".views a")) {
      if (link.hash === `#${next}`) link.setAttribute("aria-current", "page"); else link.removeAttribute("aria-current");
    }
    if (changed) scrollTo(0, 0);
    // In-page anchors of the center live in a section that was hidden until now.
    if (changed && next === "centro" && name && name !== "centro") document.getElementById(name)?.scrollIntoView();
    if (next === "analizar" && (id || null) !== view.marketId || next === "analizar" && !view.marketId) openMarket(id || null);
    renderAll();
    if (next === "portafolio") { refreshPortfolio(); loadHistories(); }
  }

  function download(name, text, type) {
    const link = h("a", { href: URL.createObjectURL(new Blob([text], { type })), download: name });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }

  function marketsLoaded(markets, status) {
    view.sample = markets;
    view.sampleState = status;
    for (const market of markets) if (market.conditionId) cache.markets.set(market.conditionId, market);
    if (view.name === "analizar") { renderSelect(); if (!view.marketId) openMarket(null); }
    renderAll();
  }

  $("#history-range").addEventListener("change", loadHistory);
  $("#analyzer-select").addEventListener("change", event => { location.hash = event.target.value ? `#analizar/${event.target.value}` : "#analizar"; });
  $("#ticket").addEventListener("input", renderAnalysis);
  $("#ticket").addEventListener("submit", event => {
    event.preventDefault();
    const { analysis } = view;
    if ($("#ticket-simulate").disabled || !analysis) return;
    const id = newId();
    submit(current => mutate(state => current.asLimit
      ? paper.placeOrder(state, { id, market: current.market, outcomeIndex: view.outcomeIndex, capital: current.capital, limitPrice: current.limit, fees: current.market.fees, decision: current.result, note: ticket().note.value, at: now() })
      : paper.openPosition(state, { id, market: current.market, outcomeIndex: view.outcomeIndex, execution: current.execution, decision: current.result, note: ticket().note.value, book: current.book, at: now() })),
    analysis.asLimit ? "Orden simulada creada. La verás en Portafolio." : "Compra simulada registrada. La verás en Portafolio.");
  });
  $("#ticket-record").addEventListener("click", () => {
    const id = newId();
    submit(current => mutate(state => paper.recordDecision(state, { id, market: current.market, outcomeIndex: view.outcomeIndex, decision: current.result, execution: ["filled", "partial"].includes(current.execution.status) ? current.execution : null, note: ticket().note.value, at: now() })), "Decisión registrada sin operar.");
  });
  $("#portfolio-currency").addEventListener("change", event => {
    const { value } = event.target;
    try { localStorage.setItem(CURRENCY_KEY, value); } catch { /* the choice lasts for this visit */ }
    setCurrency(value);
  });
  $("#portfolio-refresh").addEventListener("click", refreshPortfolio);
  $("#portfolio-csv").addEventListener("click", () => download("pele-operaciones-simuladas.csv", `\uFEFF${paper.toCsv(session.state)}`, "text/csv;charset=utf-8"));
  $("#portfolio-backup").addEventListener("click", () => download("pele-portafolio-simulado.json", session.damaged || JSON.stringify(session.state, null, 2), "application/json"));
  const importForm = $("#portfolio-import");
  let backup = null;
  importForm.elements.file.addEventListener("change", async event => {
    const [file] = event.target.files;
    const output = importForm.querySelector("output");
    const button = importForm.querySelector("button");
    backup = null;
    button.disabled = true;
    output.textContent = "";
    if (!file) return;
    // Browsers store about 5 MB per site, so a larger copy could not be kept.
    if (file.size > 5e6) { output.textContent = "No se puede importar: el archivo supera 5 MB."; return; }
    try {
      const candidate = paper.parseBackup(await file.text());
      if (event.target.files[0] !== file) return;
      backup = candidate;
      const count = (items, one, many) => `${items.length} ${items.length === 1 ? one : many}`;
      output.textContent = `Copia válida, creada el ${time(candidate.createdAt)}: ${money(candidate.cash)} disponibles, ${count(candidate.positions, "posición", "posiciones")}, ${count(candidate.trades, "operación", "operaciones")} y ${count(candidate.decisions, "decisión", "decisiones")}. Aún no se ha cambiado nada.`;
      button.disabled = false;
    } catch (error) { output.textContent = error instanceof paper.PortfolioError ? error.message : "No se pudo leer el archivo."; }
  });
  importForm.addEventListener("submit", event => {
    event.preventDefault();
    if (!backup) return;
    const output = importForm.querySelector("output");
    // Saved first: if it does not fit, the current portfolio stays.
    if (!session.volatile) try { localStorage.setItem(STORAGE_KEY, JSON.stringify(backup)); } catch {
      output.textContent = "El navegador no pudo guardar la copia. Tu portafolio sigue igual.";
      return;
    }
    session.damaged = null;
    session.state = backup;
    backup = null;
    saveAlerts(alerts.empty());
    cache.error = null;
    importForm.reset();
    importForm.querySelector("button").disabled = true;
    output.textContent = "Portafolio importado.";
    renderAll();
    refreshPortfolio();
    loadHistories();
  });
  $("#portfolio-reset").addEventListener("submit", event => {
    event.preventDefault();
    const form = event.currentTarget;
    const output = form.querySelector("output");
    if (form.elements.confirm.value.trim() !== "REINICIAR") { output.textContent = "Escribe REINICIAR para confirmar."; return; }
    try {
      const fresh = paper.create(form.elements.capital.value);
      session.damaged = null;
      saveAlerts(alerts.empty());
      session.state = fresh;
      if (!session.volatile) try { localStorage.setItem(STORAGE_KEY, JSON.stringify(fresh)); } catch { session.volatile = true; }
      form.elements.confirm.value = "";
      output.textContent = "Portafolio reiniciado.";
      cache.error = null;
      renderAll();
    } catch (error) { output.textContent = errorText(error); }
  });
  root.addEventListener("hashchange", route);
  root.addEventListener("storage", event => { if (event.key === STORAGE_KEY || event.key === ALERTS_KEY) { load(); loadAlerts(); renderAll(); } });
  $("#alert-clear").addEventListener("click", () => { loadAlerts(); saveAlerts({ ...alertState, events: [] }); renderAll(); $("#alerts-heading").focus(); });
  setInterval(() => { if (document.visibilityState === "visible" && view.name === "analizar" && view.marketId && !$("#analyzer").hidden) loadBook(); }, 15000);
  setInterval(() => { if (document.visibilityState === "visible") refreshPortfolio(); }, 60000);

  load();
  loadAlerts();
  root.PeleDesk = { marketsLoaded, h, table, pct, signedPct, tone };
  route();
  if (view.name !== "portafolio") refreshPortfolio();
  let currency = null;
  try { currency = localStorage.getItem(CURRENCY_KEY); } catch { /* defaults to USD */ }
  if (currency === "MXN") { $("#portfolio-currency").value = currency; setCurrency(currency); }
})(globalThis);
