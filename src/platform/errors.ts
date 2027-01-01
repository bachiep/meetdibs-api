export const ERROR_STATUS = {
  VALIDATION_FAILED: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  COMPANY_UNAVAILABLE: 403,
  NOT_FOUND: 404,
  ROOM_UNAVAILABLE: 409,
  EQUIPMENT_UNAVAILABLE: 409,
  CAPACITY_EXCEEDED: 409,
  MEETING_CHANGED: 409,
  INVALID_STATE: 409,
  BOOKING_LIMIT_REACHED: 409,
  QUOTA_REACHED: 409,
  HAS_UPCOMING_BOOKINGS: 409,
  IDEMPOTENCY_CONFLICT: 409,
  BOOKING_ALREADY_TRANSFERRED: 409,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

/** An error the caller is meant to see. Anything else becomes INTERNAL_ERROR. */
export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}
