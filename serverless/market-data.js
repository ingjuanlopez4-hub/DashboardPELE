"use strict";

const { normalizeFees, normalizeLevels } = require("../web/assets/finance");

const GAMMA_MARKETS_URL = "https://gamma-api.polymarket.com/markets";
const CLOB_BOOK_URL = "https://clob.polymarket.com/book";
const DATA_API_URL = "https://data-api.polymarket.com";
const DEFAULT_LIMIT = 60;
const MAX_LIMIT = 100;
// Range → bucket width in seconds. Points wider than 30 min are published hours
// late, so the full range is completed with the last day.
const HISTORY_RANGES = { "1d": 300, "1w": 1800, "1m": 1800, max: 10800 };
const TIMEOUT_MS = 10000;
const ANALYTICS_TIMEOUT_MS = 5000;
const ANALYTICS_BATCH_SIZE = 20;
const GBM_PATHS = 1000;
const GBM_STEPS = 24;
const GBM_SHORT_TERM_DAYS = 7;

class MarketDataError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = "MarketDataError";
  }
}

const REGIONAL_SOURCE_DOMAINS = new Map([
  ["tse.jus.br", { publisher: "Tribunal Superior Eleitoral", country: "BR", language: "pt" }],
  ["ine.mx", { publisher: "Instituto Nacional Electoral", country: "MX", language: "es" }],
  ["banxico.org.mx", { publisher: "Banco de Mexico", country: "MX", language: "es" }],
  ["electoral.gob.ar", { publisher: "Camara Nacional Electoral", country: "AR", language: "es" }],
  ["indec.gob.ar", { publisher: "INDEC", country: "AR", language: "es" }],
  ["bcra.gob.ar", { publisher: "Banco Central de la Republica Argentina", country: "AR", language: "es" }],
  ["registraduria.gov.co", { publisher: "Registraduria Nacional", country: "CO", language: "es" }],
  ["dane.gov.co", { publisher: "DANE", country: "CO", language: "es" }],
  ["servel.cl", { publisher: "Servicio Electoral de Chile", country: "CL", language: "es" }],
  ["bcentral.cl", { publisher: "Banco Central de Chile", country: "CL", language: "es" }],
  ["onpe.gob.pe", { publisher: "ONPE", country: "PE", language: "es" }],
  ["bcrp.gob.pe", { publisher: "Banco Central de Reserva del Peru", country: "PE", language: "es" }],
  ["corteelectoral.gub.uy", { publisher: "Corte Electoral", country: "UY", language: "es" }],
  ["conmebol.com", { publisher: "CONMEBOL", country: "LATAM", language: "es" }]
]);

function nonNegativeNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function finiteNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function clamp(value, minimum = 0, maximum = 1) {
  return Math.min(Math.max(value, minimum), maximum);
}

function logarithmicScore(value, reference) {
  return clamp(Math.log10(1 + Math.max(value, 0)) / Math.log10(1 + reference));
}

function logit(probability) {
  const bounded = clamp(probability, 1e-6, 1 - 1e-6);
  return Math.log(bounded / (1 - bounded));
}

function seededRandom(value) {
  let seed = 2166136261;
  for (const character of String(value)) {
    seed ^= character.charCodeAt(0);
    seed = Math.imul(seed, 16777619);
  }
  return () => {
    seed += 0x6d2b79f5;
    let result = seed;
    result = Math.imul(result ^ result >>> 15, result | 1);
    result ^= result + Math.imul(result ^ result >>> 7, result | 61);
    return ((result ^ result >>> 14) >>> 0) / 4294967296;
  };
}

function percentile(sorted, probability) {
  const position = (sorted.length - 1) * probability;
  const lower = Math.floor(position);
  const fraction = position - lower;
  return sorted[lower + 1] === undefined
    ? sorted[lower]
    : sorted[lower] + fraction * (sorted[lower + 1] - sorted[lower]);
}

