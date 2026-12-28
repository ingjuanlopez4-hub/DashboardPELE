"use strict";

/*
 * Deterministic decision engine. It returns a state with its evidence, never a
 * score, and "do not trade" is a normal result.
 */
(function exposeDecision(root) {
  const finance = typeof require === "function" && typeof module !== "undefined"
    ? require("./finance") : root.PeleFinance;

  /* Experimental defaults for simulation. They are not validated advice. */
  const DEFAULT_LIMITS = Object.freeze({
    maxTradePct: 0.03, maxEventPct: 0.1, maxCategoryPct: 0.25, maxExposurePct: 0.5,
    maxDrawdownPct: 0.15, maxConsecutiveLosses: 5,
    maxSpread: 0.05, maxSlippage: 0.03, maxRoundTripLoss: 0.15, maxBookAgeSeconds: finance.MAX_BOOK_AGE_SECONDS
  });

  const REASONS = {
    invalid_capital: "Indica un capital mayor que cero.",
    invalid_order_book: "El libro de órdenes no está disponible o no es válido.",
    fee_schedule_not_published: "Polymarket no publicó la comisión de este mercado.",
    no_liquidity: "No hay órdenes de venta que ejecutar.",
    missing_probability: "Falta tu estimación de probabilidad.",
    missing_execution: "No hay una ejecución simulada.",
    stale_book: "El libro de órdenes está desactualizado.",
    missing_mid: "Falta uno de los dos lados del libro; no hay probabilidad de mercado fiable.",
    market_not_open: "El mercado no está abierto a operaciones."
  };

  const percent = value => `${(value * 100).toLocaleString("es-ES", { maximumFractionDigits: 1 })} %`;

  const points = value => `${(value * 100).toLocaleString("es-ES", { maximumFractionDigits: 1 })} pp`;

  function midpoint(book) {
    const bid = book?.bids?.[0]?.price;
    const ask = book?.asks?.[0]?.price;
    return Number.isFinite(bid) && Number.isFinite(ask) ? { mid: (bid + ask) / 2, spread: ask - bid } : null;
  }

  /*
   * A resting purchase fills only once the price has fallen to its limit, so
   * today's higher bids will not be there: they move down with the spread.
   */
  function bidsAtLimit(book, limitPrice) {
    const spread = midpoint(book)?.spread;
    if (spread === undefined) return book?.bids;
    const highest = finance.fromMicro(finance.toMicro(limitPrice - spread));
    return highest > 0 ? book.bids.map(level => ({ ...level, price: Math.min(level.price, highest) })) : [];
  }

  /* Losses that stop every new purchase, pending orders included. */
  function buyingBlock(risk, limits = DEFAULT_LIMITS) {
    if (risk.drawdown > limits.maxDrawdownPct + 1e-9) return `El portafolio cayó ${percent(risk.drawdown)} desde su máximo`;
    if (risk.consecutiveLosses >= limits.maxConsecutiveLosses) return `${risk.consecutiveLosses} pérdidas consecutivas`;
    return null;
  }

  function riskChecks({ capital, shares, market, exposure, limits }) {
    const { equity } = exposure;
    const checks = [
      ["trade", "Capital por operación", capital / equity, limits.maxTradePct],
      ["event", "Exposición al mismo evento", ((exposure.byEvent[exposure.eventKey(market)] || 0) + capital) / equity, limits.maxEventPct],
      ["category", "Exposición a la categoría", ((exposure.byCategory[market.category] || 0) + capital) / equity, limits.maxCategoryPct],
      ["total", "Exposición total", (exposure.committed + capital) / equity, limits.maxExposurePct],
      ["drawdown", "Caída desde el máximo", exposure.drawdown, limits.maxDrawdownPct]
    ].map(([key, label, value, limit]) => ({
      key, label, value, limit, passed: value <= limit + 1e-9, text: `${label}: ${percent(value)} de un máximo de ${percent(limit)}`
    }));
    checks.push({
      key: "losses", label: "Pérdidas consecutivas", value: exposure.consecutiveLosses, limit: limits.maxConsecutiveLosses,
      passed: exposure.consecutiveLosses < limits.maxConsecutiveLosses,
      text: `Pérdidas consecutivas: ${exposure.consecutiveLosses} de un máximo de ${limits.maxConsecutiveLosses}`
    });
    if (market.minimumOrderSize > 0) {
      checks.push({
        key: "minimum", label: "Orden mínima del mercado", value: shares, limit: market.minimumOrderSize, passed: shares >= market.minimumOrderSize,
        text: `El mercado ${shares >= market.minimumOrderSize ? "admite" : "rechaza"} este tamaño: mínimo ${market.minimumOrderSize} contratos`
      });
    }
    checks.push({
      key: "cash", label: "Capital disponible", value: capital, limit: exposure.cash, passed: capital <= exposure.cash,
      text: capital <= exposure.cash ? "Hay capital disponible suficiente" : "El capital disponible no alcanza"
    });
    return checks;
  }

  /*
   * `probability` is the user's estimate for the purchased outcome and `margin`
   * the uncertainty they declare around it (both 0-1). `bids` are those still
   * available to this portfolio, when it already sold to some.
   */
  function decide({ market, book, bids = book?.bids, execution, probability = null, margin = 0, exposure, limits = DEFAULT_LIMITS, open = true, now = Date.now() }) {
    const favorable = [];
    const unfavorable = [];
    const quote = midpoint(book);
    const age = finance.bookAge(book, now);
    const base = {
      marketProbability: quote?.mid ?? null, spread: quote?.spread ?? null,
      estimate: probability, interval: null, value: null, worstCase: null,
      dataAgeSeconds: age, favorable, unfavorable, checks: [], invalidation: [],
      engine: "pele_decision_v1", decidedAt: new Date(now).toISOString()
    };
    const finish = (status, reason, nextReview) => ({ ...base, status, reason, nextReview });
    const missing = [];
    if (!open) missing.push("market_not_open");
    if (book?.status !== "available") missing.push("invalid_order_book");
    else if (age === null || age > limits.maxBookAgeSeconds) missing.push("stale_book");
    else if (!quote) missing.push("missing_mid");
    if (!missing.length && !["filled", "partial"].includes(execution?.status)) {
      missing.push(...(execution?.reasons || [execution?.status || "missing_execution"]));
    }
    if (missing.length) {
      base.missing = missing;
      return finish("INSUFFICIENT_DATA", missing.map(code => REASONS[code] || code).join(" "), "Cuando se publiquen los datos que faltan");
    }

    const slippage = execution.averagePrice - execution.bestPrice;
    (quote.spread <= limits.maxSpread ? favorable : unfavorable).push(`Spread de ${points(quote.spread)}`);
    (slippage <= limits.maxSlippage ? favorable : unfavorable).push(`Deslizamiento de ${points(slippage)} para este tamaño`);
    // Cents of spread say little about cheap contracts: 1 of 2 cents is half the money.
    const exit = finance.sell(bids, execution.shares, market.fees);
    base.roundTripLoss = exit.status === "filled" ? 1 - exit.total / execution.total : null;
    const costlyExit = base.roundTripLoss === null || base.roundTripLoss > limits.maxRoundTripLoss;
    (costlyExit ? unfavorable : favorable).push(base.roundTripLoss === null
      ? "El libro no permite vender toda la posición ahora"
      : `Vender justo después de comprar perdería ${percent(base.roundTripLoss)} del capital`);
    if (execution.status === "partial") unfavorable.push("El libro no cubre todo el capital: ejecución parcial");
    if (probability === null) {
      return finish("WATCH", "Sin una estimación independiente no hay ventaja que evaluar. El precio del mercado no puede ser su propia referencia.", "Cuando tengas una estimación propia");
    }

    const low = Math.max(0, probability - margin);
    const high = Math.min(1, probability + margin);
    base.interval = [low, high];
    base.value = finance.expectedValue(execution, probability);
    base.worstCase = finance.expectedValue(execution, low);
    base.invalidation = [
      `Tu estimación baja de ${percent(base.value.breakEven)} (punto de equilibrio)`,
      `El precio efectivo supera ${percent(probability)}`,
      "Cambian las reglas o la fuente de resolución"
    ];
    base.checks = riskChecks({ capital: execution.total, shares: execution.shares, market, exposure, limits });
    const failed = base.checks.filter(check => !check.passed);
    (base.value.expectedValue > 0 ? favorable : unfavorable).push(`Retorno esperado neto de ${percent(base.value.expectedRoi)} con tu estimación`);
    (base.worstCase.expectedValue > 0 ? favorable : unfavorable).push(`Retorno esperado neto de ${percent(base.worstCase.expectedRoi)} en el extremo bajo de tu margen`);
    unfavorable.push(`Pierdes ${percent(1)} del capital si no ocurre, con probabilidad ${percent(1 - probability)} según tu estimación`);
    if (Math.abs(probability - quote.mid) > 0.2) unfavorable.push(`Tu estimación difiere ${points(Math.abs(probability - quote.mid))} del mercado: revisa si falta información`);

    if (base.value.expectedValue <= 0) return finish("REJECT", "El valor esperado neto no es positivo tras costes.", "Si cambia el precio o tu estimación");
    if (failed.length) return finish("RISK_BLOCKED", failed.map(check => check.text).join(". ") + ".", "Al reducir el tamaño o liberar exposición");
    if (quote.spread > limits.maxSpread || slippage > limits.maxSlippage || execution.status === "partial") {
      return finish("WAIT", "Hay valor esperado positivo, pero la ejecución es demasiado cara o incompleta.", "Cuando mejore la liquidez");
    }
    if (costlyExit) return finish("WAIT", "Hay valor esperado positivo solo si mantienes hasta la resolución: salir antes sería demasiado caro.", "Cuando mejore la liquidez de compra");
    if (base.worstCase.expectedValue <= 0) return finish("WAIT", "La ventaja desaparece dentro de tu propio margen de incertidumbre.", "Cuando reduzcas la incertidumbre o mejore el precio");
    return finish("ANALYZE", "La ventaja resiste costes y margen declarado. No está validada: depende de que tu estimación sea correcta.", "Antes de operar y ante cualquier noticia");
  }

  /* Recomputes the whole execution for each change instead of approximating. */
  function sensitivity({ asks, capital, fees, probability, margin = 0.05 }) {
    const scenario = (label, changes = {}) => {
      const levels = (changes.asks || asks).filter(level => level.price < 1 && level.size > 0);
      const execution = finance.buy(levels, changes.capital || capital, changes.fees || fees);
      const p = Math.min(1, Math.max(0, changes.probability ?? probability));
      const value = finance.expectedValue(execution, p);
      return {
        label, status: value.status, partial: execution.status === "partial",
        expectedValue: value.expectedValue ?? null, expectedRoi: value.expectedRoi ?? null, averagePrice: execution.averagePrice ?? null
      };
    };
    const step = Math.max(margin, 0.01);
    return [
      scenario("Caso base"),
      scenario(`Probabilidad −${points(step)}`, { probability: probability - step }),
      scenario(`Probabilidad +${points(step)}`, { probability: probability + step }),
      scenario("Precio +2 centavos", { asks: asks.map(level => ({ ...level, price: level.price + 0.02 })) }),
      scenario("Comisión ×2", { fees: { ...fees, rate: Math.min(1, fees.rate * 2) } }),
      scenario("Mitad de liquidez", { asks: asks.map(level => ({ ...level, size: level.size / 2 })) }),
      scenario("Capital ×5", { capital: capital * 5 })
    ];
  }

  const decision = { DEFAULT_LIMITS, REASONS, bidsAtLimit, buyingBlock, decide, midpoint, riskChecks, sensitivity };
  if (typeof module !== "undefined" && module.exports) module.exports = decision;
  root.PeleDecision = decision;
})(globalThis);
