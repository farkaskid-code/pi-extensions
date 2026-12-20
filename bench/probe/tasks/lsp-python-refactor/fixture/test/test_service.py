from __future__ import annotations

import unittest

from src.models import Customer, Subscription
from src.notify import billing_notice
from src.pricing import monthly_revenue_cents, revenue_by_plan
from src.service import SubscriptionService
from src.storage import Store


class TestService(unittest.TestCase):
    def setUp(self) -> None:
        self.store = Store()
        self.ada = Customer(id="c1", name="Ada", email="ada@example.com")
        self.bob = Customer(id="c2", name="Bob", email=None)
        self.store.add_customer(self.ada)
        self.store.add_customer(self.bob)

        self.s1 = Subscription(id="s1", customer_id="c1", plan="pro", price_cents=1999, status="active")
        self.s2 = Subscription(id="s2", customer_id="c2", plan="enterprise", price_cents=5000, status="active")
        self.s3 = Subscription(id="s3", customer_id="c1", plan="pro", price_cents=1999, status="paused")
        self.s4 = Subscription(id="s4", customer_id="c1", plan="free", price_cents=0, status="canceled")
        for s in (self.s1, self.s2, self.s3, self.s4):
            self.store.add_subscription(s)

    def test_storage_and_pricing(self) -> None:
        self.assertEqual(len(self.store.list_subscriptions()), 4)
        self.assertEqual(len(self.store.list_subscriptions("active")), 2)
        self.assertEqual(len(self.store.list_subscriptions("paused")), 1)
        subs = self.store.list_subscriptions()
        self.assertEqual(monthly_revenue_cents(subs), 6999)
        self.assertEqual(revenue_by_plan(subs), {"free": 0, "pro": 1999, "enterprise": 5000})

    def test_notices_and_summary(self) -> None:
        self.assertEqual(
            billing_notice(self.ada, self.s1),
            "To ada@example.com: Ada (pro/active) - $19.99",
        )
        self.assertIsNone(billing_notice(self.bob, self.s2))

        svc = SubscriptionService(self.store)
        self.assertEqual(
            svc.active_notices(),
            ["To ada@example.com: Ada (pro/active) - $19.99"],
        )
        self.assertEqual(
            svc.summary(),
            {
                "total_cents": 6999,
                "by_plan": {"free": 0, "pro": 1999, "enterprise": 5000},
                "active_count": 2,
                "paused_count": 1,
                "canceled_count": 1,
            },
        )


if __name__ == "__main__":
    unittest.main()