function estimateGbmVolatility(raw, probability) {
  const estimates = [];
  const periods = [
    ["oneHourPriceChange", 1, "change_1h"],
    ["oneDayPriceChange", 24, "change_24h"],
    ["oneWeekPriceChange", 168, "change_7d"]
  ];
  for (const [key, hours, source] of periods) {
    const change = finiteNumber(raw[key]);
    const previous = change === null ? null : probability - change;
    if (previous !== null && previous > 0.001 && previous < 0.999) {
      const annualized = Math.abs(logit(probability) - logit(previous)) / Math.sqrt(hours / (365 * 24));
      if (Number.isFinite(annualized) && annualized > 0) estimates.push({ value: Math.min(annualized, 3), source });
    }
  }

  const spread = finiteNumber(raw.spread);
  const midpoint = finiteNumber(raw.bestBid) !== null && finiteNumber(raw.bestAsk) !== null
    ? (finiteNumber(raw.bestBid) + finiteNumber(raw.bestAsk)) / 2
    : probability;
  if (spread !== null && spread > 0 && midpoint > 0) {
    estimates.push({ value: Math.min(spread / midpoint * Math.sqrt(365 * 24), 3), source: "spread" });
  }

  if (!estimates.length) {
    return { volatility: 0.5, sources: ["default_assumption"], calibration: "assumed" };
  }
  const values = estimates.map(estimate => estimate.value).sort((a, b) => a - b);
  return {
    volatility: clamp(percentile(values, 0.5), 0.1, 3),
    sources: estimates.map(estimate => estimate.source),
    calibration: "gamma"
  };
}

function calculateGbmProjection(raw, probability, now = Date.now()) {
  if (probability === null || !Number.isFinite(probability)) {
    return { model: "gbm_log_odds", status: "unavailable", reason: "missing_price" };
  }
  const endDate = new Date(raw.endDate || raw.endDateIso || "");
  if (!Number.isFinite(endDate.getTime())) {
    return { model: "gbm_log_odds", status: "unavailable", reason: "missing_expiry" };
  }
  const horizonDays = (endDate.getTime() - Number(now)) / 86400000;
  if (horizonDays <= GBM_SHORT_TERM_DAYS) {
    return {
      model: "gbm_log_odds",
      status: "unavailable",
      reason: horizonDays <= 0 ? "market_expired" : "short_term_market",
      horizonDays: Math.max(0, Math.round(horizonDays * 10) / 10),
      thresholdDays: GBM_SHORT_TERM_DAYS
    };
  }
  if (probability <= 0 || probability >= 1) {
    return { model: "gbm_log_odds", status: "unavailable", reason: "price_boundary" };
  }

  const { volatility, sources, calibration } = estimateGbmVolatility(raw, probability);
  const horizonYears = horizonDays / 365;
  const initialLogOdds = logit(probability);
  const stepYears = horizonYears / GBM_STEPS;
  const stepVariance = volatility * volatility * stepYears;
  const stepDiffusion = Math.sqrt(stepVariance);
  const random = seededRandom(raw.conditionId || raw.id || raw.question || probability);
  const outcomes = [];
  let total = 0;
  for (let index = 0; index < GBM_PATHS; index += 1) {
    let logOdds = initialLogOdds;
    let projected = probability;
    for (let step = 0; step < GBM_STEPS; step += 1) {
      const first = Math.max(random(), Number.EPSILON);
      const normal = Math.sqrt(-2 * Math.log(first)) * Math.cos(2 * Math.PI * random());
      // Ito correction that keeps the price a martingale: without evidence of an
      // edge, the model must not predict a move towards Yes or No.
      logOdds += (projected - 0.5) * stepVariance + stepDiffusion * normal;
      projected = 1 / (1 + Math.exp(-logOdds));
    }
    outcomes.push(projected);
    total += projected;
  }
  outcomes.sort((a, b) => a - b);
  const rounded = value => Math.round(value * 10000) / 10000;
  const mean = total / GBM_PATHS;
  return {
    model: "gbm_log_odds",
    status: "available",
    paths: GBM_PATHS,
    horizonDays: Math.round(horizonDays * 10) / 10,
    volatility: rounded(volatility),
    volatilitySources: sources,
    calibration,
    mean: rounded(mean),
    median: rounded(percentile(outcomes, 0.5)),
    p05: rounded(percentile(outcomes, 0.05)),
    p95: rounded(percentile(outcomes, 0.95)),
    expectedChange: rounded(mean - probability)
  };
}

