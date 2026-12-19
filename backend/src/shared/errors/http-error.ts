export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly details?: unknown
  ) {
    super(message);
    this.name = 'HttpError';
  }

  static badRequest(message = 'Bad request', details?: unknown) {
    return new HttpError(400, message, details);
  }

  static unauthorized(message = 'Unauthorized') {
    return new HttpError(401, message);
  }

  static forbidden(message = 'Forbidden') {
    return new HttpError(403, message);
  }

  static notFound(message = 'Not found') {
    return new HttpError(404, message);
  }

  static tooManyRequests(message = 'Too many requests', details?: unknown) {
    return new HttpError(429, message, details);
  }

  static serviceUnavailable(message = 'Service unavailable', details?: unknown) {
    return new HttpError(503, message, details);
  }

  static conflict(message = 'Conflict', details?: unknown) {
    return new HttpError(409, message, details);
  }

  /** Внешний сервис (ИИ-провайдер и т.п.) ответил ошибкой или не ответил */
  static badGateway(message = 'Bad gateway', details?: unknown) {
    return new HttpError(502, message, details);
  }
}
