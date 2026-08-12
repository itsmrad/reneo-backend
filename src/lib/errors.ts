/**
 * Consistent error shape across the API (Part A7).
 *
 * Every error produced (or mapped) by the application carries an HTTP status
 * and a stable machine-readable `code`. The global error handler serialises
 * these into the canonical response envelope:
 *
 * ```
 * { "error": { "code": "PRODUCT_NOT_FOUND", "message": "...", "details": "..." }, "success": false }
 * ```
 */

export type ErrorCode =
  | "INVALID_INPUT"        // 400
  | "UNAUTHENTICATED"      // 401
  | "FORBIDDEN"            // 403
  | "NOT_FOUND"            // 404
  | "CONFLICT"             // 409
  | "IDEMPOTENCY_CONFLICT" // 409
  | "INTERNAL_ERROR";      // 500

export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: ErrorCode,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const Errors = {
  invalidInput: (message: string, details?: unknown) =>
    new AppError(400, "INVALID_INPUT", message, details),
  unauthenticated: (message = "Authentication required") =>
    new AppError(401, "UNAUTHENTICATED", message),
  forbidden: (message = "You do not have permission to perform this action") =>
    new AppError(403, "FORBIDDEN", message),
  notFound: (message = "Resource not found") =>
    new AppError(404, "NOT_FOUND", message),
  conflict: (message = "Request conflicts with current state", details?: unknown) =>
    new AppError(409, "CONFLICT", message, details),
  idempotencyConflict: (message = "Idempotency key was already used with a different payload") =>
    new AppError(409, "IDEMPOTENCY_CONFLICT", message),
  internal: (message = "Internal server error") =>
    new AppError(500, "INTERNAL_ERROR", message),
};

export function errorBody(err: unknown) {
  if (err instanceof AppError) {
    return {
      status: err.status,
      body: {
        success: false,
        error: {
          code: err.code,
          message: err.message,
          ...(err.details !== undefined ? { details: err.details } : {}),
        },
      },
    };
  }
  return {
    status: 500,
    body: {
      success: false,
      error: {
        code: "INTERNAL_ERROR",
        message: "Internal server error",
      },
    },
  };
}

/** Map a DB-side business error_code (returned by place_order) to an AppError. */
export function fromPlaceOrderResult(result: {
  success: boolean;
  error_code?: string;
  available?: number;
  product_id?: string;
}): void {
  if (result.success) return;
  switch (result.error_code) {
    case "UNAUTHENTICATED":
      throw Errors.unauthenticated();
    case "STORE_NOT_FOUND":
      throw Errors.notFound("Store not found");
    case "INVALID_ITEM":
      throw Errors.invalidInput("Each item must include a valid product_id and a positive quantity");
    case "PRODUCT_NOT_FOUND":
      throw Errors.notFound("One or more products were not found");
    case "PRODUCT_UNAVAILABLE":
      throw Errors.conflict("One or more products are unavailable");
    case "STORE_MISMATCH":
      throw Errors.invalidInput("All items in an order must belong to the same store");
    case "INSUFFICIENT_STOCK":
      throw Errors.conflict(`Insufficient stock for product ${result.product_id}`, {
        available: result.available,
      });
    case "IDEMPOTENCY_CONFLICT":
      throw Errors.idempotencyConflict();
    default:
      throw Errors.internal();
  }
}