function calculateIntelligence(raw, probability) {
  const changes = {
    week: finiteNumber(raw.oneWeekPriceChange),
    day: finiteNumber(raw.oneDayPriceChange),
    hour: finiteNumber(raw.oneHourPriceChange)
  };
  const points = probability === null ? [] : [
    [changes.week, 168],
    [changes.day, 24],
    [changes.hour, 1]
  ].filter(([change]) => change !== null)
    .map(([change, hoursAgo]) => ({ hoursAgo, probability: clamp(probability - change) }));
  if (probability !== null) points.push({ hoursAgo: 0, probability });

  const volume24h = finiteNumber(raw.volume24hr);
  const liquidity = finiteNumber(raw.liquidityNum ?? raw.liquidity);
  const activityRatio = volume24h !== null && liquidity !== null && liquidity > 0
    ? volume24h / liquidity
    : null;
  const changeMagnitude = changes.day === null ? null : Math.abs(changes.day);
  const activityInputs = [
    activityRatio === null ? null : clamp(Math.log10(1 + activityRatio) / Math.log10(11)),
    changeMagnitude === null ? null : clamp(changeMagnitude / 0.2)
  ].filter(value => value !== null);
  const activityScore = activityInputs.length
    ? Math.round(activityInputs.reduce((sum, value) => sum + value, 0) / activityInputs.length * 100)
    : null;

  let explanation = "Gamma no publica todavía suficiente histórico para explicar un movimiento reciente.";
  if (changes.day !== null) {
    const direction = changes.day > 0 ? "subió" : changes.day < 0 ? "bajó" : "no cambió";
    const activity = activityRatio === null
      ? "sin una lectura comparable de actividad"
      : `con volumen de 24h equivalente a ${activityRatio.toFixed(1)} veces la liquidez`;
    explanation = `El precio de Sí ${direction} ${(Math.abs(changes.day) * 100).toFixed(1)} puntos porcentuales en 24h, ${activity}.`;
  }

  return {
    source: "gamma",
    points,
    change1h: changes.hour,
    change24h: changes.day,
    change7d: changes.week,
    activityRatio,
    activityScore,
    activityLevel: activityScore === null ? "unknown" : activityScore >= 70 ? "high" : activityScore >= 40 ? "medium" : "low",
    explanation
  };
}

function calculateConfidence(raw) {
  const liquidity = finiteNumber(raw.liquidityNum ?? raw.liquidity);
  const volume24h = finiteNumber(raw.volume24hr);
  const bestBid = finiteNumber(raw.bestBid);
  const bestAsk = finiteNumber(raw.bestAsk);
  const explicitSpread = finiteNumber(raw.spread);
  const spread = explicitSpread !== null
    ? Math.abs(explicitSpread)
    : bestBid !== null && bestAsk !== null && bestAsk >= bestBid
      ? bestAsk - bestBid
      : null;
  const priceChange = finiteNumber(raw.oneDayPriceChange);
  const competitive = finiteNumber(raw.competitive);

  const factors = [
    { key: "liquidity", label: "Liquidez", value: liquidity === null ? null : logarithmicScore(liquidity, 1000000), weight: 0.25 },
    { key: "activity", label: "Actividad 24h", value: volume24h === null ? null : logarithmicScore(volume24h, 250000), weight: 0.25 },
    { key: "spread", label: "Spread", value: spread === null ? null : clamp(1 - spread / 0.1), weight: 0.25 },
    { key: "stability", label: "Estabilidad 24h", value: priceChange === null ? null : clamp(1 - Math.abs(priceChange) / 0.15), weight: 0.15 },
    { key: "competition", label: "Competitividad", value: competitive === null ? null : clamp(competitive), weight: 0.10 }
  ];
  const available = factors.filter(factor => factor.value !== null);
  const totalWeight = available.reduce((sum, factor) => sum + factor.weight, 0);
  const score = totalWeight
    ? Math.round(available.reduce((sum, factor) => sum + factor.value * factor.weight, 0) / totalWeight * 100)
    : null;

  return {
    score,
    level: score === null ? "unknown" : score >= 75 ? "high" : score >= 50 ? "medium" : "low",
    coverage: Math.round(totalWeight * 100),
    factors: available.map(factor => ({
      key: factor.key,
      label: factor.label,
      score: Math.round(factor.value * 100)
    }))
  };
}

