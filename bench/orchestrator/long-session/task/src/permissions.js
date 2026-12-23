import { createError, ERROR_CODES } from "./errors.js";

export const ROLE_PERMISSIONS = {
  viewer: ["read"],
  editor: ["read", "write"],
  admin: ["read", "write"],
};

export function can(role, action) {
  const permissions = ROLE_PERMISSIONS[role] ?? [];
  return permissions.includes(action);
}

export function assertCan(role, action) {
  if (!can(role, action)) {
    throw createError(ERROR_CODES.NOT_FOUND, `Role ${role} cannot ${action}`);
  }
  return true;
}
