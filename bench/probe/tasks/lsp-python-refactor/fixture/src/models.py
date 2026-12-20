from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class Customer:
    id: str
    name: str
    email: str


@dataclass(frozen=True)
class Subscription:
    id: str
    customer_id: str
    plan: str
    price_cents: int
    active: bool
