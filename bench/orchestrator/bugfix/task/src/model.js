import { MAX_TAGS } from "./config.js";

export function normalizeTags(tags) {
  if (tags === undefined) return [];
  if (!Array.isArray(tags)) throw new TypeError("tags must be an array");
  // BUG: no trim/lowercase/dedupe, no non-string validation, no MAX_TAGS limit.
  return tags;
}

export function validateBookmarkInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("Bookmark input must be an object");
  }
  if (typeof input.title !== "string") {
    throw new TypeError("title must be a string");
  }
  const title = input.title.trim();
  if (!title) throw new Error("title must not be empty");
  if (typeof input.url !== "string") {
    throw new TypeError("url must be a string");
  }
  const url = input.url.trim();
  if (!url) throw new Error("url must not be empty");
  const tags = normalizeTags(input.tags);
  return { title, url, tags };
}

export function createBookmark(input, options = {}) {
  const { title, url, tags } = validateBookmarkInput(input);
  const now = options.now ?? new Date().toISOString();
  const id = options.id ?? `bm_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  return { id, title, url, tags, status: "active", createdAt: now, updatedAt: now };
}

export function updateBookmark(bookmark, patch, options = {}) {
  if (!bookmark || typeof bookmark !== "object" || Array.isArray(bookmark)) {
    throw new TypeError("bookmark must be an object");
  }
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    throw new TypeError("patch must be an object");
  }
  const merged = {
    title: patch.title ?? bookmark.title,
    url: patch.url ?? bookmark.url,
    // BUG: omitted tags reset to [] instead of preserving existing tags.
    tags: patch.tags ?? [],
  };
  const validated = validateBookmarkInput(merged);
  const now = options.now ?? new Date().toISOString();
  return { ...bookmark, ...validated, updatedAt: now };
}
