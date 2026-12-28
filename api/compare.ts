"use strict";

import { COMPARISON_CURRENCIES, COMPARISON_RANGES, ComparisonError, ComparisonParameters, fetchComparison } from "../serverless/asset-comparison";
import { SYMBOL_PATTERN } from "./projection";

const MAX_SYMBOLS = 5;
const STATUS = { symbol_not_found: 404, not_enough_history: 422, unknown_currency: 422, upstream_unavailable: 502 } as const;

interface RequestLike { method?: string; url?: string }
interface ResponseLike {
  statusCode: number;
  setHeader(name: string, value: string): void;
  end(body: string): void;
}

export function parseComparisonParameters(requestUrl = "/api/compare"): ComparisonParameters {
  const params = new URL(requestUrl, "http://localhost").searchParams;
  const symbols = [...new Set((params.get("symbols") || "").toUpperCase().split(",").map(symbol => symbol.trim()).filter(Boolean))];
  if (symbols.length < 2 || symbols.length > MAX_SYMBOLS) throw new RangeError(`Escribe de 2 a ${MAX_SYMBOLS} símbolos distintos`);
  const invalid = symbols.find(symbol => !SYMBOL_PATTERN.test(symbol));
  if (invalid) throw new RangeError("Un símbolo solo admite letras, números y . ^ = -, hasta 15 caracteres");
  const choice = (name: string, options: readonly string[]): string => {
    const value = params.get(name) ?? options[0];
    if (!options.includes(value)) throw new RangeError(`${name} debe ser ${options.join(", ")}`);
    return value;
  };
  return { symbols, currency: choice("currency", COMPARISON_CURRENCIES), range: choice("range", COMPARISON_RANGES) };
}

function send(response: ResponseLike, status: number, payload: unknown): void {
  response.statusCode = status;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Cache-Control", status === 200 ? "s-maxage=3600, stale-while-revalidate=3600" : "no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.end(JSON.stringify(payload));
}

export default async function compareHandler(request: RequestLike, response: ResponseLike): Promise<void> {
  if (request.method && request.method !== "GET") {
    response.setHeader("Allow", "GET");
    return send(response, 405, { error: { code: "method_not_allowed", message: "Método no permitido" } });
  }
  let parameters: ComparisonParameters;
  try {
    parameters = parseComparisonParameters(request.url);
  } catch (error) {
    if (error instanceof RangeError) return send(response, 400, { error: { code: "invalid_request", message: error.message } });
    throw error;
  }
  try {
    return send(response, 200, await fetchComparison(parameters));
  } catch (error) {
    if (error instanceof ComparisonError) return send(response, STATUS[error.code], { error: { code: error.code, message: error.message } });
    console.error("Unexpected comparison handler error", error);
    return send(response, 500, { error: { code: "internal_error", message: "Error interno" } });
  }
}
