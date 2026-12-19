from __future__ import annotations

from src.models import Customer, Subscription


class Store:
    def __init__(self) -> None:
        self._customers: dict[str, Customer] = {}
        self._subs: list[Subscription] = []

    def add_customer(self, customer: Customer) -> None:
        self._customers[customer.id] = customer

    def get_customer(self, customer_id: str) -> Customer | None:
        return self._customers.get(customer_id)

    def add_subscription(self, sub: Subscription) -> None:
        self._subs.append(sub)

    def list_subscriptions(self, active_only: bool = False) -> list[Subscription]:
        if active_only:
            return [s for s in self._subs if s.active]
        return list(self._subs)
