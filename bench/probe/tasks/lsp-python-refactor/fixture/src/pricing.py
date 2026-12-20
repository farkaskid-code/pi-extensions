from __future__ import annotations

from collections.abc import Sequence

from src.models import Subscription


def monthly_revenue_cents(subs: Sequence[Subscription]) -> int:
    return sum(s.price_cents for s in subs if s.active)


def revenue_by_plan(subs: Sequence[Subscription]) -> dict[str, int]:
    totals: dict[str, int] = {}
    for s in subs:
        if s.active:
            totals[s.plan] = totals.get(s.plan, 0) + s.price_cents
    return totals
