from __future__ import annotations

import unittest

from src.pipeline import (
    fatal_errors,
    group_by_key,
    is_fatal_error,
    render_all,
    summarize_event,
    total_revenue,
)
from src.types import ClickEvent, ErrorEvent, Event, PurchaseEvent


class EventSummaryFormatter:
    def format(self, item: Event) -> str:
        return summarize_event(item)


class TestPipeline(unittest.TestCase):
    def setUp(self) -> None:
        self.click: ClickEvent = {"type": "click", "target": "buy", "x": 10, "y": 20}
        self.purchase_usd: PurchaseEvent = {
            "type": "purchase",
            "item": "book",
            "cents": 1500,
            "currency": "USD",
        }
        self.purchase_eur: PurchaseEvent = {
            "type": "purchase",
            "item": "pen",
            "cents": 300,
            "currency": "EUR",
        }
        self.err_fatal: ErrorEvent = {
            "type": "error",
            "code": 500,
            "message": "boom",
            "fatal": True,
        }
        self.err_warn: ErrorEvent = {
            "type": "error",
            "code": 429,
            "message": "slow",
            "fatal": False,
        }
        self.events: list[Event] = [
            self.click,
            self.purchase_usd,
            self.purchase_eur,
            self.err_fatal,
            self.err_warn,
        ]

    def test_summarize(self) -> None:
        self.assertEqual(summarize_event(self.click), "click:buy@(10,20)")
        self.assertEqual(summarize_event(self.purchase_usd), "purchase:book:1500USD")
        self.assertEqual(summarize_event(self.err_fatal), "error:500:fatal:boom")
        self.assertEqual(summarize_event(self.err_warn), "error:429:warn:slow")

    def test_revenue_and_errors(self) -> None:
        self.assertEqual(total_revenue(self.events, "USD"), 1500)
        self.assertEqual(total_revenue(self.events, "EUR"), 300)
        self.assertTrue(is_fatal_error(self.err_fatal))
        self.assertFalse(is_fatal_error(self.err_warn))
        self.assertEqual(fatal_errors(self.events), [self.err_fatal])

    def test_generics(self) -> None:
        rendered = render_all([self.click], EventSummaryFormatter())
        self.assertEqual(rendered, ["click:buy@(10,20)"])
        grouped = group_by_key(self.events, lambda e: e["type"])
        self.assertEqual(len(grouped["purchase"]), 2)
        self.assertEqual(len(grouped["error"]), 2)


if __name__ == "__main__":
    unittest.main()
