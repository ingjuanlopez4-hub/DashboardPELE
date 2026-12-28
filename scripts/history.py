"""Price and order book history: download, record, inspect and replay it.

  python scripts/history.py backfill --markets 50 --resolved 50
  python scripts/history.py record --markets 20 --interval 300
  python scripts/history.py status
  python scripts/history.py backtest
  python scripts/history.py evaluate
  python scripts/history.py champion [MODEL | --rollback]

It reads public data only and never places orders.
"""

import argparse
import asyncio
import logging
import os
import signal
import sys
import time
from decimal import Decimal
from statistics import fmean, median

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from src.data.database import PolymarketDatabase  # noqa: E402
from src.data.history import RESOLUTIONS, HistoryCollector, markets_with_history  # noqa: E402

logger = logging.getLogger("history")


def positive(value: str) -> int:
    number = int(value)
    if number < 0:
        raise argparse.ArgumentTypeError("must not be negative")
    return number


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--db", default="polymarket_universe.db", help="SQLite path")
    commands = parser.add_subparsers(dest="command", required=True)
    backfill = commands.add_parser("backfill", help="Download past prices")
    backfill.add_argument("--markets", type=positive, default=50, help="Open markets, most traded first")
    backfill.add_argument("--resolved", type=positive, default=50, help="Resolved markets, most traded first")
    backfill.add_argument("--resolution", choices=RESOLUTIONS, default="3h", help="30m only covers 30 days")
    record = commands.add_parser("record", help="Record order books until interrupted")
    record.add_argument("--markets", type=positive, default=20)
    record.add_argument("--interval", type=positive, default=300, help="Seconds between observations, at least 30")
    record.add_argument("--once", action="store_true", help="Record one observation and exit")
    commands.add_parser("status", help="Show what is stored")
    replay = commands.add_parser("backtest", help="Replay the stored history, without synthetic prices")
    replay.add_argument("--no-costs", action="store_true", help="Isolate the signal from fees and spread")
    commands.add_parser("evaluate", help="Compare simple models with the market price, out of sample")
    champion = commands.add_parser("champion", help="Show or change the reference model")
    champion.add_argument("model", nargs="?", help="Promote it, only if the last evaluation supports it")
    champion.add_argument("--rollback", action="store_true", help="Go back to the previous one")
    return parser


async def backfill(db: PolymarketDatabase, args: argparse.Namespace) -> int:
    collector = HistoryCollector(db)
    try:
        markets = await collector.top_markets(args.markets) if args.markets else []
        if args.resolved:
            markets += await collector.top_markets(args.resolved, closed=True)
        totals = await collector.backfill(markets, RESOLUTIONS[args.resolution])
    finally:
        await collector.close()
    print("Markets: {markets} | new points: {points} | settlements: {settlements} | failed: {failed}".format(**totals))
    return 0 if totals["markets"] else 1


async def record(db: PolymarketDatabase, args: argparse.Namespace) -> int:
    interval = max(30, args.interval)
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for name in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(name, stop.set)
    collector = HistoryCollector(db)
    markets, chosen_at, stored = [], 0.0, 0
    try:
        while not stop.is_set():
            started = time.monotonic()
            try:
                # Follow a market until it closes; look for new ones every hour.
                if not markets or started - chosen_at > 3600:
                    known = {market.id: market for market in markets}
                    known.update({market.id: market for market in await collector.top_markets(args.markets)})
                    markets, chosen_at = list(known.values()), started
                stored = await collector.record_books(markets)
                logger.info("Stored %d books of %d markets", stored, len(markets))
            except Exception as exc:
                stored = 0
                logger.warning("Observation lost, trying again next time: %s", exc)
            if args.once:
                return 0 if stored else 1
            try:
                await asyncio.wait_for(stop.wait(), max(0.0, interval - (time.monotonic() - started)))
            except asyncio.TimeoutError:
                pass
    finally:
        await collector.close()
    return 0


async def status(db: PolymarketDatabase) -> int:
    rows = await db.history_coverage()
    if not rows:
        print("No history stored. Run: python scripts/history.py backfill")
        return 1
    for source in sorted({row["source"] for row in rows}):
        group = [row for row in rows if row["source"] == source]
        print(f"{source}: {len(group)} series, {sum(row['points'] for row in group)} points, "
              f"{min(row['first'] for row in group)} to {max(row['last'] for row in group)} UTC, "
              f"{sum(row['payout'] is not None for row in group)} resolved")
    return 0


