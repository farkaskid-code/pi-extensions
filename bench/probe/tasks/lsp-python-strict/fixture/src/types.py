from __future__ import annotations

from typing import Literal, Protocol, TypedDict, TypeVar

T_contra = TypeVar("T_contra", contravariant=True)


class ClickEvent(TypedDict):
    type: Literal["click"]
    target: str
    x: int
    y: int


class PurchaseEvent(TypedDict):
    type: Literal["purchase"]
    item: str
    cents: int
    currency: Literal["USD", "EUR"]


class ErrorEvent(TypedDict):
    type: Literal["error"]
    code: int
    message: str
    fatal: bool


Event = ClickEvent | PurchaseEvent | ErrorEvent


class Formatter(Protocol[T_contra]):
    def format(self, item: T_contra) -> str: ...
