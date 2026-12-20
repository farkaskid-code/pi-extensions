from __future__ import annotations

from src.models import Customer, Subscription


def billing_notice(customer: Customer, sub: Subscription) -> str:
    dollars = sub.price_cents // 100
    cents = sub.price_cents % 100
    state = "active" if sub.active else "inactive"
    return f"To {customer.email}: {customer.name} ({sub.plan}/{state}) - ${dollars}.{cents:02d}"
