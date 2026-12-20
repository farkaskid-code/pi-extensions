# Type utilities

Implement these exported types in `src/types.ts`:

- `DeepReadonly<T>`: recursively marks all properties of objects and elements of arrays as `readonly`.
- `DeepPartial<T>`: recursively makes all properties optional.
- `Path<T>`: for an object type `T`, a union of dot-separated paths to all leaf (non-object) properties. Example: for `{ a: { b: string }, c: number }`, `Path<T>` is `"a.b" | "c"`.
- `Get<T, P>`: the type of the value at path `P` in `T`. Example: `Get<{ a: { b: string } }, "a.b">` is `string`.
