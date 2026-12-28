"use strict";

/*
 * Alerts for expected value and risk. Each one fires when its condition starts
 * and fires again only after the condition has clearly ended, so a figure that
 * hovers around its limit does not repeat the alert.
 */
(function exposeAlerts(root) {
  const node = typeof require === "function" && typeof module !== "undefined";
  const finance = node ? require("./finance") : root.PeleFinance;
  const engine = node ? require("./decision") : root.PeleDecision;

  const RULES = Object.freeze({ minimumRoi: 0.05, exitAdvantage: 0.02, rearmShare: 0.9 });
  const MAX_EVENTS = 50;
  const percent = value => `${(value * 100).toLocaleString("es-ES", { maximumFractionDigits: 1 })} %`;

  /* true: on, false: clearly off, null: between both or without data. */
  const level = (value, on, off) => !Number.isFinite(value) ? null : value >= on ? true : value <= off ? false : null;

  /* Without a full book this is a one-share quote: the NO ask mirrors the YES bid. */
  function indicativeAsk(market, outcomeIndex) {
    if (!market) return null;
    if (outcomeIndex === market.yesIndex) return market.bestAsk;
    return Number.isFinite(market.bestBid) ? 1 - market.bestBid : null;
  }

  function valueSignals({ decisions, positions, markets, books, isOpen }) {
    const estimates = new Map(decisions.filter(item => !item.result && item.probability !== null).map(item => [item.tokenId, item]));
    return [...estimates.values()].map(item => {
      const market = markets.get(item.conditionId);
      const open = Boolean(market) && isOpen(market);
      const href = `#analizar/${item.conditionId}`;
      const name = `${item.question} · ${item.outcome === "Yes" ? "Sí" : item.outcome}`;
      const position = positions.find(held => held.tokenId === item.tokenId);
      if (position) {
        const exit = open ? finance.sell(books[item.tokenId]?.bids, position.shares, market.fees) : null;
        const net = exit?.status === "filled" ? exit.total / position.shares : NaN;
        return {
          key: `exit:${item.tokenId}:${item.id}`, href, quiet: true, active: level(net - item.probability, RULES.exitAdvantage, 0),
          label: `Vender ahora pagaría ${percent(net)} por contrato, más que tu estimación de ${percent(item.probability)}: ${name}`
        };
      }
      const value = open ? finance.expectedValue(finance.indicativeExecution(indicativeAsk(market, item.outcomeIndex), market.fees), item.probability) : {};
      return {
        key: `value:${item.tokenId}:${item.id}`, href, quiet: true, active: level(value.expectedRoi, RULES.minimumRoi, 0),
        label: `Retorno esperado de ${percent(value.expectedRoi)} para un contrato con tu estimación: ${name}`
      };
    });
  }

  function riskSignals({ risk, eventNames, limits = engine.DEFAULT_LIMITS }) {
    const signal = (key, name, value, limit) => ({
      key: `risk:${key}`, href: "#portafolio", active: value > limit ? true : value <= limit * RULES.rearmShare ? false : null,
      label: `${name}: ${percent(value)}, por encima del límite de ${percent(limit)}`
    });
    const share = amount => amount / risk.equity;
    return [
      signal("total", "Exposición total", share(risk.committed), limits.maxExposurePct),
      signal("drawdown", "Caída desde el máximo", risk.drawdown, limits.maxDrawdownPct),
      ...Object.entries(risk.byCategory).map(([name, amount]) => signal(`category:${name}`, `Exposición a ${name}`, share(amount), limits.maxCategoryPct)),
      ...Object.entries(risk.byEvent).map(([id, amount]) => signal(`event:${id}`, `Exposición al evento «${eventNames[id] || id}»`, share(amount), limits.maxEventPct)),
      {
        key: "risk:losses", href: "#portafolio", active: risk.consecutiveLosses >= limits.maxConsecutiveLosses,
        label: `${risk.consecutiveLosses} pérdidas consecutivas: el límite es ${limits.maxConsecutiveLosses}`
      }
    ];
  }

  const empty = () => ({ version: 1, active: {}, events: [] });

  function restore(saved) {
    const valid = saved?.version === 1 && saved.active && typeof saved.active === "object" && Array.isArray(saved.events)
      && saved.events.every(event => typeof event?.label === "string" && typeof event.at === "string" && /^#/.test(event.href));
    return valid ? saved : empty();
  }

  function update(state, signals, at) {
    const active = {};
    const events = [];
    for (const signal of signals) {
      const before = state.active[signal.key];
      if (signal.active === null) {
        if (before !== undefined) active[signal.key] = before;
        continue;
      }
      active[signal.key] = signal.active;
      // The user has just seen the first value of an estimate: it is no news.
      if (signal.active && !before && !(signal.quiet && before === undefined)) events.push({ label: signal.label, href: signal.href, at });
    }
    return { version: 1, active, events: [...events, ...state.events].slice(0, MAX_EVENTS) };
  }

  const alerts = { RULES, indicativeAsk, valueSignals, riskSignals, empty, restore, update };
  if (typeof module !== "undefined" && module.exports) module.exports = alerts;
  root.PeleAlerts = alerts;
})(globalThis);
