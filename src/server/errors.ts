export class AppError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

/** One shared body for "does not exist" and "you may not know it exists". */
export const notFound = () => new AppError(404, 'NOT_FOUND', 'Not found.');
export const forbidden = (message = 'You do not have permission to do that.') =>
  new AppError(403, 'FORBIDDEN', message);
export const unauthorized = () => new AppError(401, 'UNAUTHENTICATED', 'Please sign in.');
export const badRequest = (message: string, code = 'INVALID_REQUEST') => new AppError(400, code, message);
export const conflict = (message: string, code = 'CONFLICT') => new AppError(409, code, message);
