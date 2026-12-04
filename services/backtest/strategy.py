"""
A deliberately simple strategy and an event-driven backtest engine.

WHY SIMPLE
==========
The purpose of this module is not to discover a profitable strategy. It is to
build a measurement apparatus honest enough to say "no" if the answer is no.
A simple, transparent rule is the right test subject: if the apparatus cannot
correctly evaluate a moving-average crossover, it will not correctly evaluate
anything cleverer, and a complex rule would make failures impossible to
attribute.

THE STRATEGY
============
Long-only moving-average crossover on a single ETF:

    hold the ETF when the fast SMA is above the slow SMA; otherwise hold cash.

No leverage, no shorting, no compounding tricks -- all forbidden by R1/R4
anyway, so testing them would produce a result the live system could never act
on. This is the same constraint the risk middleware enforces, reflected in the
backtest.

THE TIMING CONTRACT (the part that matters)
===========================================
    signal at bar t   -> uses ONLY bars <= t
    trade executes at -> the NEXT bar's open (t+1)

Two separate mechanisms enforce this, because one is not enough:

1. **The signal function never sees the future.** It receives the price series
   sliced to `t` inclusive. It cannot reach into later rows because they are
   not passed.

2. **Execution is shifted.** Even a correct signal is acted on one bar late.
   This is not conservatism for its own sake: in production the worker reads a
   snapshot, the model reasons, and the order fills at the next available price.
   Backtesting a signal at the same close it was computed from would earn a
   return no live system could capture.

`tests/test_no_lookahead.py` verifies both properties behaviourally, by
shifting the signal one bar and confirming performance collapses. If a future
refactor reintroduces leakage, that test fails.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np
import pandas as pd

from cost_model import MIN_ECONOMICAL_NOTIONAL_USD, estimate_cost
from signal_quality import SliceMetrics


@dataclass(frozen=True)
class StrategyParams:
    fast_window: int = 20
    slow_window: int = 60

    def __post_init__(self) -> None:
        if self.fast_window < 1 or self.slow_window < 1:
            raise ValueError("windows must be positive")
        if self.fast_window >= self.slow_window:
            raise ValueError(
                f"fast_window ({self.fast_window}) must be < slow_window ({self.slow_window}); "
                "a fast average longer than the slow one inverts the rule"
            )


@dataclass(frozen=True)
class TradeRecord:
    """
    One executed leg, kept for visualisation.

    This is deliberately a separate record from the aggregate counters: the
    chart needs to know *when* each action happened, and reconstructing that
    from totals is impossible. It carries the fill price rather than the quote
    so a marker sits where the money actually changed hands.
    """

    date: str  # ISO date of the bar the trade executed on
    side: str  # "BUY" | "SELL"
    price_usd: float
    shares: float
    cost_usd: float

    def to_json(self) -> dict[str, object]:
        return {
            "date": self.date,
            "side": self.side,
            "price_usd": round(self.price_usd, 6),
            "shares": round(self.shares, 8),
            "cost_usd": round(self.cost_usd, 10),
        }


@dataclass
class BacktestResult:
    equity: pd.Series
    trades: int
    total_return: float
    max_drawdown: float
    turnover_usd: float
    total_cost_usd: float
    gross_return: float
    net_return: float
    n_days: int
    exposure_pct: float
    trade_log: list[TradeRecord] = field(default_factory=list)

    def metrics(self, label: str = "") -> SliceMetrics:
        return SliceMetrics(
            total_return=self.net_return,
            max_drawdown=self.max_drawdown,
            trades=self.trades,
            label=label,
        )


def moving_average_signal(close: pd.Series, params: StrategyParams) -> pd.Series:
    """
    Target position (1.0 = fully long, 0.0 = cash) for each bar.

    This function is vectorised and therefore computes each row from the full
    rolling window ending at that row -- `rolling` is inherently backward-looking,
    so bar t uses bars t-slow+1..t. No shift is applied here; the shift happens
    at execution, which is the correct place for it, because the decision to
    hold is genuinely known at t -- what is NOT known at t is the fill price.
    """
    fast = close.rolling(params.fast_window, min_periods=params.fast_window).mean()
    slow = close.rolling(params.slow_window, min_periods=params.slow_window).mean()
    raw = (fast > slow).astype(float)
    # Before the slow window is full there is no signal at all. NaN, not 0:
    # a zero would look like a deliberate "be in cash" decision rather than
    # "the strategy has not started yet".
    raw[slow.isna()] = np.nan
    return raw


def signal_at(close: pd.Series, t: int, params: StrategyParams) -> float | None:
    """
    The position decision available at bar `t`, using only bars 0..t.

    Exists separately from the vectorised version so the no-look-ahead test can
    assert the two agree. An implementation that quietly used `close.iloc[:t+1]`
    but peeked at `t+1` would diverge from this one.
    """
    if t < params.slow_window - 1:
        return None
    window = close.iloc[: t + 1]
    fast = window.iloc[-params.fast_window :].mean()
    slow = window.iloc[-params.slow_window :].mean()
    if pd.isna(fast) or pd.isna(slow):
        return None
    return 1.0 if fast > slow else 0.0


def _iso_date(index_value: object) -> str:
    """
    Format a pandas index entry as a plain ISO date.

    The chart consumes these as strings, so the format has to be stable and
    unambiguous. A Timestamp renders as '2024-07-08'; anything else falls back
    to str() rather than raising, because a missing label must not break a run
    that already completed its arithmetic.
    """
    if hasattr(index_value, "strftime"):
        return str(index_value.strftime("%Y-%m-%d"))
    return str(index_value)[:10]


def _max_drawdown(equity: pd.Series) -> float:
    """Largest peak-to-trough decline, as a positive fraction."""
    if len(equity) == 0:
        return 0.0
    running_max = equity.cummax()
    drawdown = (running_max - equity) / running_max
    return float(drawdown.max()) if len(drawdown) else 0.0


def run_backtest(
    frame: pd.DataFrame,
    params: StrategyParams = StrategyParams(),
    *,
    starting_cash_usd: float = 10.0,
    shift: int = 1,
    signal: pd.Series | None = None,
) -> BacktestResult:
    """
    Event-driven, long-only backtest with real transaction costs.

    `shift` moves execution later by that many bars. It defaults to 1 and should
    stay at 1 in production use. The no-look-ahead test passes `shift=0` to show
    that acting on the same close produces an impossible result -- if it did
    not, the cost of latency would be zero and the strategy would be fantasy.

    `signal` lets a caller supply its own target-position series (1.0 long,
    0.0 cash, NaN warm-up) instead of the built-in SMA rule. The grid runner
    uses this so every strategy family goes through the SAME execution and cost
    code -- a second backtest loop would drift from this one and quietly make
    one family look better than another.

    Costs are charged through the shared `estimate_cost` model, so the backtest
    pays exactly what R5 would charge in production.
    """
    if "close" not in frame.columns:
        raise ValueError("frame must have a 'close' column")
    if shift < 0:
        raise ValueError("shift must be >= 0")

    close = frame["close"].astype(float)
    # Execute at the open if available, otherwise at the close of the bar after
    # the signal. Using the same bar's close would be the leak described above.
    exec_price = frame["open"].astype(float) if "open" in frame.columns else close

    if signal is None:
        raw_signal = moving_average_signal(close, params)
    else:
        if len(signal) != len(close):
            raise ValueError(
                f"signal length {len(signal)} does not match frame length {len(close)}"
            )
        raw_signal = signal.astype(float)

    signal = raw_signal.shift(shift)

    cash = float(starting_cash_usd)
    shares = 0.0
    trades = 0
    turnover = 0.0
    cost_total = 0.0
    equity_points: list[float] = []
    exposure_days = 0
    trade_log: list[TradeRecord] = []

    for i in range(len(frame)):
        target = signal.iloc[i]
        price = exec_price.iloc[i]

        if pd.notna(target) and math.isfinite(price) and price > 0:
            equity_now = cash + shares * price

            if target == 1.0 and shares == 0.0:
                # The spend is the cash available, so the cost must come OUT of
                # the notional rather than on top of it. Adding it afterwards
                # would let the account spend more than it holds -- a margin
                # call the live system would reject via R0.
                spend = cash
                if spend >= MIN_ECONOMICAL_NOTIONAL_USD:
                    cost = estimate_cost("BUY", spend, price)
                    cost_usd = min(cost.entry_usd, spend * 0.5)
                    invested = spend - cost_usd
                    fill = price * (1 + 0.0001)  # pay up to the ask
                    cash -= spend
                    shares += invested / fill
                    cost_total += cost_usd
                    turnover += invested
                    trades += 1
                    trade_log.append(
                        TradeRecord(
                            date=_iso_date(frame.index[i]),
                            side="BUY",
                            price_usd=fill,
                            shares=invested / fill,
                            cost_usd=cost_usd,
                        )
                    )
            elif target == 0.0 and shares > 0.0:
                notional = shares * price
                if notional >= MIN_ECONOMICAL_NOTIONAL_USD:
                    cost = estimate_cost("SELL", notional, price)
                    fill = price * (1 - 0.0001)  # sell into the bid
                    proceeds = shares * fill
                    # Charging cost.entry_usd for a SELL is correct, not a
                    # shortcut: on the sell side `entry_usd` already includes
                    # CAT plus the SEC and TAF fees, because those apply to the
                    # sale. Subtracting the *buy* leg's entry from a sell-side
                    # round trip would mix two different hypothetical trades and
                    # overcharge by the spread and slippage of the wrong side.
                    cost_usd = min(cost.entry_usd, proceeds * 0.5)
                    cash += proceeds - cost_usd
                    cost_total += cost_usd
                    turnover += notional
                    trade_log.append(
                        TradeRecord(
                            date=_iso_date(frame.index[i]),
                            side="SELL",
                            price_usd=fill,
                            shares=shares,
                            cost_usd=cost_usd,
                        )
                    )
                    shares = 0.0
                    trades += 1

        value = cash + shares * (price if math.isfinite(price) and price > 0 else 0.0)
        equity_points.append(value)
        if shares > 0:
            exposure_days += 1

    equity = pd.Series(equity_points, index=frame.index, dtype=float)
    final = float(equity.iloc[-1]) if len(equity) else starting_cash_usd
    net = (final - starting_cash_usd) / starting_cash_usd

    return BacktestResult(
        equity=equity,
        trades=trades,
        total_return=net,
        max_drawdown=_max_drawdown(equity),
        turnover_usd=turnover,
        total_cost_usd=cost_total,
        gross_return=net + (cost_total / starting_cash_usd),
        net_return=net,
        n_days=len(frame),
        exposure_pct=(exposure_days / len(frame)) if len(frame) else 0.0,
        trade_log=trade_log,
    )


def buy_and_hold(frame: pd.DataFrame, starting_cash_usd: float = 10.0) -> float:
    """
    The comparison that decides whether the strategy is worth anything.

    A strategy that underperforms simply holding the ETF has not earned its
    complexity, its costs, or its risk. This baseline is the honest one: most
    backtests compare against zero, which flatters everything.
    """
    close = frame["close"].astype(float)
    if len(close) < 2 or close.iloc[0] <= 0:
        return 0.0
    return float(close.iloc[-1] / close.iloc[0] - 1.0)


def buy_and_hold_drawdown(frame: pd.DataFrame) -> float:
    """
    Maximum drawdown of simply holding the asset, as a positive fraction.

    This is the reference the gate's risk check is measured against. Holding a
    constant number of shares means the equity curve is proportional to price,
    so the drawdown of the price series IS the drawdown of the position -- no
    separate equity simulation is needed, and none is invented here.

    Returning 0.0 for a series that never falls is correct and is handled by the
    gate, which treats "market never fell but strategy did" as an automatic
    failure rather than a division by zero.
    """
    close = frame["close"].astype(float)
    if len(close) == 0:
        return 0.0
    return _max_drawdown(close)
