"""Simulated orders are the default everywhere; real ones need an explicit opt-in."""

import asyncio
import inspect
import sys

import pytest

import scripts.entry_point as entry_point
import scripts.run_live as run_live
from ejecucion import EjecutorOrdenes
from src.config.live_settings import is_dry_run


@pytest.mark.parametrize("value,requested,expected", [
    (None, False, True), ("true", False, True), ("", False, True), ("typo", False, True),
    ("false", False, False), (" FALSE ", False, False), ("0", False, False), ("false", True, True),
])
def test_real_orders_need_an_explicit_opt_in(monkeypatch, value, requested, expected) -> None:
    monkeypatch.delenv("DRY_RUN", raising=False)
    if value is not None:
        monkeypatch.setenv("DRY_RUN", value)
    assert is_dry_run(requested) is expected


def test_executor_simulates_by_default() -> None:
    assert inspect.signature(EjecutorOrdenes).parameters["dry_run"].default is True


def test_cli_forwards_only_arguments_the_bot_understands(monkeypatch) -> None:
    """`pele live` used to abort because the bot re-parsed the CLI's own arguments."""
    monkeypatch.setenv("DRY_RUN", "false")
    monkeypatch.setattr(sys, "argv", ["pele", "live", "--dry-run", "--db", "x.db"])
    seen = {}

    async def fake_main() -> int:
        args = run_live.parse_args()
        seen.update(db=args.db, dry_run=is_dry_run(args.dry_run))
        return 0

    monkeypatch.setattr(run_live, "main", fake_main)
    args = entry_point.build_parser().parse_args(sys.argv[1:])
    assert asyncio.run(entry_point.cmd_live(args)) == 0
    assert seen == {"db": "x.db", "dry_run": True}