function buildSignalDossier(raw, market) {
  const missingFields = [
    ["probability", market.probability],
    ["volume24h", market.volume24h],
    ["liquidity", market.liquidity],
    ["spread", market.spread],
    ["bestBid", market.bestBid],
    ["bestAsk", market.bestAsk],
    ["updatedAt", market.updatedAt || null]
  ].filter(([, value]) => value === null).map(([key]) => key);
  const triggers = [];
  if (market.intelligence.change24h !== null && Math.abs(market.intelligence.change24h) >= 0.05) {
    triggers.push({ code: "price_move_24h", label: "Cambio de precio ≥ 5 pp", value: market.intelligence.change24h, source: "gamma" });
  }
  if (market.intelligence.activityScore !== null && market.intelligence.activityScore >= 70) {
    triggers.push({ code: "activity_pressure", label: "Presión de actividad ≥ 70", value: market.intelligence.activityScore, source: "pele_derived" });
  }
  if (market.spread !== null && market.spread >= 0.05) {
    triggers.push({ code: "wide_spread", label: "Spread ≥ 5 pp", value: market.spread, source: "gamma" });
  }
  const insufficient = market.probability === null || market.confidence.coverage < 50;
  const status = insufficient ? "insufficient_data" : triggers.length ? "attention" : "monitoring";
  return {
    status,
    summary: status === "insufficient_data"
      ? "Faltan observaciones para sostener una señal verificable."
      : status === "attention"
        ? `${triggers.length} ${triggers.length === 1 ? "regla requiere" : "reglas requieren"} atención.`
        : "Sin anomalías en las reglas observables actuales.",
    dataQuality: {
      status: market.probability === null ? "unavailable" : missingFields.length ? "partial" : "complete",
      missingFields
    },
    triggers,
    evidence: [
      { key: "probability", label: "Precio de Sí", value: market.probability, source: "gamma", kind: "observed" },
      { key: "change24h", label: "Cambio 24h", value: market.intelligence.change24h, source: "gamma", kind: "observed" },
      { key: "activity", label: "Presión de actividad", value: market.intelligence.activityScore, source: "pele", kind: "derived" },
      { key: "confidence", label: "Solidez", value: market.confidence.score, source: "pele", kind: "derived" },
      { key: "gbm", label: "GBM al cierre (media)", value: market.gbm.status === "available" ? market.gbm.mean : null, source: "pele", kind: "model" }
    ],
    provenance: {
      marketId: market.id || null,
      gammaMarketId: raw.id === null || raw.id === undefined ? null : String(raw.id),
      observedAt: market.updatedAt || null,
      source: "gamma",
      model: "pele_market_signal_v1"
    }
  };
}

function jsonList(value) {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string") return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function normalizeRegionalSources(raw) {
  const candidates = [raw.resolutionSource, ...(Array.isArray(raw.events) ? raw.events.map(event => event?.resolutionSource) : [])];
  const items = [];
  const seen = new Set();
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      const url = new URL(String(candidate).trim());
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) continue;
      const hostname = url.hostname.toLowerCase().replace(/^www\./, "");
      const match = [...REGIONAL_SOURCE_DOMAINS.entries()].find(([domain]) => hostname === domain || hostname.endsWith(`.${domain}`));
      if (!match || seen.has(url.href)) continue;
      seen.add(url.href);
      items.push({ kind: "resolution", url: url.href, ...match[1], source: "gamma" });
    } catch {
      // Gamma may publish a prose resolution rule rather than a URL.
    }
  }
  return { status: items.length ? "available" : "unavailable", region: "latam", items };
}

/*
 * Final payouts per outcome, only once Gamma reports the resolution as final:
 * `umaResolutionStatus` on v1 markets and `resolutionStatus` on v2. Payouts can
 * be any price when the rules settle at the last fair market price.
 */
function normalizeResolution(raw, prices) {
  const final = raw.closed === true && [raw.umaResolutionStatus, raw.resolutionStatus]
    .some(status => String(status || "").toLowerCase() === "resolved");
  if (!final) return { status: "pending", payouts: null };
  const total = prices.reduce((sum, price) => sum + (price ?? NaN), 0);
  if (prices.length !== 2 || !prices.every(price => price >= 0 && price <= 1) || !(Math.abs(total - 1) < 1e-6)) {
    return { status: "inconsistent", payouts: null };
  }
  return { status: "resolved", payouts: prices };
}

function unavailableMetric(reason = "source_unavailable") {
  return { status: "unavailable", reason, value: null };
}

