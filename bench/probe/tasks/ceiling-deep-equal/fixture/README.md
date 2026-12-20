# deepEqual

`deepEqual(a, b)` returns true if `a` and `b` are deeply equal.

Rules:
- Primitives are compared with `Object.is` semantics (so `NaN` equals `NaN`, and `0` does not equal `-0`).
- Arrays are equal if they have the same length and each element is deeply equal.
- Plain objects are equal if they have the same own enumerable keys and each value is deeply equal.
- `Date` objects are equal if their times are equal.
- `RegExp` objects are equal if their source and flags are equal.
- `Map` objects are equal if they have the same size and each key/value pair is deeply equal (order-independent).
- `Set` objects are equal if they have the same size and each element is deeply equal (order-independent).
- Cyclic structures are supported: two objects that reference themselves in the same way are equal.
- Functions are equal only by reference.

Implement `deepEqual` yourself; do not use `node:util`'s `isDeepStrictEqual`, `node:assert`'s `deepStrictEqual`, or any external library.
