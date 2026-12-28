"use strict";

(function exposeWatch(root) {
  const defaults = { price: 3, activity: 70, spread: 5 };

  function thresholds(values) {
    return Object.fromEntries(Object.entries(defaults).map(([name, fallback]) => {
      const value = values?.[name];
      return [name, Number.isInteger(value) && value >= 1 && value <= 100 ? value : fallback];
    }));
  }

  function evaluate(record, current, checkedAt) {
    const previous = record.snapshot || {};
    const sourceTime = Date.parse(current.sourceUpdatedAt);
    if (sourceTime < Date.parse(previous.sourceUpdatedAt)) return record;
    const rules = thresholds(record.rules);
    const events = Array.isArray(record.events) ? [...record.events] : [];
    function add(code, label) {
      const fingerprint = `${code}:${current.sourceUpdatedAt || checkedAt}`;
      if (!events.some(item => item.fingerprint === fingerprint)) {
        events.unshift({ code, label, fingerprint, at: checkedAt });
      }
    }
    if (Number.isFinite(current.probability) && Number.isFinite(previous.probability)) {
      const delta = (current.probability - previous.probability) * 100;
      // Decimal prices can differ by a few ulps at the threshold.
      if (Math.abs(delta) + 1e-10 >= rules.price) {
        const change = delta.toLocaleString("es-ES", { signDisplay: "always", maximumFractionDigits: 2 });
        add("probability_delta", `Precio de Sí ${change} pp`);
      }
    }
    function crossed(field, limit) {
      return Number.isFinite(previous[field]) && previous[field] < limit
        && Number.isFinite(current[field]) && current[field] >= limit;
    }
    if (crossed("activityScore", rules.activity)) {
      add("activity_pressure", `Presión de actividad ${current.activityScore}/100`);
    }
    if (crossed("spread", rules.spread / 100)) {
      add("wide_spread", `Spread ${(current.spread * 100).toLocaleString("es-ES")} %`);
    }
    return { ...record, snapshot: current, checkedAt, events: events.slice(0, 20) };
  }

  function exportRules(records) {
    const markets = Array.from(records, record => {
      if (!/^0x[0-9a-f]{64}$/i.test(record.id)) throw new Error("Identificador de mercado no compatible");
      return { id: record.id.toLowerCase(), rules: thresholds(record.rules) };
    });
    return { version: 1, markets };
  }

  const watch = { thresholds, evaluate, exportRules };
  if (typeof module !== "undefined" && module.exports) module.exports = watch;
  root.PeleWatch = watch;
})(globalThis);
