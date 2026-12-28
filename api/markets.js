"use strict";

const {
  DEFAULT_LIMIT,
  MAX_LIMIT,
  MarketDataError,
  fetchMarkets,
  fetchMarketsById
} = require("../serverless/market-data");

function parsePagination(requestUrl = "/api/markets") {
  const params = new URL(requestUrl, "http://localhost").searchParams;
  const limitValue = params.get("limit") ?? String(DEFAULT_LIMIT);
  const offsetValue = params.get("offset") ?? "0";
  if (!/^\d+$/.test(limitValue)) throw new RangeError("limit must be an integer");
  if (!/^\d+$/.test(offsetValue)) throw new RangeError("offset must be a non-negative integer");
  const limit = Number(limitValue);
  const offset = Number(offsetValue);
  if (limit < 1 || limit > MAX_LIMIT) {
    throw new RangeError(`limit must be between 1 and ${MAX_LIMIT}`);
  }
  if (!Number.isSafeInteger(offset)) throw new RangeError("offset is too large");
  return { limit, offset };
}

function parseIds(requestUrl = "/api/markets") {
  const value = new URL(requestUrl, "http://localhost").searchParams.get("ids");
  if (value === null) return null;
  const ids = [...new Set(value.toLowerCase().split(","))];
  if (ids.length > 20 || !ids.every(id => /^0x[0-9a-f]{64}$/.test(id))) {
    throw new RangeError("ids must be 1 to 20 comma-separated condition ids");
  }
  return ids;
}

function send(response, status, payload) {
  response.statusCode = status;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Cache-Control", status === 200 ? "s-maxage=60, stale-while-revalidate=300" : "no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.end(JSON.stringify(payload));
}

async function marketsHandler(request, response) {
  if (request.method && request.method !== "GET") {
    response.setHeader("Allow", "GET");
    return send(response, 405, { error: { code: "method_not_allowed", message: "Method not allowed" } });
  }
  try {
    const ids = parseIds(request.url);
    if (ids) {
      const markets = await fetchMarketsById(ids);
      return send(response, 200, {
        markets, count: markets.length, source: "gamma",
        missing: ids.filter(id => !markets.some(market => market.conditionId.toLowerCase() === id)),
        generatedAt: new Date().toISOString()
      });
    }
    const { limit, offset } = parsePagination(request.url);
    const markets = await fetchMarkets(limit, offset);
    const supplementalSources = markets.sources || { dataApi: "unavailable", regional: "unavailable" };
    const hasMore = markets.length === limit;
    const dataAsOf = markets.map(market => market.updatedAt).filter(Boolean).sort().at(-1) || null;
    return send(response, 200, {
      markets,
      count: markets.length,
      source: "gamma",
      sources: { gamma: "available", ...supplementalSources },
      dataAsOf,
      dataStatus: markets.length ? supplementalSources.dataApi === "available" ? "available" : "partial" : "empty",
      generatedAt: new Date().toISOString(),
      offset,
      hasMore,
      nextOffset: hasMore ? offset + markets.length : null
    });
  } catch (error) {
    if (error instanceof RangeError) {
      return send(response, 400, { error: { code: "invalid_request", message: error.message } });
    }
    if (error instanceof MarketDataError) {
      return send(response, 502, {
        error: {
          code: "upstream_unavailable",
          message: "Live market data is temporarily unavailable"
        }
      });
    }
    console.error("Unexpected markets handler error", error);
    return send(response, 500, { error: { code: "internal_error", message: "Internal server error" } });
  }
}

module.exports = marketsHandler;
module.exports.parsePagination = parsePagination;
module.exports.parseIds = parseIds;
