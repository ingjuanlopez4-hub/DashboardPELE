"use strict";

/*
 * PAPER_TRADING ledger. Pure functions over a JSON state: every operation
 * returns a new state or throws PortfolioError and changes nothing. Operation
 * ids make retries idempotent. No function here can reach a real exchange.
 */
(function exposePortfolio(root) {
  const finance = typeof require === "function" && typeof module !== "undefined"
    ? require("./finance") : root.PeleFinance;
  const VERSION = 1;
  const MIN_SAMPLE = 30;
  const MAX_EQUITY_POINTS = 2000;

  class PortfolioError extends Error {}

  const add = (...values) => finance.fromMicro(values.reduce((sum, value) => sum + finance.toMicro(value), 0n));
  const subtract = (a, b) => add(a, -b);
  const eventKey = market => String(market.eventId || market.conditionId);

  function create(initialCash, at = new Date().toISOString()) {
    const cash = finance.number(initialCash);
    if (cash === null || cash < 1 || cash > 1e9) throw new PortfolioError("El capital inicial debe estar entre 1 y 1.000.000.000.");
    const amount = add(cash);
    return {
      version: VERSION, mode: "PAPER_TRADING", createdAt: at, initialCash: amount, cash: amount,
      positions: [], orders: [], trades: [], decisions: [], equity: [{ at, value: amount }]
    };
  }

  function validate(state) {
    const amount = value => typeof value === "number" && Number.isFinite(value) && value >= 0;
    const table = value => value !== null && typeof value === "object" && !Array.isArray(value);
    const valid = state?.version === VERSION && state.mode === "PAPER_TRADING"
      && amount(state.cash) && amount(state.initialCash) && state.initialCash > 0
      && ["positions", "orders", "trades", "decisions", "equity"].every(key => Array.isArray(state[key]))
      && state.positions.every(item => item.id && item.tokenId && amount(item.shares) && amount(item.cost))
      && state.orders.every(item => item.id && amount(item.reserved))
      && state.equity.every(item => amount(item.value))
      && (state.taken === undefined || table(state.taken) && Object.values(state.taken).every(sides => table(sides)
        && Object.values(sides).every(levels => table(levels) && Object.values(levels).every(amount))));
    if (!valid) throw new PortfolioError("El portafolio guardado está dañado o es de otra versión.");
    return state;
  }

  /*
   * A backup comes from outside: besides its shape, its movements must explain
   * its cash and its positions, or every later figure would be wrong.
   */
  function parseBackup(text) {
    const fail = reason => { throw new PortfolioError(`No se puede importar: ${reason}.`); };
    let state;
    try { state = JSON.parse(text); } catch { fail("el archivo no es una copia de PELE"); }
    if (state?.mode !== "PAPER_TRADING") fail("el archivo no es una copia de PELE");
    if (state.version !== VERSION) fail("es de otra versión de PELE");
    try { validate(state); } catch { fail("la copia está incompleta o dañada"); }
    const amount = value => typeof value === "number" && Number.isFinite(value) && value >= 0;
    const share = value => amount(value) && value <= 1;
    const optional = (test, value) => value === null || value === undefined || test(value);
    const date = value => typeof value === "string" && Number.isFinite(Date.parse(value));
    const contract = item => /^0x[0-9a-f]{64}$/i.test(item.conditionId) && /^\d{1,80}$/.test(item.tokenId) && [0, 1].includes(item.outcomeIndex)
      && ["eventId", "question", "category", "outcome"].every(key => typeof item[key] === "string");
    const unique = items => new Set(items.map(item => item.id)).size === items.length && items.every(item => typeof item.id === "string" && item.id);
    const shapes = state.positions.every(item => contract(item) && item.shares > 0)
      && state.orders.every(item => contract(item) && date(item.at) && share(item.limitPrice) && ["open", "filled", "cancelled"].includes(item.status)
        && Number.isInteger(item.fills) && item.fills >= 0 && finance.takerFee(1, 0.5, item.fees) !== null)
      && state.trades.every(item => contract(item) && date(item.at) && ["BUY", "SELL", "SETTLE"].includes(item.kind) && share(item.price)
        && [item.shares, item.amount, item.fees].every(amount) && (item.kind === "BUY" ? item.realized === null : amount(item.cost) && Number.isFinite(item.realized)))
      && state.decisions.every(item => contract(item) && date(item.at) && typeof item.status === "string" && typeof item.note === "string"
        && optional(share, item.probability) && optional(share, item.marketProbability) && optional(amount, item.capital) && optional(amount, item.shares)
        && (item.result === null || share(item.result?.payout)))
      && state.equity.length > 0 && state.equity.every(item => date(item.at))
      && [state.positions, state.orders, state.trades, state.decisions].every(unique);
    if (!shapes) fail("la copia está incompleta o dañada");

    const micro = finance.toMicro;
    const ledger = new Map();
    let cash = micro(state.initialCash) - micro(reserved(state));
    for (const trade of state.trades) {
      const held = ledger.get(trade.tokenId) || { shares: 0n, cost: 0n };
      const buy = trade.kind === "BUY";
      cash += buy ? -micro(trade.amount) : micro(trade.amount);
      held.shares += buy ? micro(trade.shares) : -micro(trade.shares);
      held.cost += buy ? micro(trade.amount) : -micro(trade.cost);
      if (held.shares < 0n || !buy && micro(trade.realized) !== micro(trade.amount) - micro(trade.cost)) fail("sus operaciones no cuadran");
      ledger.set(trade.tokenId, held);
    }
    for (const position of state.positions) {
      const held = ledger.get(position.tokenId);
      if (!held || held.shares !== micro(position.shares) || held.cost !== micro(position.cost)) fail("sus posiciones no cuadran con sus operaciones");
      ledger.delete(position.tokenId);
    }
    if ([...ledger.values()].some(held => held.shares !== 0n)) fail("sus posiciones no cuadran con sus operaciones");
    if (cash !== micro(state.cash)) fail("su efectivo no cuadra con sus operaciones");
    return state;
  }

  const reserved = state => add(0, ...state.orders.filter(order => order.status === "open").map(order => order.reserved));
  const committed = state => add(0, ...state.positions.map(position => position.cost));

  function instrument(market, outcomeIndex) {
    const tokenId = market.clobTokenIds?.[outcomeIndex];
    if (!tokenId) throw new PortfolioError("El mercado no publica un contrato para este resultado.");
    return {
      conditionId: market.conditionId, eventId: eventKey(market), question: market.question, category: market.category,
      outcomeIndex, outcome: market.outcomes[outcomeIndex], tokenId, url: market.url
    };
  }

  function ensureNew(state, id) {
    if (!id) throw new PortfolioError("Falta el identificador de la operación.");
    return !state.trades.some(item => item.id === id) && !state.orders.some(item => item.id === id)
      && !state.decisions.some(item => item.id === id);
  }

  /*
   * Real books keep showing the orders that this simulation already filled.
   * `taken` remembers them by contract, side and price until the level goes
   * away; without it the same ten contracts could be sold to for ever.
   */
  function take(state, tokenId, side, fills = []) {
    const sides = state.taken?.[tokenId] || {};
    const levels = { ...sides[side] };
    for (const { price, shares } of fills) levels[price] = add(levels[price] || 0, shares);
    return { ...state, taken: { ...state.taken, [tokenId]: { ...sides, [side]: levels } } };
  }

  function forget(state, tokenId) {
    if (!state.taken?.[tokenId]) return state;
    const { [tokenId]: _gone, ...taken } = state.taken;
    return { ...state, taken };
  }

  /* A level that shrank or vanished took our simulated fills with it. */
  function observe(state, orderBook) {
    const sides = state.taken?.[orderBook?.tokenId];
    if (!sides || orderBook.status !== "available") return state;
    const kept = {};
    for (const side of ["bids", "asks"]) {
      const levels = orderBook[side].filter(level => sides[side]?.[level.price] > 0)
        .map(level => [level.price, Math.min(level.size, sides[side][level.price])]);
      if (levels.length) kept[side] = Object.fromEntries(levels);
    }
    return Object.keys(kept).length ? { ...state, taken: { ...state.taken, [orderBook.tokenId]: kept } } : forget(state, orderBook.tokenId);
  }

  /* The displayed book without what this portfolio already took from it. */
  function remaining(state, orderBook, tokenId = orderBook?.tokenId) {
    const sides = state.taken?.[tokenId];
    if (!sides || orderBook?.status !== "available") return orderBook;
    const left = side => orderBook[side]
      .map(level => ({ ...level, size: subtract(level.size, Math.min(level.size, sides[side]?.[level.price] || 0)) }))
      .filter(level => level.size > 0);
    return { ...orderBook, bids: left("bids"), asks: left("asks") };
  }

  /* Purchase against what is left; the slippage counts from the best displayed ask. */
  function quoteBuy(state, orderBook, capital, fees) {
    const execution = finance.buy(remaining(state, orderBook)?.asks, capital, fees);
    if (!["filled", "partial"].includes(execution.status)) return execution;
    const best = orderBook.asks[0].price;
    return { ...execution, bestPrice: best, slippage: execution.averagePrice - best };
  }

  function book(state, contract, execution, { id, at, orderId = null, fromReserve = false }) {
    const existing = state.positions.find(position => position.tokenId === contract.tokenId);
    const position = existing
      ? { ...existing, shares: add(existing.shares, execution.shares), cost: add(existing.cost, execution.total) }
      : { ...contract, id: contract.tokenId, shares: execution.shares, cost: execution.total, openedAt: at };
    return {
      ...take(state, contract.tokenId, "asks", execution.fills), cash: fromReserve ? state.cash : subtract(state.cash, execution.total),
      positions: [...state.positions.filter(item => item !== existing), position],
      trades: [...state.trades, {
        id, orderId, at, kind: "BUY", ...contract, shares: execution.shares, price: execution.averagePrice,
        fees: execution.fees, amount: execution.total, realized: null, dataType: "SIMULATED"
      }]
    };
  }

  /* Decisions are stored before the outcome is known and never rewritten. */
  function recordDecision(state, { id, market, outcomeIndex, decision, execution = null, note = "", traded = false, at }) {
    if (!ensureNew(state, id)) return state;
    return {
      ...state,
      decisions: [...state.decisions, {
        id, at, ...instrument(market, outcomeIndex), traded, status: decision.status, reason: decision.reason,
        probability: decision.estimate, marketProbability: decision.marketProbability, interval: decision.interval,
        effectivePrice: execution?.effectivePrice ?? null, capital: execution?.total ?? null, shares: execution?.shares ?? null,
        expectedValue: decision.value?.expectedValue ?? null, note: String(note).slice(0, 1000),
        engine: decision.engine, endDate: market.endDate || null, result: null
      }]
    };
  }

  function openPosition(state, { id, market, outcomeIndex, execution, decision, note, book: orderBook = null, at }) {
    if (!ensureNew(state, id)) return state;
    if (!["filled", "partial"].includes(execution?.status)) throw new PortfolioError("La operación no es ejecutable con el libro actual.");
    if (["RISK_BLOCKED", "INSUFFICIENT_DATA"].includes(decision.status)) throw new PortfolioError(decision.reason);
    if (execution.total > state.cash) throw new PortfolioError("No hay capital disponible suficiente.");
    const next = recordDecision(observe(state, orderBook), { id: `${id}:decision`, market, outcomeIndex, decision, execution, note, traded: true, at });
    return book(next, instrument(market, outcomeIndex), execution, { id, at });
  }

  function placeOrder(state, { id, market, outcomeIndex, capital, limitPrice, fees, decision, note, at }) {
    if (!ensureNew(state, id)) return state;
    const amount = finance.number(capital);
    const price = finance.number(limitPrice);
    if (amount === null || amount <= 0) throw new PortfolioError("Indica un capital mayor que cero.");
    if (price === null || price <= 0 || price >= 1) throw new PortfolioError("El precio límite debe estar entre 0 y 1.");
    const tick = market.tickSize;
    if (tick > 0 && Math.abs(price / tick - Math.round(price / tick)) > 1e-6) {
      throw new PortfolioError(`El precio límite debe ser múltiplo de ${tick.toLocaleString("es-ES", { maximumFractionDigits: 6 })}.`);
    }
    if (fees?.status !== "available") throw new PortfolioError("Polymarket no publicó la comisión de este mercado.");
    if (["RISK_BLOCKED", "INSUFFICIENT_DATA"].includes(decision.status)) throw new PortfolioError(decision.reason);
    if (amount > state.cash) throw new PortfolioError("No hay capital disponible suficiente.");
    const next = recordDecision(state, { id: `${id}:decision`, market, outcomeIndex, decision, note, traded: true, at });
    return {
      ...next, cash: subtract(next.cash, amount),
      orders: [...next.orders, {
        ...instrument(market, outcomeIndex), id, at, status: "open", limitPrice: price, capital: add(amount),
        reserved: add(amount), fees, fills: 0, lastBook: null
      }]
    };
  }

  /*
   * An order fills only when asks displayed now, and not taken before, reach
   * its limit. An old book says nothing about the present: it is ignored.
   */
  function matchOrder(state, orderId, orderBook, at) {
    const order = state.orders.find(item => item.id === orderId && item.status === "open");
    const stamp = orderBook?.sourceTimestamp || orderBook?.fetchedAt;
    if (!order || orderBook?.status !== "available" || orderBook.tokenId !== order.tokenId || stamp === order.lastBook) return state;
    const age = finance.bookAge(orderBook, Date.parse(at));
    if (age === null || age > finance.MAX_BOOK_AGE_SECONDS) return state;
    const seen = observe(state, orderBook);
    const execution = finance.buy(remaining(seen, orderBook).asks, order.reserved, order.fees, { limitPrice: order.limitPrice });
    if (!["filled", "partial"].includes(execution.status)) return state;
    const contract = Object.fromEntries(["conditionId", "eventId", "question", "category", "outcomeIndex", "outcome", "tokenId", "url"].map(key => [key, order[key]]));
    const next = book(seen, contract, execution, { id: `${order.id}:${order.fills + 1}`, at, orderId, fromReserve: true });
    const unspent = subtract(order.reserved, execution.total);
    const done = execution.status === "filled";
    return {
      ...next, cash: done ? add(next.cash, unspent) : next.cash,
      orders: next.orders.map(item => item === order
        ? { ...order, status: done ? "filled" : "open", reserved: done ? 0 : unspent, fills: order.fills + 1, lastBook: stamp }
        : item)
    };
  }

  function cancelOrder(state, orderId, at) {
    const order = state.orders.find(item => item.id === orderId && item.status === "open");
    if (!order) return state;
    return {
      ...state, cash: add(state.cash, order.reserved),
      orders: state.orders.map(item => item === order ? { ...order, status: "cancelled", reserved: 0, closedAt: at } : item)
    };
  }

  function closeShares(state, position, shares, proceeds, trade) {
    const whole = finance.toMicro(shares) === finance.toMicro(position.shares);
    const cost = whole ? position.cost : add(position.cost * (shares / position.shares));
    const rest = { ...position, shares: subtract(position.shares, shares), cost: subtract(position.cost, cost) };
    return {
      ...state, cash: add(state.cash, proceeds),
      positions: state.positions.flatMap(item => item === position ? (whole ? [] : [rest]) : [item]),
      trades: [...state.trades, { ...trade, shares, amount: proceeds, cost, realized: subtract(proceeds, cost), dataType: "SIMULATED" }]
    };
  }

  function contractOf(position) {
    const { id: _id, shares: _shares, cost: _cost, openedAt: _openedAt, ...contract } = position;
    return contract;
  }

  function sellPosition(state, { id, positionId, execution, book: orderBook = null, at }) {
    if (!ensureNew(state, id)) return state;
    const position = state.positions.find(item => item.id === positionId);
    if (!position) throw new PortfolioError("La posición ya no existe.");
    if (!["filled", "partial"].includes(execution?.status)) throw new PortfolioError("No hay órdenes de compra para vender ahora.");
    if (execution.shares > position.shares) throw new PortfolioError("No puedes vender más contratos de los que tienes.");
    const seen = take(observe(state, orderBook), position.tokenId, "bids", execution.fills);
    return closeShares(seen, position, execution.shares, execution.total, {
      id, at, kind: "SELL", ...contractOf(position), price: execution.averagePrice, fees: execution.fees
    });
  }

  /* Applies final payouts once and scores the decisions stored beforehand. */
  function settle(state, market, at) {
    if (market.resolution?.status !== "resolved") return state;
    const { payouts } = market.resolution;
    let next = state;
    for (const order of state.orders.filter(item => item.conditionId === market.conditionId)) next = cancelOrder(next, order.id, at);
    for (const position of state.positions.filter(item => item.conditionId === market.conditionId)) {
      const price = payouts[position.outcomeIndex];
      next = closeShares(forget(next, position.tokenId), position, position.shares, add(position.shares * price), {
        id: `settle:${position.id}:${at}`, at, kind: "SETTLE", ...contractOf(position), price, fees: 0
      });
    }
    if (!next.decisions.some(item => item.conditionId === market.conditionId && !item.result)) return next;
    return {
      ...next, decisions: next.decisions.map(item => item.conditionId !== market.conditionId || item.result ? item : {
        ...item, result: {
          at, payout: payouts[item.outcomeIndex],
          // Hypothetical profit of holding to resolution, even if sold earlier.
          heldPnl: item.shares === null ? null : subtract(add(item.shares * payouts[item.outcomeIndex]), item.capital)
        }
      })
    };
  }

  /* `books` maps tokenId to an order book; positions sell into real bids. */
  function valuation(state, books, feesByToken = {}) {
    const positions = state.positions.map(position => {
      const orderBook = books[position.tokenId];
      const fees = feesByToken[position.tokenId];
      const exit = orderBook?.status === "available" && fees ? finance.sell(remaining(state, orderBook, position.tokenId).bids, position.shares, fees) : null;
      // Unsellable shares are worth zero today: this is a liquidation value.
      const value = exit && ["filled", "partial"].includes(exit.status) ? exit.total : exit?.status === "no_liquidity" ? 0 : null;
      return { ...position, liquidation: value, unrealized: value === null ? null : subtract(value, position.cost), partial: exit?.status === "partial" };
    });
    const complete = positions.every(position => position.liquidation !== null);
    const cash = add(state.cash, reserved(state));
    return {
      positions, complete, committed: committed(state), reserved: reserved(state), available: state.cash,
      equity: complete ? add(cash, ...positions.map(position => position.liquidation)) : null,
      costEquity: add(cash, committed(state)),
      unrealized: complete ? add(0, ...positions.map(position => position.unrealized)) : null
    };
  }

  function markEquity(state, value, at) {
    if (!Number.isFinite(value) || state.equity.at(-1)?.value === value) return state;
    const equity = [...state.equity, { at, value }];
    return { ...state, equity: equity.length > MAX_EQUITY_POINTS ? thin(equity) : equity };
  }

  /*
   * Halves the older half but keeps the start, the peak and the worst fall:
   * forgetting the peak would silently lift the limit on losses.
   */
  function thin(points) {
    let peak = 0;
    let worst = 0;
    const fall = [0, 0];
    points.forEach(({ value }, index) => {
      if (value >= points[peak].value) peak = index;
      const current = 1 - value / points[peak].value;
      if (current > worst) { worst = current; fall.splice(0, 2, peak, index); }
    });
    const kept = new Set([0, peak, ...fall]);
    return points.filter((_, index) => kept.has(index) || index >= points.length / 2 || index % 2 === 0);
  }

  function drawdown(points) {
    let peak = 0;
    let maximum = 0;
    let current = 0;
    for (const { value } of points) {
      peak = Math.max(peak, value);
      current = peak ? (peak - value) / peak : 0;
      maximum = Math.max(maximum, current);
    }
    return { current, maximum };
  }

  /* The start counts too: versions before this one could forget the peak. */
  const curve = (state, equity = null) => [{ value: state.initialCash }, ...state.equity, ...(Number.isFinite(equity) ? [{ value: equity }] : [])];

  /* Positions closed at a loss in a row. Selling one in parts is one result. */
  function losingStreak(trades) {
    const current = new Map();
    const results = new Set();
    for (const trade of trades) {
      const result = current.get(trade.tokenId) || { shares: 0n, realized: 0n };
      current.set(trade.tokenId, result);
      result.shares += trade.kind === "BUY" ? finance.toMicro(trade.shares) : -finance.toMicro(trade.shares);
      if (trade.realized === null) continue;
      result.realized += finance.toMicro(trade.realized);
      // Ordered by their last sale.
      results.delete(result);
      results.add(result);
      if (result.shares <= 0n) current.delete(trade.tokenId);
    }
    const latest = [...results].reverse();
    const end = latest.findIndex(result => result.realized >= 0n);
    return end === -1 ? latest.length : end;
  }

  function exposure(state, value) {
    const groups = key => {
      const totals = {};
      for (const item of [...state.positions, ...state.orders.filter(order => order.status === "open")]) {
        totals[item[key]] = add(totals[item[key]] || 0, item.cost ?? item.reserved);
      }
      return totals;
    };
    return {
      equity: value.equity ?? value.costEquity, cash: state.cash, committed: add(value.committed, value.reserved),
      byEvent: groups("eventId"), byCategory: groups("category"), eventKey,
      drawdown: drawdown(curve(state, value.equity)).current, consecutiveLosses: losingStreak(state.trades)
    };
  }

  /*
   * Mean of a figure with its approximate 95 % interval. Contracts of one event
   * resolve together, so the spread is measured between events, not contracts.
   */
  function meanInterval(items, measure) {
    const events = new Map();
    const values = items.map(measure);
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
    items.forEach((item, index) => events.set(item.eventId, (events.get(item.eventId) || 0) + values[index] - mean));
    if (events.size < MIN_SAMPLE) return null;
    const squares = [...events.values()].reduce((sum, value) => sum + value ** 2, 0);
    const error = Math.sqrt(events.size / (events.size - 1) * squares) / values.length;
    // Student's t for this many events, within 0.01 from 30 on.
    const margin = (1.96 + 2.5 / (events.size - 1)) * error;
    return { mean, low: mean - margin, high: mean + margin, events: events.size };
  }

  function performance(state) {
    const closed = state.trades.filter(trade => trade.realized !== null);
    const sum = items => add(0, ...items);
    const wins = closed.filter(trade => trade.realized > 0);
    const gains = sum(wins.map(trade => trade.realized));
    const losses = -sum(closed.filter(trade => trade.realized < 0).map(trade => trade.realized));
    const byCategory = {};
    for (const trade of closed) {
      const entry = byCategory[trade.category] ||= { trades: 0, realized: 0 };
      entry.trades += 1;
      entry.realized = add(entry.realized, trade.realized);
    }
    // One forecast per market: repeated decisions are not independent evidence.
    const forecasts = new Map();
    for (const item of state.decisions) {
      if (item.probability !== null && item.marketProbability !== null && [0, 1].includes(item.result?.payout) && !forecasts.has(item.conditionId)) {
        forecasts.set(item.conditionId, item);
      }
    }
    const scored = [...forecasts.values()];
    const mean = values => values.reduce((total, value) => total + value, 0) / values.length;
    const brier = key => scored.length ? mean(scored.map(item => (item[key] - item.result.payout) ** 2)) : null;
    const logLoss = key => scored.length ? mean(scored.map(item => {
      const p = Math.min(1 - 1e-6, Math.max(1e-6, item[key]));
      return -Math.log(item.result.payout ? p : 1 - p);
    })) : null;
    const bins = [0, 0.2, 0.4, 0.6, 0.8].map(from => {
      const items = scored.filter(item => item.probability >= from && (item.probability < from + 0.2 || (from === 0.8 && item.probability === 1)));
      return {
        from, to: from + 0.2, count: items.length,
        predicted: items.length ? mean(items.map(item => item.probability)) : null,
        observed: items.length ? mean(items.map(item => item.result.payout)) : null
      };
    });
    return {
      closed: closed.length, realized: sum(closed.map(trade => trade.realized)),
      fees: sum(state.trades.map(trade => trade.fees)),
      winRate: closed.length ? wins.length / closed.length : null,
      profitFactor: losses > 0 ? gains / losses : null, byCategory,
      drawdown: drawdown(curve(state)).maximum,
      forecasts: scored.length, sufficientSample: scored.length >= MIN_SAMPLE, minimumSample: MIN_SAMPLE,
      brier: brier("probability"), marketBrier: brier("marketProbability"),
      logLoss: logLoss("probability"), marketLogLoss: logLoss("marketProbability"),
      // Positive: smaller squared error than the market.
      versusMarket: meanInterval(scored, item => (item.marketProbability - item.result.payout) ** 2 - (item.probability - item.result.payout) ** 2),
      biasInterval: meanInterval(scored, item => item.probability - item.result.payout),
      bias: scored.length ? mean(scored.map(item => item.probability - item.result.payout)) : null,
      calibration: bins
    };
  }

  /* Losses against liquidation value (or cost when no mark is available). */
  function stress(value) {
    const worth = position => position.liquidation ?? position.cost;
    const total = positions => add(0, ...positions.map(worth));
    const events = new Map();
    for (const position of value.positions) events.set(position.eventId, [...(events.get(position.eventId) || []), position]);
    const largest = [...events.values()].map(total).sort((a, b) => b - a)[0] || 0;
    const equity = value.equity ?? value.costEquity;
    return [
      ["Caída del 20 % en todas las posiciones", total(value.positions) * 0.2],
      ["Pierde el evento con mayor exposición", largest],
      ["Ampliación del spread en 5 centavos", add(0, ...value.positions.map(position => Math.min(worth(position), position.shares * 0.05)))],
      ["Pierden todas las posiciones", total(value.positions)]
    ].map(([label, loss]) => ({ label, loss: add(loss), share: equity ? loss / equity : null }));
  }

  function toCsv(state) {
    const columns = ["at", "kind", "question", "outcome", "category", "shares", "price", "fees", "amount", "cost", "realized", "dataType", "conditionId", "tokenId", "id"];
    const cell = value => {
      if (value === null || value === undefined) return "";
      let text = String(value);
      // Market titles are third-party text: stop spreadsheets running formulas.
      if (typeof value === "string" && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
      return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
    };
    return [columns.join(","), ...state.trades.map(trade => columns.map(column => cell(trade[column])).join(","))].join("\r\n") + "\r\n";
  }

  const portfolio = {
    PortfolioError, MIN_SAMPLE, observe, remaining, quoteBuy, create, validate, parseBackup, recordDecision, openPosition, placeOrder, matchOrder, cancelOrder,
    sellPosition, settle, valuation, markEquity, drawdown, exposure, performance, stress, toCsv, eventKey
  };
  if (typeof module !== "undefined" && module.exports) module.exports = portfolio;
  root.PelePortfolio = portfolio;
})(globalThis);
