// Error taxonomy. The vendor signals failure with a `response` code or a free-text
// `error_msg`; both are mapped onto named classes so callers can branch on `code`.

export type SmspvaErrorCode =
  | 'invalid_key'
  | 'insufficient_funds'
  | 'rate_limited'
  | 'karma_ban'
  | 'concurrency_limit'
  | 'number_unavailable'
  | 'sms_not_found'
  | 'sms_already_received'
  | 'modem_busy'
  | 'bad_request'
  | 'api_error'
  | 'transport'
  | 'timeout'
  | 'aborted'

export type SmspvaErrorOptions = {
  responseCode?: string
  errorMessage?: string
  cause?: unknown
}

/** Base class for every failure raised by this library. */
export class SmspvaError extends Error {
  readonly code: SmspvaErrorCode
  readonly responseCode?: string
  readonly errorMessage?: string

  constructor(code: SmspvaErrorCode, message: string, options: SmspvaErrorOptions = {}) {
    super(message, {cause: options.cause})
    this.name = new.target.name
    this.code = code
    this.responseCode = options.responseCode
    this.errorMessage = options.errorMessage
  }
}

/** The API key was missing, wrong, or revoked. */
export class InvalidKeyError extends SmspvaError {
  constructor(options: SmspvaErrorOptions = {}) {
    super('invalid_key', 'SMSPVA rejected the API key.', options)
  }
}

/** Account balance is too low to place the order. */
export class InsufficientFundsError extends SmspvaError {
  constructor(options: SmspvaErrorOptions = {}) {
    super('insufficient_funds', 'SMSPVA account balance is too low.', options)
  }
}

/** More than 100 requests in one second. */
export class RateLimitedError extends SmspvaError {
  constructor(options: SmspvaErrorOptions = {}) {
    super('rate_limited', 'SMSPVA rate limit exceeded (100 requests/second).', options)
  }
}

/** Too many failed activations; the account is benched for ten minutes. */
export class KarmaBanError extends SmspvaError {
  constructor(options: SmspvaErrorOptions = {}) {
    super('karma_ban', 'SMSPVA banned the account for 10 minutes after negative karma.', options)
  }
}

/** Too many orders open at once. */
export class ConcurrencyLimitError extends SmspvaError {
  constructor(options: SmspvaErrorOptions = {}) {
    super('concurrency_limit', 'SMSPVA concurrent stream limit reached.', options)
  }
}

/** No number is free for that service and country right now; retry in ~60s. */
export class NumberUnavailableError extends SmspvaError {
  constructor(options: SmspvaErrorOptions = {}) {
    super('number_unavailable', 'No number available for that service and country.', options)
  }
}

/** The order id is unknown, or the 10 minute SMS window expired. */
export class SmsNotFoundError extends SmspvaError {
  constructor(options: SmspvaErrorOptions = {}) {
    super('sms_not_found', 'No SMS for that order id (unknown id, or the 10 minute window expired).', options)
  }
}

/** A code already arrived and was consumed by an earlier poll. */
export class SmsAlreadyReceivedError extends SmspvaError {
  constructor(options: SmspvaErrorOptions = {}) {
    super('sms_already_received', 'The SMS code was already returned by an earlier request.', options)
  }
}

/** The GSM modem for that number is busy. */
export class ModemBusyError extends SmspvaError {
  constructor(options: SmspvaErrorOptions = {}) {
    super('modem_busy', 'SMSPVA modem is busy; retry in about 5 minutes.', options)
  }
}

/** Bad parameters or unknown method. */
export class BadRequestError extends SmspvaError {
  constructor(message: string, options: SmspvaErrorOptions = {}) {
    super('bad_request', message, options)
  }
}

/** Any other error the vendor returned. */
export class ApiError extends SmspvaError {
  constructor(message: string, options: SmspvaErrorOptions = {}) {
    super('api_error', message, options)
  }
}

/** The request never completed: DNS, TLS, socket, non-JSON body. */
export class TransportError extends SmspvaError {
  constructor(message: string, options: SmspvaErrorOptions = {}) {
    super('transport', message, options)
  }
}

/** The request exceeded `timeoutMs`. */
export class TimeoutError extends SmspvaError {
  constructor(options: SmspvaErrorOptions = {}) {
    super('timeout', 'SMSPVA request timed out.', options)
  }
}

/** The caller aborted via `signal`. */
export class AbortedError extends SmspvaError {
  constructor(options: SmspvaErrorOptions = {}) {
    super('aborted', 'SMSPVA request aborted.', options)
  }
}

type ErrorFactory = (options: SmspvaErrorOptions) => SmspvaError

const byResponseCode: Record<string, ErrorFactory> = {
  '2': (options) => new NumberUnavailableError(options),
  '3': (options) => new SmsNotFoundError(options),
  '4': (options) => new SmsAlreadyReceivedError(options),
  '5': (options) => new RateLimitedError(options),
  '6': (options) => new KarmaBanError(options),
  '7': (options) => new ConcurrencyLimitError(options),
}

// The vendor mixes English and Russian free text; match on both.
const byMessage: Array<[RegExp, ErrorFactory]> = [
  [/api ?key/iv, (options) => new InvalidKeyError(options)],
  [/недостаточно средств|insufficient funds/iv, (options) => new InsufficientFundsError(options)],
  [/превышено количество попыток/iv, (options) => new RateLimitedError(options)],
  [/modem/iv, (options) => new ModemBusyError(options)],
  [
    /неверный запрос|invalid request|unknown command/iv,
    (options) => new BadRequestError('SMSPVA rejected the request parameters.', options),
  ],
]

export const errorFromResponse = (responseCode: string, errorMessage?: string): SmspvaError => {
  const options: SmspvaErrorOptions = {responseCode, errorMessage}
  const byCode = byResponseCode[responseCode]
  if (byCode) {
    return byCode(options)
  }

  if (errorMessage) {
    for (const [pattern, create] of byMessage) {
      if (pattern.test(errorMessage)) {
        return create(options)
      }
    }
  }

  return new ApiError(
    errorMessage ? `SMSPVA error: ${errorMessage}` : `SMSPVA error (response ${responseCode}).`,
    options,
  )
}
