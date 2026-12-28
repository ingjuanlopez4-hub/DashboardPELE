"use strict";

import { FetchLike, FinanceDataError, fetchYahooChart, sessionsPerYear } from "./finance-projection";

export const COMPARISON_CURRENCIES = ["USD", "MXN", "EUR"] as const;
export const COMPARISON_RANGES = ["1y", "5y"] as const;
const MIN_RETURNS = 30;
// Yahoo quotes some exchanges in hundredths of the currency.
const SUBUNITS: Record<string, string> = { GBp: "GBP", GBX: "GBP", ZAc: "ZAR", ILA: "ILS" };

export interface ComparisonParameters {
  symbols: string[];
  currency: string;
  range: string;
}

export interface DailySeries {
  symbol: string;
  currency: string | null;
  dividendsIncluded: boolean;
  /** Close of each finished session, by its date at the exchange. */
  closes: Map<string, number>;
}

export interface Correlation {
  symbols: [string, string];
  value: number | null;
  low: number | null;
  high: number | null;
  reason: "constant" | null;
}

export interface ComparisonResult {
  source: "yahoo_finance";
  currency: string;
  from: string;
  to: string;
  returns: number;
  assets: Array<{
    symbol: string;
    originalCurrency: string;
    dividendsIncluded: boolean;
    totalReturn: number;
    annualVolatility: number;
    maxDrawdown: number;
  }>;
  correlations: Correlation[];
}

export class ComparisonError extends Error {
  constructor(message: string, public readonly code: "not_enough_history" | "unknown_currency" | "symbol_not_found" | "upstream_unavailable", options?: ErrorOptions) {
    super(message, options);
    this.name = "ComparisonError";
  }
}

const round = (value: number): number => Math.round(value * 1e6) / 1e6;

function dateFormatter(timeZone: unknown): Intl.DateTimeFormat {
  const options = { year: "numeric", month: "2-digit", day: "2-digit" } as const;
  try {
    return new Intl.DateTimeFormat("en-CA", { ...options, timeZone: typeof timeZone === "string" ? timeZone : "UTC" });
  } catch {
    return new Intl.DateTimeFormat("en-CA", { ...options, timeZone: "UTC" });
  }
}

export function parseSeries(symbol: string, chart: any, now: Date): DailySeries {
  const timestamps: unknown[] = Array.isArray(chart?.timestamp) ? chart.timestamp : [];
  const plain: unknown = chart?.indicators?.quote?.[0]?.close;
  const adjusted: unknown = chart?.indicators?.adjclose?.[0]?.adjclose;
  const dividendsIncluded = Array.isArray(adjusted);
  const prices: unknown[] = dividendsIncluded ? adjusted as unknown[] : Array.isArray(plain) ? plain : [];
  const calendar = dateFormatter(chart?.meta?.exchangeTimezoneName);
  const today = calendar.format(now);
  const closes = new Map<string, number>();
  timestamps.forEach((timestamp, index) => {
    const price = prices[index];
    if (typeof timestamp !== "number" || typeof price !== "number" || !(price > 0) || !Number.isFinite(price)) return;
    const date = calendar.format(new Date(timestamp * 1000));
    // Today's session may still be open.
    if (date < today) closes.set(date, price);
  });
  const currency = chart?.meta?.currency;
  return { symbol, currency: typeof currency === "string" && currency ? currency : null, dividendsIncluded, closes };
}

const majorCurrency = (currency: string): string => SUBUNITS[currency] ?? currency;

/** Pearson correlation with its approximate 95 % interval (Fisher). */
export function correlate(left: number[], right: number[]): Pick<Correlation, "value" | "low" | "high" | "reason"> {
  const n = left.length;
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / n;
  const [leftMean, rightMean] = [mean(left), mean(right)];
  let covariance = 0;
  let leftSquares = 0;
  let rightSquares = 0;
  for (let index = 0; index < n; index += 1) {
    const [a, b] = [left[index] - leftMean, right[index] - rightMean];
    covariance += a * b;
    leftSquares += a * a;
    rightSquares += b * b;
  }
  // Conversion leaves rounding noise in a series that does not really move.
  if (leftSquares / n < 1e-16 || rightSquares / n < 1e-16) return { value: null, low: null, high: null, reason: "constant" };
  const value = Math.min(1, Math.max(-1, covariance / Math.sqrt(leftSquares * rightSquares)));
  const margin = 1.96 / Math.sqrt(n - 3);
  return { value: round(value), low: round(Math.tanh(Math.atanh(value) - margin)), high: round(Math.tanh(Math.atanh(value) + margin)), reason: null };
}