function calculateWalletConcentration(holderGroups, openInterest, market) {
  if (market.negRisk) return { status: "unsupported_market_type", reason: "negative_risk", method: "top_5_outcome_holdings_over_open_interest" };
  if (!Number.isFinite(openInterest) || openInterest <= 0) return { status: "unavailable", reason: "missing_open_interest", method: "top_5_outcome_holdings_over_open_interest" };
  const outcomes = [];
  for (const [outcomeIndex, tokenId] of market.clobTokenIds.entries()) {
    const group = holderGroups.find(item => String(item?.token || "") === tokenId);
    if (!group || !Array.isArray(group.holders)) continue;
    const byWallet = new Map();
    for (const holder of group.holders) {
      const wallet = String(holder?.proxyWallet || "").toLowerCase();
      const amount = nonNegativeNumber(holder?.amount);
      if (!wallet || amount === null) continue;
      byWallet.set(wallet, (byWallet.get(wallet) || 0) + amount);
    }
    const amounts = [...byWallet.values()].sort((a, b) => b - a);
    const sum = count => amounts.slice(0, count).reduce((total, amount) => total + amount, 0);
    const top20Amount = sum(20);
    if (top20Amount > openInterest * 1.01) {
      return { status: "inconsistent", reason: "holdings_exceed_open_interest", method: "top_5_outcome_holdings_over_open_interest" };
    }
    outcomes.push({
      outcomeIndex,
      outcome: market.outcomes[outcomeIndex] || `Outcome ${outcomeIndex + 1}`,
      tokenId,
      sampleSize: amounts.length,
      top1Share: sum(1) / openInterest,
      top5Share: sum(5) / openInterest,
      top10Share: sum(10) / openInterest,
      top20Share: top20Amount / openInterest
    });
  }
  if (!outcomes.length) return { status: "unavailable", reason: "holders_not_published", method: "top_5_outcome_holdings_over_open_interest" };
  return {
    status: "available",
    method: "top_5_outcome_holdings_over_open_interest",
    sampleLimitPerOutcome: 20,
    marketTop5Share: Math.max(...outcomes.map(outcome => outcome.top5Share)),
    outcomes,
    source: "polymarket_data_api"
  };
}

async function fetchJson(url, fetchImpl, timeoutMs = ANALYTICS_TIMEOUT_MS) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      headers: { Accept: "application/json", "User-Agent": "PELE-dashboard/1.0" },
      signal: controller.signal
    });
    if (!response?.ok) throw new Error("upstream status");
    const payload = await response.json();
    if (!Array.isArray(payload)) throw new Error("unexpected payload");
    return payload;
  } finally {
    clearTimeout(timeout);
  }
}

async function enrichMarketStructure(markets, fetchImpl) {
  const validMarkets = markets.filter(market => /^0x[a-fA-F0-9]{64}$/.test(market.conditionId));
  if (!validMarkets.length) return { dataApi: "unavailable", regional: markets.some(market => market.regionalSources.status === "available") ? "available" : "unavailable" };
  const oiRows = [];
  const holderGroups = [];
  let oiSucceeded = false;
  let holdersSucceeded = false;
  const batchRequests = [];
  for (let index = 0; index < validMarkets.length; index += ANALYTICS_BATCH_SIZE) {
    const batch = validMarkets.slice(index, index + ANALYTICS_BATCH_SIZE);
    const conditionIds = batch.map(market => market.conditionId).join(",");
    const oiUrl = new URL("/oi", DATA_API_URL);
    oiUrl.searchParams.set("market", conditionIds);
    const holdersUrl = new URL("/holders", DATA_API_URL);
    holdersUrl.searchParams.set("market", conditionIds);
    holdersUrl.searchParams.set("limit", "20");
    batchRequests.push(Promise.allSettled([
      fetchJson(oiUrl, fetchImpl),
      fetchJson(holdersUrl, fetchImpl)
    ]));
  }
  const batchResults = await Promise.all(batchRequests);
  for (const [oiResult, holdersResult] of batchResults) {
    if (oiResult.status === "fulfilled") {
      oiSucceeded = true;
      oiRows.push(...oiResult.value);
    }
    if (holdersResult.status === "fulfilled") {
      holdersSucceeded = true;
      holderGroups.push(...holdersResult.value);
    }
  }
  const oiByMarket = new Map(oiRows.map(row => [String(row?.market || "").toLowerCase(), nonNegativeNumber(row?.value)]));
  const fetchedAt = new Date().toISOString();
  for (const market of validMarkets) {
    const value = oiByMarket.get(market.conditionId.toLowerCase());
    if (value !== null && value !== undefined) {
      market.marketStructure.openInterest = { status: "available", value, unit: "collateral", scope: "market", source: "polymarket_data_api", fetchedAt };
    }
    if (holdersSucceeded && market.marketStructure.openInterest.status === "available") {
      market.marketStructure.walletConcentration = {
        ...calculateWalletConcentration(holderGroups, value, market),
        fetchedAt
      };
    }
    market.signalDossier.evidence.push(
      { key: "openInterest", label: "Interes abierto", value: market.marketStructure.openInterest.value, source: "polymarket_data_api", kind: "observed" },
      { key: "walletConcentration", label: "Concentracion top 5", value: market.marketStructure.walletConcentration.marketTop5Share ?? null, source: "polymarket_data_api", kind: "derived" }
    );
  }
  return {
    dataApi: oiSucceeded && holdersSucceeded ? "available" : oiSucceeded || holdersSucceeded ? "partial" : "unavailable",
    regional: markets.some(market => market.regionalSources.status === "available") ? "available" : "unavailable"
  };
}

