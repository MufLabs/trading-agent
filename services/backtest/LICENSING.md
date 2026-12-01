# Backtest dependency licensing

This file exists because one dependency here is **not** ordinary open source, and
that matters if this repository is ever shown to an employer, a client, or a
future maintainer. Recording the reasoning is cheaper than re-litigating it.

Checked: 2026-11-30.

## Summary

| Package | Version | Licence | Status |
| --- | --- | --- | --- |
| `yfinance` | 1.8.0 | **Apache-2.0** | Clean. Ordinary permissive open source. |
| `pandas` | 3.1.2 | BSD-3-Clause | Clean. |
| `numpy` | 2.5.5 | BSD-3-Clause | Clean. |
| `vectorbt` | 1.2.2 | **Apache-2.0 + Commons Clause** | Usable, but **not** open source and **must not be redistributed or vendored**. |

## The `vectorbt` situation

PyPI's structured metadata for `vectorbt` reports the licence as `null` with no
licence classifier, which is why automated tooling surfaces it as `NOASSERTION`.
That is a packaging bug on their side, not an unknown licence. The actual text
is in the shipped `LICENSE.md`:

> Software: vectorbt
> License: **Apache 2.0 with Commons Clause**
> Licensor: Oleg Polakow

The Commons Clause adds one restriction to Apache 2.0:

> the grant of rights under the License will not include, and the License does
> not grant to you, the right to **Sell the Software**.

where "Sell" means providing third parties, **for a fee**, a product or service
whose value derives **entirely or substantially** from the functionality of
*the Software*.

### What that actually restricts

Crucially, the `Software:` line names **vectorbt itself** — not the things built
with it. Per the Commons Clause authors' own FAQ:

> You may develop on top of Commons Clause licensed software [...] and you may
> embed and redistribute Commons Clause software in a larger product, and you
> may distribute and even "sell" [...] your product.

So the restriction does **not** cover this repository. A trading system that uses
vectorbt internally for backtesting adds substantial value over vectorbt itself.

### The decision: **not adopted**

`vectorbt` is **not a dependency of this repository.** It was evaluated and
rejected on licensing grounds, and the backtest engine was written in plain
pandas instead.

The Commons Clause restriction itself was narrow enough that internal use would
have been permissible — the clause names vectorbt as the Software, so a system
built *on top of* it is not restricted. But adopting it would have meant:

- A dependency that is **not open source**, in a repository whose whole value is
  demonstrating careful engineering. That is a question a reviewer would
  reasonably ask, and the honest answer ("it would have been fine, probably")
  is weaker than not having the question.
- A dependency whose author sells a commercial successor (`vectorbt.pro`) and
  whose free package is steered toward it.
- Pulling in a large optional tool to do what a single-instrument, long-only,
  next-bar backtest needs in about 120 lines of pandas.

For this strategy the trade was not worth it. `requirements.txt` contains only
permissively licensed packages.

**If the engine ever needs multi-asset portfolio accounting or large parameter
sweeps**, `vectorbt` becomes a reasonable choice again, and the analysis above
still applies: use it as a library, do not vendor or redistribute it. That
reasoning is recorded here so the decision does not have to be reconstructed.

## Portfolio note

The interesting engineering in this directory is not the strategy — the strategy
failed, and that is the point. It is the apparatus around it:

- The **temporal split** with a holdout that cannot be revealed twice.
- The **anti-look-ahead tests**, which attack the implementation rather than
  trust it, including a mutation test that installs a real leak and proves the
  guard catches it.
- The **cost model parity test**, which executes the TypeScript implementation
  and compares to the micro-dollar — including the rounding-tie cases where
  Python and JavaScript genuinely disagree.
- The **signal-quality gate**, which reports every failing check at once and
  refuses to hand out an edge when the strategy is unproven.

All of that is first-party code with no licence question attached. The parts that
would have been bought (portfolio accounting, vectorised statistics) were not
needed at this scale.
