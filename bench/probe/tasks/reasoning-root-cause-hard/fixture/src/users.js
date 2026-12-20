import { cache } from "./cache.js";

export async function fetchUser(id) {
  const key = "user";
  if (cache.has(key)) return cache.get(key);
  const user = { id, name: `User ${id}` };
  cache.set(key, user);
  return user;
}