const CATEGORY_TAGS = ["Sports", "Esports", "Crypto", "Geopolitics", "Politics", "Finance", "Economy", "Tech", "Weather", "Mentions", "Culture"];

function category(raw) {
  const explicit = String(raw.category || "").trim();
  if (explicit) return explicit.replace(/\b\w/g, letter => letter.toUpperCase());
  if (raw.sportsMarketType) return "Sports";

  // Tags mix topics with places and dates: prefer the broad topic, so that
  // category exposure is not split across narrow labels.
  const labels = jsonList(raw.tags).map(tag => String((tag && typeof tag === "object" ? tag.label : tag) || "").trim()).filter(Boolean);
  const topic = CATEGORY_TAGS.find(name => labels.some(label => label.toLowerCase() === name.toLowerCase()));
  if (topic || labels.length) return (topic || labels[0]).replace(/\b\w/g, letter => letter.toUpperCase());

  const text = [raw.question, raw.slug, raw.description].map(value => String(value || "")).join(" ").toLowerCase();
  const groups = [
    ["Crypto", ["bitcoin", "ethereum", "crypto", "btc", "eth"]],
    ["Politics", ["election", "elections", "president", "prime minister", "congress", "senate", "trump"]],
    ["Sports", ["nba", "nfl", "mlb", "baseball", "soccer", "football", "championship"]],
    ["Economy", ["fed", "inflation", "gdp", "interest rate", "recession"]],
    ["Technology", ["ai", "openai", "apple", "google", "tesla"]],
    ["Culture", ["album", "movie", "gta", "oscar", "grammy"]]
  ];
  for (const [name, keywords] of groups) {
    if (keywords.some(keyword => {
      const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
      return new RegExp(`(?:^|\\W)${escaped}(?:$|\\W)`, "i").test(text);
    })) return name;
  }
  return "Other";
}

