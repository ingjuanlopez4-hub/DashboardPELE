"use strict";

const fs = require("node:fs/promises");
const { setTimeout: sleep } = require("node:timers/promises");
const { normalizeMarket } = require("../serverless/market-data");
const { evaluate, exportRules } = require("../web/assets/watch");

function parseConfig(config) {
  if (config?.version !== 1 || !Array.isArray(config.markets) || !config.markets.length) {
    throw new Error("Exporta una lista de vigilancia desde PELE.");
  }
  const { markets } = exportRules(config.markets);
  if (new Set(markets.map(m => m.id)).size !== markets.length) throw new Error("Mercados duplicados.");
  markets.forEach(({ rules }, i) => {
    if (Object.keys(rules).some(key => config.markets[i].rules?.[key] !== rules[key])) {
      throw new Error("Umbrales inválidos. Usa enteros de 1 a 100.");
    }
  });
  return markets;
}

async function readMarkets(batch, request = fetch) {
  const url = new URL("https://gamma-api.polymarket.com/markets");
  url.searchParams.set("limit", batch.length);
  for (const { id } of batch) url.searchParams.append("condition_ids", id);
  const response = await request(url, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error("Gamma HTTP " + response.status);
  const rows = await response.json();
  if (!Array.isArray(rows)) throw new Error("Respuesta de Gamma inválida.");
  return new Map(rows.filter(row => typeof row?.conditionId === "string")
    .map(row => [row.conditionId.toLowerCase(), row]));
}

async function checkMarket(config, previous, raw, notify, now = new Date().toISOString()) {
  if (!raw || raw.conditionId?.toLowerCase() !== config.id) throw new Error("Mercado sin lectura.");
  const market = normalizeMarket(raw);
  if (!Number.isFinite(Date.parse(market.updatedAt))) throw new Error("Lectura sin fecha.");
  const record = { ...previous, ...config };
  const updated = evaluate(record, {
    probability: market.probability, activityScore: market.intelligence.activityScore,
    spread: market.spread, sourceUpdatedAt: market.updatedAt
  }, now);
  const fresh = (updated.events || []).filter(event =>
    !record.events?.some(old => old.fingerprint === event.fingerprint));
  if (fresh.length) {
    await notify(["PELE · " + market.question.slice(0, 500), ...fresh.map(event => event.label),
      market.updatedAt, market.url].join("\n"));
  }
  return updated;
}

function notifier(env, request = fetch) {
  const { PELE_TELEGRAM_TOKEN: token, PELE_TELEGRAM_CHAT_ID: chat } = env;
  if (!token && !chat) return message => console.log(message);
  if (!token || !chat) throw new Error("Falta el token o el chat de Telegram.");
  return async text => {
    try {
      const response = await request("https://api.telegram.org/bot" + token + "/sendMessage", {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(10000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true })
      });
      if (!response.ok || !(await response.json()).ok) throw new Error();
    } catch {
      throw new Error("Telegram no confirmó la entrega.");
    }
  };
}

async function main() {
  const args = process.argv.slice(2);
  const file = args.find(arg => !arg.startsWith("--"));
  if (!file) throw new Error("Indica la ruta del archivo pele-watch.json.");
  const markets = parseConfig(JSON.parse(await fs.readFile(file, "utf8")));
  const notify = notifier(process.env);
  const path = file + ".state";
  let state = {};
  try {
    const saved = JSON.parse(await fs.readFile(path, "utf8"));
    for (const { id } of markets) if (saved[id]) state[id] = saved[id];
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  do {
    let checked = 0;
    for (let i = 0; i < markets.length; i += 20) {
      const batch = markets.slice(i, i + 20);
      let rows;
      try { rows = await readMarkets(batch); }
      catch (error) { console.warn(error.message); continue; }
      for (const market of batch) {
        const { id } = market;
        try {
          state[id] = await checkMarket(market, state[id], rows.get(id), notify);
          checked++;
        } catch (error) { console.warn(id, error.message); }
      }
      await fs.writeFile(path + ".tmp", JSON.stringify(state), { mode: 0o600 });
      await fs.rename(path + ".tmp", path);
    }
    console.log(new Date().toISOString(), checked + "/" + markets.length + " mercados procesados");
    if (args.includes("--once")) {
      if (checked !== markets.length) process.exitCode = 1;
      return;
    }
    await sleep(300000);
  } while (true);
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { parseConfig, readMarkets, checkMarket, notifier };
