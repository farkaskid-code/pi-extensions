from __future__ import annotations

from src.notify import billing_notice
from src.pricing import monthly_revenue_cents, revenue_by_plan
from src.storage import Store


class SubscriptionService:
    def __init__(self, store: Store) -> None:
        self._store = store

    def active_notices(self) -> list[str]:
        notices: list[str] = []
        for sub in self._store.list_subscriptions(active_only=True):
            cust = self._store.get_customer(sub.customer_id)
            if cust is not None:
                notices.append(billing_notice(cust, sub))
        return notices

    def summary(self) -> dict[str, object]:
        subs = self._store.list_subscriptions()
        return {
            "total_cents": monthly_revenue_cents(subs),
            "by_plan": revenue_by_plan(subs),
            "active_count": sum(1 for s in subs if s.active),
        }
