# Subscription Service Refactor

Refactor the subscription service in `src/` to use stricter models under `pyrightconfig.json` (`strict` mode):

1. `src/models.py`:
   - `Plan = Literal["free", "pro", "enterprise"]`
   - `Status = Literal["active", "paused", "canceled"]`
   - `Customer(id: str, name: str, email: str | None)` — `email` is now optional (`None` allowed).
   - `Subscription(id: str, customer_id: str, plan: Plan, price_cents: int, status: Status)` — replace `active: bool` with `status: Status`.

2. `src/storage.py`:
   - `Store` methods for customers and subscriptions using the updated models:
     - `add_customer(customer: Customer) -> None`
     - `get_customer(customer_id: str) -> Customer | None`
     - `add_subscription(sub: Subscription) -> None`
     - `list_subscriptions(status: Status | None = None) -> list[Subscription]` — if `status` is given, return only subscriptions matching that status; otherwise return all.

3. `src/pricing.py`:
   - `monthly_revenue_cents(subs: Sequence[Subscription]) -> int` — sum `price_cents` for subscriptions with `status == "active"` only.
   - `revenue_by_plan(subs: Sequence[Subscription]) -> dict[Plan, int]` — return totals for all three plans (`"free"`, `"pro"`, `"enterprise"`, initialized to `0`) counting only `"active"` subscriptions.

4. `src/notify.py`:
   - `billing_notice(customer: Customer, sub: Subscription) -> str | None`:
     - If `customer.email is None`, return `None`.
     - Otherwise return `"To <email>: <name> (<plan>/<status>) - $<dollars>.<cents>"` (e.g. `1999` -> `$19.99`).

5. `src/service.py`:
   - `SubscriptionService(store: Store)`:
     - `active_notices() -> list[str]` — return non-None `billing_notice` strings for every `"active"` subscription whose customer exists in the store (skip missing customers or customers without an email).
     - `summary() -> dict[str, object]` — return `{"total_cents": int, "by_plan": dict[Plan, int], "active_count": int, "paused_count": int, "canceled_count": int}`.

Do not modify `test/`. Both `basedpyright` (0 errors) and `python3 -m unittest` must pass.
