/**
 * Domain errors thrown by services. The REST layer maps them to HTTP status codes and the MCP
 * layer to tool errors, so services stay transport-agnostic.
 */
export type AppErrorCode =
  | 'not_found'
  | 'conflict'
  | 'validation_error'
  | 'cost_cap_exceeded'
  | 'no_engines_available'
  | 'unauthorized';

const HTTP_STATUS: Record<AppErrorCode, number> = {
  not_found: 404,
  conflict: 409,
  validation_error: 400,
  cost_cap_exceeded: 422,
  no_engines_available: 422,
  unauthorized: 401,
};

export class AppError extends Error {
  constructor(
    public readonly code: AppErrorCode,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }

  get httpStatus(): number {
    return HTTP_STATUS[this.code];
  }
}
