# Event Pipeline (Strict Python Typing)

Implement `src/pipeline.py` using the types defined in `src/types.py`.

Functions to implement in `src/pipeline.py`:
1. `summarize_event(event: Event) -> str`:
   - `click`: `"click:<target>@(<x>,<y>)"`
   - `purchase`: `"purchase:<item>:<cents><currency>"`
   - `error`: `"error:<code>:<fatal|warn>:<message>"` (`"fatal"` if `event["fatal"]` is True else `"warn"`)
   - Must narrow exhaustively over `event["type"]` (e.g. using `assert_never`).
2. `total_revenue(events: Sequence[Event], currency: Literal["USD", "EUR"]) -> int`:
   - Sum `cents` of all `PurchaseEvent` items matching `currency`.
3. `is_fatal_error(event: Event) -> TypeGuard[ErrorEvent]`:
   - Return True iff `event["type"] == "error"` and `event["fatal"]` is True.
4. `fatal_errors(events: Sequence[Event]) -> list[ErrorEvent]`:
   - Return all fatal error events using `is_fatal_error`.
5. `render_all(items: Sequence[T], formatter: Formatter[T]) -> list[str]`:
   - Generic over `T`; returns `[formatter.format(item) for item in items]`.
6. `group_by_key(items: Sequence[T], key_fn: Callable[[T], K]) -> dict[K, list[T]]`:
   - Generic over `T` and `K`; groups `items` into lists keyed by `key_fn(item)`, preserving insertion order.

Do not modify `src/types.py` or `test/`. Both `basedpyright` (0 errors) and `python3 -m unittest` must pass.
