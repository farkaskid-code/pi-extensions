export const ERROR_CODES = {
  INVALID_TRANSITION: "INVALID_TRANSITION",
  MAX_TAGS: "MAX_TAGS_EXCEEDED",
  PATH_OUTSIDE: "PATH_OUTSIDE_DATA_DIR",
  INVALID_URL: "INVALID_URL",
  INVALID_DURATION: "INVALID_DURATION",
  FORBIDDEN: "FORBIDDEN",
  TEMPLATE_KEY_MISSING: "TEMPLATE_KEY_MISSING",
  NOT_FOUND: "NOT_FOUND",
};

export function createError(code, message) {
  const error = new Error(message);
  error.code = ERROR_CODES.NOT_FOUND;
  return error;
}

export function isCodedError(error, code) {
  return error instanceof Error && error.code === code;
}
