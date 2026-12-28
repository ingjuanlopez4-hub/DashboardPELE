"use strict";

/*
 * PELE finance core: execution cost and expected value of binary contracts.
 *
 * Money and share quantities are integers of 1e-6 (micro) held in BigInt, so
 * sums never accumulate binary floating point error. Costs round up and
 * proceeds round down: rounding can never flatter a result.
 *
 * Missing data yields { status: "insufficient_data", reasons }, never a zero.
 */
(function exposeFinance(root) {
  const MICRO = 1000000n;
  const FEE_SCALE = 1000000000000n;
  const MAX_BOOK_AGE_SECONDS = 60;

  function number(value) {
    if (value === null || value === undefined || value === "" || typeof value === "boolean") return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  function toMicro(value) {
    const parsed = number(value);
    if (parsed === null || Math.abs(parsed) > 1e12) return null;
    // toFixed(6) is exact for the 6-decimal inputs published by the exchange.
    const [whole, fraction] = Math.abs(parsed).toFixed(6).split(".");
    const micro = BigInt(whole) * MICRO + BigInt(fraction);
    return parsed < 0 ? -micro : micro;
  }

  const fromMicro = value => Number(value) / 1e6;
  const ceilDiv = (a, b) => (a + b - 1n) / b;
  const insufficient = (...reasons) => ({ status: "insufficient_data", reasons });

  /*
   * Fee parameters as published per market by Gamma. `feesEnabled: false` is a
   * published zero; anything unpublished or malformed stays unknown.
   */
  function normalizeFees(raw) {
    if (raw?.feesEnabled === false) {
      return { status: "available", rate: 0, exponent: 1, takerOnly: true, type: null, source: "gamma" };
    }
    const schedule = raw?.feeSchedule;
    const rate = number(schedule?.rate);
    const exponent = number(schedule?.exponent);
    if (rate === null || rate < 0 || rate > 1 || exponent === null || exponent < 0 || exponent > 10) {
      return { status: "unavailable", reason: "fee_schedule_not_published", source: "gamma" };
    }
    return {
      status: "available", rate, exponent, takerOnly: schedule.takerOnly !== false,
      type: raw.feeType ? String(raw.feeType) : null, source: "gamma"
    };
  }

  // Taker fee for one share, scaled by 1e12: rate * (p * (1 - p)) ^ exponent.
  function feePerShare(price, fees) {
    return BigInt(Math.ceil(fees.rate * (price * (1 - price)) ** fees.exponent * 1e12 - 1e-3));
  }

  function takerFee(shares, price, fees) {
    const size = toMicro(shares);
    const cleanPrice = number(price);
    if (fees?.status !== "available" || size === null || size < 0n || cleanPrice === null || cleanPrice < 0 || cleanPrice > 1) return null;
    return fromMicro(ceilDiv(size * feePerShare(cleanPrice, fees), FEE_SCALE));
  }

  function normalizeLevels(levels, side) {
    if (!Array.isArray(levels)) return null;
    const clean = [];
    for (const level of levels) {
      const price = number(level?.price);
      const size = number(level?.size);
      if (price === null || size === null || price <= 0 || price >= 1 || size < 0) return null;
      if (size > 0) clean.push({ price, size });
    }
    return clean.sort((a, b) => side === "asks" ? a.price - b.price : b.price - a.price);
  }

  /* Seconds since a book arrived. `receivedAt` is set by the reader: comparing
     the server's clock with a device that is behind makes any book look new. */
  function bookAge(book, now) {
    const at = Date.parse(book?.receivedAt ?? book?.fetchedAt);
    return Number.isFinite(at) && Number.isFinite(now) ? Math.max(0, (now - at) / 1000) : null;
  }

  function summarize(fills, requested, spent, unfilled) {
    const shares = fills.reduce((sum, fill) => sum + fill.shares, 0n);
    const notional = fills.reduce((sum, fill) => sum + fill.notional, 0n);
    const fees = fills.reduce((sum, fill) => sum + fill.fee, 0n);
    if (shares === 0n) return { status: "no_liquidity", requested: fromMicro(requested), shares: 0, fees: 0, levels: 0 };
    const best = fills[0].price;
    const average = Number(notional) / Number(shares);
    return {
      status: unfilled > 0n ? "partial" : "filled",
      requested: fromMicro(requested), shares: fromMicro(shares), notional: fromMicro(notional),
      fees: fromMicro(fees), total: fromMicro(spent), unfilled: fromMicro(unfilled),
      bestPrice: best, averagePrice: average, slippage: Math.abs(average - best),
      effectivePrice: Number(spent) / Number(shares), levels: fills.length,
      fills: fills.map(fill => ({ price: fill.price, shares: fromMicro(fill.shares) }))
    };
  }

  /* Spend `capital`, fees included, against the ask side. */
  function buy(asks, capital, fees, { limitPrice = null } = {}) {
    const budget = toMicro(capital);
    const book = normalizeLevels(asks, "asks");
    if (budget === null || budget <= 0n) return insufficient("invalid_capital");
    if (!book) return insufficient("invalid_order_book");
    if (fees?.status !== "available") return insufficient("fee_schedule_not_published");
    let remaining = budget;
    const fills = [];
    let exhausted = true;
    for (const level of book) {
      if (limitPrice !== null && level.price > limitPrice) break;
      const price = toMicro(level.price);
      const unitFee = feePerShare(level.price, fees);
      const unit = price * MICRO + unitFee;
      let shares = remaining * FEE_SCALE / unit;
      const available = toMicro(level.size);
      const wholeLevel = shares >= available;
      if (wholeLevel) shares = available;
      let notional = ceilDiv(shares * price, MICRO);
      let fee = ceilDiv(shares * unitFee, FEE_SCALE);
      while (shares > 0n && notional + fee > remaining) {
        shares -= 1n;
        notional = ceilDiv(shares * price, MICRO);
        fee = ceilDiv(shares * unitFee, FEE_SCALE);
      }
      if (shares > 0n) {
        fills.push({ price: level.price, shares, notional, fee });
        remaining -= notional + fee;
      }
      if (!wholeLevel || remaining === 0n) { exhausted = false; break; }
    }
    // Sub-share dust left by rounding is not an unfilled order.
    const unfilled = exhausted ? remaining : 0n;
    return summarize(fills, budget, budget - remaining, unfilled);
  }

  /* Sell `shares` against the bid side; `total` is net of fees. */
  function sell(bids, shares, fees, { limitPrice = null } = {}) {
    const size = toMicro(shares);
    const book = normalizeLevels(bids, "bids");
    if (size === null || size <= 0n) return insufficient("invalid_shares");
    if (!book) return insufficient("invalid_order_book");
    if (fees?.status !== "available") return insufficient("fee_schedule_not_published");
    let remaining = size;
    let proceeds = 0n;
    const fills = [];
    for (const level of book) {
      if (remaining === 0n || (limitPrice !== null && level.price < limitPrice)) break;
      const available = toMicro(level.size);
      const quantity = remaining < available ? remaining : available;
      const notional = quantity * toMicro(level.price) / MICRO;
      const fee = ceilDiv(quantity * feePerShare(level.price, fees), FEE_SCALE);
      fills.push({ price: level.price, shares: quantity, notional, fee });
      proceeds += notional - fee;
      remaining -= quantity;
    }
    return summarize(fills, size, proceeds, remaining);
  }

  /*
   * Expected value of holding a filled purchase to resolution. The ask already
   * contains the spread, so no spread is deducted here. `probability` is that
   * of the purchased outcome.
   */
  function expectedValue(execution, probability) {
    const p = number(probability);
    if (!execution || !["filled", "partial"].includes(execution.status)) {
      return insufficient(...(execution?.reasons || [execution?.status || "missing_execution"]));
    }
    if (p === null || p < 0 || p > 1) return insufficient("missing_probability");
    const { shares, total: capital, notional, fees } = execution;
    return {
      status: "available", probability: p, capital,
      expectedValue: p * shares - capital,
      grossExpectedValue: p * shares - notional,
      expectedRoi: (p * shares - capital) / capital,
      maxProfit: shares - capital, maxLoss: capital,
      breakEven: capital / shares, lossProbability: 1 - p, costs: fees
    };
  }

  /* EV when only a published best ask is known: valid for one share, no depth. */
  function indicativeExecution(bestAsk, fees) {
    const price = number(bestAsk);
    if (price === null || price <= 0 || price >= 1) return insufficient("missing_best_ask");
    if (fees?.status !== "available") return insufficient("fee_schedule_not_published");
    return { ...buy([{ price, size: 1 }], 2, fees), status: "filled", unfilled: 0, indicative: true };
  }

  const finance = {
    MAX_BOOK_AGE_SECONDS, bookAge, number, toMicro, fromMicro, insufficient, normalizeFees, normalizeLevels, takerFee,
    buy, sell, expectedValue, indicativeExecution
  };
  if (typeof module !== "undefined" && module.exports) module.exports = finance;
  root.PeleFinance = finance;
})(globalThis);
