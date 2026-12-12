/**
 * Identifies this module instance. A reload re-evaluates the module, so a fresh token
 * means "patch again"; the same token means "already patched, do not stack".
 */
export const PATCH_OWNER = {};