function normalizeMarket(raw) {
  const outcomes = jsonList(raw.outcomes).map(String);
  const prices = jsonList(raw.outcomePrices).map(nonNegativeNumber);
  const matchedIndex = outcomes.findIndex(value => value.toLowerCase() === "yes");
  const yesIndex = matchedIndex >= 0 ? matchedIndex : 0;
  const candidateProbability = prices[yesIndex] ?? nonNegativeNumber(raw.lastTradePrice);
  const probability = candidateProbability !== null && candidateProbability <= 1 ? candidateProbability : null;
  const event = Array.isArray(raw.events) && raw.events[0] && typeof raw.events[0] === "object"
    ? raw.events[0]
    : {};
  const slug = String(event.slug || raw.slug || "").trim();

  const market = {
    id: String(raw.conditionId || raw.id || ""),
    conditionId: String(raw.conditionId || ""),
    eventId: event.id === null || event.id === undefined ? null : String(event.id),
    description: String(raw.description || event.description || "").trim(),
    resolutionSource: String(raw.resolutionSource || event.resolutionSource || "").trim(),
    question: String(raw.question || "Untitled market").trim(),
    category: category(raw),
    probability: probability === null ? null : Math.round(probability * 10000) / 10000,
    volume: nonNegativeNumber(raw.volumeNum ?? raw.volume),
    volume24h: nonNegativeNumber(raw.volume24hr),
    liquidity: nonNegativeNumber(raw.liquidityNum ?? raw.liquidity),
    spread: finiteNumber(raw.spread),
    bestBid: finiteNumber(raw.bestBid),
    bestAsk: finiteNumber(raw.bestAsk),
    priceChange24h: finiteNumber(raw.oneDayPriceChange),
    confidence: calculateConfidence(raw),
    intelligence: calculateIntelligence(raw, probability === null ? null : Math.round(probability * 10000) / 10000),
    gbm: calculateGbmProjection(raw, probability === null ? null : Math.round(probability * 10000) / 10000),
    updatedAt: String(raw.updatedAt || ""),
    endDate: String(raw.endDate || raw.endDateIso || ""),
    outcomes,
    outcomePrices: prices,
    yesIndex,
    fees: normalizeFees(raw),
    resolution: normalizeResolution(raw, prices),
    // In contracts, not in USDC.
    minimumOrderSize: nonNegativeNumber(raw.orderMinSize),
    tickSize: nonNegativeNumber(raw.orderPriceMinTickSize),
    clobTokenIds: jsonList(raw.clobTokenIds).map(String),
    negRisk: raw.negRisk === true,
    marketStructure: {
      openInterest: unavailableMetric(),
      walletConcentration: { status: "unavailable", reason: "source_unavailable", method: "top_5_outcome_holdings_over_open_interest" }
    },
    regionalSources: normalizeRegionalSources(raw),
    lifecycle: {
      active: typeof raw.active === "boolean" ? raw.active : null,
      closed: typeof raw.closed === "boolean" ? raw.closed : null,
      resolved: typeof raw.resolved === "boolean" ? raw.resolved : null,
      acceptingOrders: typeof raw.acceptingOrders === "boolean" ? raw.acceptingOrders : null
    },
    url: slug ? `https://polymarket.com/event/${encodeURIComponent(slug)}` : "https://polymarket.com"
  };
  market.signalDossier = buildSignalDossier(raw, market);
  return market;
}

async function fetchMarkets(limit = DEFAULT_LIMIT, offset = 0, fetchImpl = globalThis.fetch) {
  const safeLimit = Math.min(Math.max(Math.trunc(Number(limit)), 1), MAX_LIMIT);
  const safeOffset = Math.max(Math.trunc(Number(offset)), 0);
  const url = new URL(GAMMA_MARKETS_URL);
  url.search = new URLSearchParams({
    active: "true",
    closed: "false",
    limit: String(safeLimit),
    offset: String(safeOffset),
    order: "volume24hr",
    ascending: "false",
    include_tag: "true"
  });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetchImpl(url, {
      headers: { Accept: "application/json", "User-Agent": "PELE-dashboard/1.0" },
      signal: controller.signal
    });
    if (!response || !response.ok) {
      throw new MarketDataError("Gamma API returned an unsuccessful status");
    }
    const payload = await response.json();
    if (!Array.isArray(payload)) {
      throw new MarketDataError("Gamma API returned an unexpected response");
    }
    const markets = payload.filter(item => item && typeof item === "object").map(normalizeMarket);
    markets.sources = await enrichMarketStructure(markets, fetchImpl);
    return markets;
  } catch (error) {
    if (error instanceof MarketDataError) throw error;
    throw new MarketDataError("Gamma API is temporarily unavailable", { cause: error });
  } finally {
    clearTimeout(timeout);
  }
}

/* Current state of specific markets, including closed ones, for settlement. */
async function fetchMarketsById(conditionIds, fetchImpl = globalThis.fetch) {
  const requests = ["false", "true"].map(closed => {
    const url = new URL(GAMMA_MARKETS_URL);
    url.searchParams.set("limit", String(conditionIds.length));
    url.searchParams.set("closed", closed);
    url.searchParams.set("include_tag", "true");
    for (const id of conditionIds) url.searchParams.append("condition_ids", id);
    return fetchJson(url, fetchImpl, TIMEOUT_MS);
  });
  try {
    const rows = (await Promise.all(requests)).flat();
    const requested = new Set(conditionIds.map(id => id.toLowerCase()));
    const found = new Map(rows
      .filter(row => requested.has(String(row?.conditionId || "").toLowerCase()))
      .map(row => [row.conditionId.toLowerCase(), normalizeMarket(row)]));
    return [...found.values()];
  } catch (error) {
    throw new MarketDataError("Gamma API is temporarily unavailable", { cause: error });
  }
}

