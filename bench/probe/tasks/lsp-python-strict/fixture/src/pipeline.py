from __future__ import annotations

from collections.abc import Callable, Sequence
from typing import Literal, TypeGuard, TypeVar

from src.types import ErrorEvent, Event, Formatter

T = TypeVar("T")
K = TypeVar("K")


def summarize_event(event: Event) -> str:
    raise NotImplementedError


def total_revenue(events: Sequence[Event], currency: Literal["USD", "EUR"]) -> int:
    raise NotImplementedError


def is_fatal_error(event: Event) -> TypeGuard[ErrorEvent]:
    raise NotImplementedError


def fatal_errors(events: Sequence[Event]) -> list[ErrorEvent]:
    raise NotImplementedError


def render_all(items: Sequence[T], formatter: Formatter[T]) -> list[str]:
    raise NotImplementedError


def group_by_key(items: Sequence[T], key_fn: Callable[[T], K]) -> dict[K, list[T]]:
    raise NotImplementedError