async def backtest(db: PolymarketDatabase, args: argparse.Namespace) -> int:
    """Replay every market at once with shared capital, and each one alone."""
    from src.analytics.statistics import mean_return_test
    from src.whitepaper.strategy_runner import StrategyBacktestRunner

    markets = await markets_with_history(db)
    if not markets:
        print("No history stored. Run: python scripts/history.py backfill")
        return 1
    params = {"fee_rate": Decimal("0"), "assumed_half_spread_ticks": Decimal("0")} if args.no_costs else {}
    runner = StrategyBacktestRunner(db=db, params=params, allow_synthetic=False, persist_trades=False)
    replays = [await runner.replay_market(market) for market in markets]

    def p_value(returns: list[float]) -> str:
        value = mean_return_test(returns)["p_value"]
        return "insufficient data" if value is None else f"{value:.4f}"

    print(f"Observed prices: {sum(replay.historical_points for replay in replays)} in {len(markets)} markets")
    # Compounding without costs or depth buys millions of contracts nobody sold.
    if not args.no_costs:
        total = runner.simulate(replays)
        print("\nPortfolio, one balance for all markets")
        if total.trades:
            print(f"Period: {total.timestamps[0]} to {total.timestamps[-1]} UTC")
            print(f"Result: {total.net_pnl:+,.2f} USD on {total.initial_balance:,.0f} ({total.total_return_pct:+}%), max drawdown {total.max_drawdown_pct}%")
            print(f"Trades: {total.total_trades} in {total.markets_traded} markets, {total.win_rate:.1%} won, {total.settled_trades} held to the payout, "
                  f"{total.mid_price_fills} without a recorded bid and ask")
            print(f"Capital: up to {total.max_open_positions} positions and {total.peak_exposure_pct}% at once; "
                  f"{total.reduced_trades} orders reduced, {total.skipped_trades} of them dropped")
            print(f"p-value of a positive mean: {p_value(total.period_returns)}")
        else:
            print("No trades")

    alone = [result for replay in replays if (result := runner.simulate([replay])).trades]
    if alone:
        means = [fmean(float(pnl / trade.usdc_amount) for pnl, trade in zip(result.trade_pnls, result.trades)) for result in alone]
        print("\nEach market alone, with the full balance")
        print(f"Return per trade, averaged by market: mean {fmean(means):+.2%}, median {median(means):+.2%}")
        print(f"Markets with a loss: {sum(result.net_pnl < 0 for result in alone)} of {len(alone)}, "
              f"{sum(result.total_return_pct <= -90 for result in alone)} lost over 90% of their capital")
        print(f"p-value of a positive mean: {p_value(means)}")
    print("\nWithout fees or spread: not achievable." if args.no_costs else "\nThe fee and, without a recorded book, the spread are assumptions.")
    return 0


async def evaluate(db: PolymarketDatabase) -> int:
    """Score every model on markets settled after the ones it learned from."""
    from src.analytics.calibration import AGES_DAYS, MARKET, MODELS_VERSION, compare_ages, observe, rejection_reason

    by_age: dict[float, list] = {age: [] for age in AGES_DAYS}
    for token_id in dict.fromkeys(row["token_id"] for row in await db.history_coverage() if row["payout"] is not None):
        payout, settled_at = await db.get_settlement(token_id)
        rows = await db.get_token_price_history(token_id)
        prices = [(row["snapshot_time"], float(row["mid_price"])) for row in rows]
        for age, observations in by_age.items():
            if found := observe(rows[0]["market_id"], prices, float(payout), settled_at, age):
                observations.append(found)
    report = await asyncio.to_thread(compare_ages, by_age)
    await db.insert_model_evaluation(MODELS_VERSION, report)

    models: list[str] = []
    for age, result in report.items():
        print(f"\n{age} days after the first price: {result['scored']} markets scored of {result['available']}")
        for name, score in result["models"].items():
            test = score["versus_market"]
            if name != MARKET and name not in models:
                models.append(name)
            if name == MARKET:
                detail = "reference"
            elif test["p_value"] is None:
                detail = "insufficient data"
            else:
                detail = f"gain {test['gain']:+.4f} [{test['ci95'][0]:+.4f}, {test['ci95'][1]:+.4f}], adjusted p {test['adjusted_p_value']:.4f}"
            print(f"  {name:<13} Brier {score['brier']:.4f}  log loss {score['log_loss']:.4f}  "
                  f"calibration error {score['calibration_error']:.4f}  {detail}")
    if not models:
        print("Insufficient data. Run: python scripts/history.py backfill --markets 0 --resolved 1500")
        return 1
    print("\nCan it replace the market price?")
    for name in models:
        print(f"  {name:<13} {rejection_reason(report, name) or 'yes, with: champion ' + name}")
    return 0


async def champion(db: PolymarketDatabase, args: argparse.Namespace) -> int:
    """The market price is the champion until evidence supports another model."""
    from src.analytics.calibration import MARKET, MODELS_VERSION, rejection_reason

    history = await db.champions()
    current = history[0]["model"] if history else MARKET
    if args.rollback:
        if not history:
            print("The market price is the first champion: nothing to go back to.")
            return 1
        previous = next((row["model"] for row in history[1:] if row["model"] != current), MARKET)
        await db.insert_champion(previous, MODELS_VERSION, f"rollback from {current}", None)
        current = previous
    elif args.model and args.model != current:
        evaluation = await db.latest_model_evaluation()
        if args.model == MARKET:
            await db.insert_champion(MARKET, MODELS_VERSION, f"chosen instead of {current}", None)
        elif evaluation is None or evaluation["models_version"] != MODELS_VERSION:
            print("There is no evaluation of these models. Run: python scripts/history.py evaluate")
            return 1
        elif reason := rejection_reason(evaluation["report"], args.model):
            print(f"Rejected: {reason}")
            return 1
        else:
            await db.insert_champion(args.model, MODELS_VERSION, "supported by the evaluation", evaluation["id"])
        current = args.model
    print(f"Champion: {current}")
    return 0


async def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    logging.basicConfig(level=logging.INFO if args.command == "record" else logging.WARNING, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    db = await PolymarketDatabase.create(args.db)
    try:
        if args.command == "backfill":
            return await backfill(db, args)
        if args.command == "record":
            return await record(db, args)
        if args.command == "evaluate":
            return await evaluate(db)
        if args.command == "champion":
            return await champion(db, args)
        return await (status(db) if args.command == "status" else backtest(db, args))
    finally:
        await db.close()


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