/** `rates` holds units of each currency per US dollar (Yahoo's `MXN=X`). */
export function compareSeries(series: DailySeries[], rates: Map<string, DailySeries>, currency: string): ComparisonResult {
  const converters = series.map(asset => {
    if (!asset.currency) throw new ComparisonError(`Yahoo no indica la moneda de ${asset.symbol}`, "unknown_currency");
    const original = majorCurrency(asset.currency);
    const divisor = original === asset.currency ? 1 : 100;
    if (original === currency) return (date: string): number | undefined => {
      const price = asset.closes.get(date);
      return price && price / divisor;
    };
    const rate = (code: string, date: string) => code === "USD" ? 1 : rates.get(code)?.closes.get(date);
    return (date: string): number | undefined => {
      const [price, from, to] = [asset.closes.get(date), rate(original, date), rate(currency, date)];
      return price && from && to && price / divisor / from * to;
    };
  });
  // Only dates with a price, and an exchange rate, for every asset.
  const dates: string[] = [];
  const values: number[][] = series.map(() => []);
  for (const date of [...series[0].closes.keys()].sort()) {
    const row = converters.map(convert => convert(date));
    if (row.some(value => value === undefined)) continue;
    dates.push(date);
    row.forEach((value, index) => values[index].push(value as number));
  }
  if (dates.length <= MIN_RETURNS) {
    throw new ComparisonError(`Solo hay ${dates.length} sesiones comunes; hacen falta ${MIN_RETURNS + 1}`, "not_enough_history");
  }
  const annualSessions = sessionsPerYear(dates.map(date => ({ date, close: 0 })));
  const returns = values.map(prices => prices.slice(1).map((price, index) => Math.log(price / prices[index])));
  const correlations: Correlation[] = [];
  for (let left = 0; left < series.length; left += 1) {
    for (let right = left + 1; right < series.length; right += 1) {
      correlations.push({ symbols: [series[left].symbol, series[right].symbol], ...correlate(returns[left], returns[right]) });
    }
  }
  return {
    source: "yahoo_finance",
    currency,
    from: dates[0],
    to: dates.at(-1)!,
    returns: dates.length - 1,
    assets: series.map((asset, index) => {
      const prices = values[index];
      const mean = returns[index].reduce((sum, value) => sum + value, 0) / returns[index].length;
      const variance = returns[index].reduce((sum, value) => sum + (value - mean) ** 2, 0) / (returns[index].length - 1);
      let peak = prices[0];
      let maxDrawdown = 0;
      for (const price of prices) {
        peak = Math.max(peak, price);
        maxDrawdown = Math.max(maxDrawdown, 1 - price / peak);
      }
      return {
        symbol: asset.symbol,
        originalCurrency: majorCurrency(asset.currency!),
        dividendsIncluded: asset.dividendsIncluded,
        totalReturn: round(prices.at(-1)! / prices[0] - 1),
        annualVolatility: round(Math.sqrt(variance * annualSessions)),
        maxDrawdown: round(maxDrawdown)
      };
    }),
    correlations
  };
}

export async function fetchComparison(parameters: ComparisonParameters, fetchImpl: FetchLike = globalThis.fetch, now = new Date()): Promise<ComparisonResult> {
  const load = async (symbol: string): Promise<DailySeries> => {
    try {
      const series = parseSeries(symbol, await fetchYahooChart(symbol, parameters.range, fetchImpl), now);
      if (!series.closes.size) throw new ComparisonError(`Yahoo no tiene histórico de ${symbol}`, "symbol_not_found");
      return series;
    } catch (error) {
      if (!(error instanceof FinanceDataError)) throw error;
      throw error.code === "symbol_not_found"
        ? new ComparisonError(`Yahoo no encuentra ${symbol}`, "symbol_not_found", { cause: error })
        : new ComparisonError(`Yahoo no responde para ${symbol}. Inténtalo más tarde`, "upstream_unavailable", { cause: error });
    }
  };
  const series = await Promise.all(parameters.symbols.map(load));
  const originals = series.map(asset => majorCurrency(asset.currency ?? parameters.currency));
  // A currency needs no exchange rate when every asset is already in it.
  const needed = originals.every(code => code === parameters.currency) ? [] : [...originals, parameters.currency];
  const codes = [...new Set(needed)].filter(code => code !== "USD");
  const rates = new Map(await Promise.all(codes.map(async code => [code, await load(`${code}=X`)] as const)));
  return compareSeries(series, rates, parameters.currency);
}
