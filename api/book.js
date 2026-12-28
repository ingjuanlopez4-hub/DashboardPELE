"use strict";

const { MarketDataError, fetchOrderBook } = require("../serverless/market-data");

function send(response, status, payload) {
  response.statusCode = status;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  // Execution prices expire quickly: absorb bursts only.
  response.setHeader("Cache-Control", status === 200 ? "s-maxage=5" : "no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.end(JSON.stringify(payload));
}

module.exports = async function bookHandler(request, response) {
  if (request.method && request.method !== "GET") {
    response.setHeader("Allow", "GET");
    return send(response, 405, { error: { code: "method_not_allowed", message: "Method not allowed" } });
  }
  const token = new URL(request.url, "http://localhost").searchParams.get("token") || "";
  if (!/^\d{1,80}$/.test(token)) {
    return send(response, 400, { error: { code: "invalid_request", message: "token must be a numeric outcome token id" } });
  }
  try {
    return send(response, 200, await fetchOrderBook(token));
  } catch (error) {
    if (error instanceof MarketDataError) {
      return send(response, 502, { error: { code: "upstream_unavailable", message: "Order book is temporarily unavailable" } });
    }
    console.error("Unexpected book handler error", error);
    return send(response, 500, { error: { code: "internal_error", message: "Internal server error" } });
  }
};
