"use strict";

/* Comparison of Yahoo Finance assets: the figures come from /api/compare. */
(function compareAssets(root) {
  const { h, table, pct, signedPct, tone } = root.PeleDesk;
  const form = document.querySelector("#assets-form");
  const status = document.querySelector("#assets-status");
  const results = document.querySelector("#assets-results");
  const number = value => value.toLocaleString("es-ES", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const day = value => new Date(`${value}T00:00:00Z`).toLocaleDateString("es-ES", { dateStyle: "medium", timeZone: "UTC" });

  function reading({ value, low, high }) {
    if (value === null) return "Sin dato: uno de los dos no varía en esta moneda";
    if (low <= 0 && high >= 0) return "No se distingue de cero";
    const strength = Math.abs(value) >= 0.7 ? "mucho" : Math.abs(value) >= 0.3 ? "en parte" : "poco";
    return value > 0 ? `Se mueven juntos ${strength}` : `Se mueven al revés ${strength}`;
  }

  function show(payload) {
    const { assets, correlations, currency } = payload;
    const withoutDividends = assets.filter(asset => !asset.dividendsIncluded).map(asset => asset.symbol);
    results.replaceChildren(
      h("h4", null, `Rendimiento en ${currency}`),
      table("Del primer al último cierre común. El rendimiento pasado no predice el siguiente.",
        ["Activo", "Rendimiento", "Volatilidad anual", "Mayor caída"],
        assets.map(asset => [
          asset.originalCurrency === currency ? asset.symbol : `${asset.symbol} (cotiza en ${asset.originalCurrency})`,
          { text: signedPct(asset.totalReturn), tone: tone(asset.totalReturn) }, pct(asset.annualVolatility), pct(asset.maxDrawdown)
        ])),
      h("h4", null, "Correlación de los cambios diarios"),
      table("De −1 (al revés) a 1 (juntos). El intervalo del 95 % es aproximado.",
        ["Pareja", "Correlación", "Intervalo", "Lectura"],
        correlations.map(item => [
          item.symbols.join(" y "), item.value === null ? "Sin dato" : number(item.value),
          item.value === null ? "Sin dato" : `${number(item.low)} a ${number(item.high)}`, reading(item)
        ])),
      h("p", { class: "desk-note" }, "Si los mercados cierran a horas distintas, la correlación diaria sale más baja de lo real. También cambia con el tiempo: suele subir en las caídas."),
      ...(withoutDividends.length ? [h("p", { class: "desk-note" }, `Sin dividendos: ${withoutDividends.join(", ")}.`)] : [])
    );
    results.hidden = false;
    status.textContent = `${payload.returns + 1} sesiones comunes, del ${day(payload.from)} al ${day(payload.to)}. Fuente: Yahoo Finance.`;
  }

  form.addEventListener("submit", async event => {
    event.preventDefault();
    const button = form.querySelector("button");
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    // Old figures under new symbols would be misread.
    results.hidden = true;
    status.textContent = "Consultando cierres diarios…";
    try {
      const response = await fetch(`/api/compare?${new URLSearchParams(new FormData(form))}`, { headers: { Accept: "application/json" } });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload) throw new Error(payload?.error?.message || "El servicio no responde. Inténtalo más tarde");
      show(payload);
    } catch (error) {
      status.textContent = error instanceof TypeError ? "Sin conexión. Inténtalo de nuevo." : `${error.message}.`;
    } finally {
      button.disabled = false;
      button.removeAttribute("aria-busy");
    }
  });
})(globalThis);