async function fetchOrderBook(tokenId, fetchImpl = globalThis.fetch) {
  const url = new URL(CLOB_BOOK_URL);
  url.searchParams.set("token_id", tokenId);
  let response;
  let payload;
  try {
    response = await fetchImpl(url, {
      headers: { Accept: "application/json", "User-Agent": "PELE-dashboard/1.0" },
      signal: AbortSignal.timeout(ANALYTICS_TIMEOUT_MS)
    });
    if (response.status === 404) return { status: "unavailable", reason: "no_order_book", tokenId };
    if (!response.ok) throw new Error(`CLOB status ${response.status}`);
    payload = await response.json();
  } catch (error) {
    throw new MarketDataError("Order book is temporarily unavailable", { cause: error });
  }
  const bids = normalizeLevels(payload?.bids, "bids");
  const asks = normalizeLevels(payload?.asks, "asks");
  if (String(payload?.asset_id || "") !== tokenId || !bids || !asks) {
    throw new MarketDataError("CLOB returned an unexpected order book");
  }
  if (bids.length && asks.length && bids[0].price >= asks[0].price) {
    throw new MarketDataError("CLOB returned a crossed order book");
  }
  return {
    status: "available", tokenId, bids, asks, source: "polymarket_clob",
    sourceTimestamp: payload.timestamp ? String(payload.timestamp) : null,
    fetchedAt: new Date().toISOString()
  };
}

/* Past prices of one contract. The final point of the source (resolution 0) is
   the settlement or the last trade, not an interval, so it is left out. */
async function fetchPricePoints(tokenId, range, resolution, fetchImpl) {
  const url = new URL("/v2/prices-history", DATA_API_URL);
  url.search = new URLSearchParams({ token_id: tokenId, interval: range, bucket_seconds: String(resolution), limit: "10000" });
  let payload;
  try {
    const response = await fetchImpl(url, {
      headers: { Accept: "application/json", "User-Agent": "PELE-dashboard/1.0" },
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    if (!response.ok) throw new Error(`Data API status ${response.status}`);
    payload = await response.json();
  } catch (error) {
    throw new MarketDataError("Price history is temporarily unavailable", { cause: error });
  }
  if (!Array.isArray(payload?.data)) throw new MarketDataError("Data API returned an unexpected price history");
  return payload.data
    .filter(point => point?.resolution_seconds > 0 && Number.isInteger(point.timestamp) && typeof point.price === "number" && point.price >= 0 && point.price <= 1)
    .map(point => [point.timestamp, point.price])
    .sort((left, right) => left[0] - right[0]);
}

async function fetchPriceHistory(tokenId, range, fetchImpl = globalThis.fetch) {
  const resolution = HISTORY_RANGES[range];
  const [points, recent] = await Promise.all([
    fetchPricePoints(tokenId, range, resolution, fetchImpl),
    range === "max" ? fetchPricePoints(tokenId, "1d", 1800, fetchImpl) : []
  ]);
  const last = points.at(-1)?.[0] ?? 0;
  points.push(...recent.filter(([timestamp]) => timestamp > last));
  return {
    status: points.length > 1 ? "available" : "unavailable", tokenId, range, resolutionSeconds: resolution,
    points, source: "polymarket_data_api", fetchedAt: new Date().toISOString()
  };
}

module.exports = {
  HISTORY_RANGES,
  DEFAULT_LIMIT,
  MAX_LIMIT,
  MarketDataError,
  buildSignalDossier,
  calculateConfidence,
  calculateGbmProjection,
  calculateIntelligence,
  calculateWalletConcentration,
  enrichMarketStructure,
  estimateGbmVolatility,
  fetchMarkets,
  fetchMarketsById,
  fetchOrderBook,
  fetchPriceHistory,
  normalizeMarket,
  normalizeRegionalSources
};
