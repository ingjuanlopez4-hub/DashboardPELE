"use strict";

const { MarketDataError, HISTORY_RANGES, fetchPriceHistory } = require("../serverless/market-data");

function send(response, status, payload) {
  response.statusCode = status;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Cache-Control", status === 200 ? "s-maxage=60" : "no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.end(JSON.stringify(payload));
}

module.exports = async function historyHandler(request, response) {
  if (request.method && request.method !== "GET") {
    response.setHeader("Allow", "GET");
    return send(response, 405, { error: { code: "method_not_allowed", message: "Method not allowed" } });
  }
  const query = new URL(request.url, "http://localhost").searchParams;
  const token = query.get("token") || "";
  const range = query.get("range") || "1m";
  if (!/^\d{1,80}$/.test(token)) {
    return send(response, 400, { error: { code: "invalid_request", message: "token must be a numeric outcome token id" } });
  }
  if (!Object.hasOwn(HISTORY_RANGES, range)) {
    return send(response, 400, { error: { code: "invalid_request", message: `range must be one of ${Object.keys(HISTORY_RANGES).join(", ")}` } });
  }
  try {
    return send(response, 200, await fetchPriceHistory(token, range));
  } catch (error) {
    if (error instanceof MarketDataError) {
      return send(response, 502, { error: { code: "upstream_unavailable", message: "Price history is temporarily unavailable" } });
    }
    console.error("Unexpected history handler error", error);
    return send(response, 500, { error: { code: "internal_error", message: "Internal server error" } });
  }
};
