# Type utilities

Implement these exported types in `src/types.ts`:

- `DeepMutable<T>`: recursively removes `readonly` from objects and arrays.
- `Tuple<A, B>`: a two-element tuple `[A, B]`.
- `UnionToIntersection<U>`: converts a union type to an intersection type.
- `Split<S, Sep>`: splits string `S` on separator `Sep` into a tuple of strings.
- `Join<T, Sep>`: joins a tuple of strings `T` with separator `Sep`.
- `Replace<S, From, To>`: replaces the first occurrence of `From` in `S` with `To`; if not found, returns `S`.
- `Trim<S>`: removes leading and trailing whitespace from string `S`.
- `Length<T>`: the length of tuple `T` as a number literal.
- `Push<T, V>`: appends `V` to tuple `T`.
- `Pop<T>`: removes the last element of tuple `T`.
- `Reverse<T>`: reverses tuple `T`.
- `Flatten<T>`: flattens one level of nested tuples in `T`.
- `Path<T>`: for an object type `T`, a union of dot-separated paths to all leaf (non-object) properties.
- `Get<T, P>`: the type of the value at path `P` in `T`.
