import type {z} from 'zod'
import {COUNTRIES, type CountryCode} from './countries.js'
import {
  AbortedError,
  ApiError,
  InvalidKeyError,
  NumberUnavailableError,
  SmspvaError,
  SmsAlreadyReceivedError,
  SmsNotFoundError,
} from './errors.js'
import {createRequester, sleep} from './request.js'
import {
  balanceResponse,
  numberResponse,
  plainResponse,
  proverkaResponse,
  redirectResponse,
  simBalanceResponse,
  smsResponse,
  twoFactorResponse,
} from './schemas.js'
import type {ServiceCode} from './services.js'
import type {NumberOrder, OrderRef, SmspvaClientOptions, SmsPoll, TwoFactorCode, WaitForSmsOptions} from './types.js'

export const DEFAULT_BASE_URL = 'https://smspva.com/priemnik.php'
const PACKAGE = '@nicoandmee/smspva-client'

const assertService = (service: ServiceCode | undefined): string => {
  if (typeof service !== 'string' || service.length === 0) {
    throw new SmspvaError('bad_request', 'A service code is required, for example SERVICE_CODES.venmo.')
  }

  return service
}

/**
 Client for the SMSPVA SMS-activation API.
 
 @example
 const client = new SmspvaClient({key: process.env.SMSPVA_KEY})
 const order = await client.getNumber({service: SERVICE_CODES.venmo})
 const code = await client.waitForSms({id: order.id, service: SERVICE_CODES.venmo})
 */
export class SmspvaClient {
  readonly #send: ReturnType<typeof createRequester>
  readonly #country: CountryCode
  readonly #signal: AbortSignal | undefined

  constructor(options: SmspvaClientOptions = {}) {
    const key = options.key ?? process.env.SMSPVA_KEY
    if (!key) {
      throw new InvalidKeyError({errorMessage: 'No API key: pass `key` or set SMSPVA_KEY.'})
    }

    this.#country = options.country ?? 'US'
    this.#signal = options.signal
    this.#send = createRequester({
      baseUrl: options.baseUrl ?? DEFAULT_BASE_URL,
      key,
      timeoutMs: options.timeoutMs ?? 30_000,
      retries: options.retries ?? 2,
      retryDelayMs: options.retryDelayMs ?? 500,
      fetch: options.fetch ?? globalThis.fetch,
      signal: options.signal,
      userAgent: `${PACKAGE} (+https://git.sr.ht/~nicoandmee/smspva-client)`,
    })
  }

  /** Account balance. `opt4` is the Mail.ru slot the docs use for this call. */
  async getBalance(service: ServiceCode = 'opt4'): Promise<number> {
    const body = await this.#send(
      'get_balance',
      {service: assertService(service)},
      {schema: balanceResponse, idempotent: true},
    )
    return (body as z.infer<typeof balanceResponse>).balance
  }

  /** Orders a number. Throws {@link NumberUnavailableError} when every number is taken. */
  async getNumber(options: {
    service: ServiceCode
    country?: CountryCode
    operator?: string
    number?: string
  }): Promise<NumberOrder> {
    const {service, country = this.#country, operator, number} = options
    const body = await this.#send(
      'get_number',
      {service: assertService(service), country, operator, number},
      {schema: numberResponse},
    )
    const parsed = body as z.infer<typeof numberResponse>

    if (!parsed.number) {
      throw new NumberUnavailableError({responseCode: '2'})
    }

    return {id: parsed.id, number: parsed.number}
  }

  /**
   Orders a number, waiting out the vendor's 60 second cool-off while every number
   for the service is taken.
   */
  async waitForNumber(options: {
    service: ServiceCode
    country?: CountryCode
    operator?: string
    retries?: number
    intervalMs?: number
    signal?: AbortSignal
  }): Promise<NumberOrder> {
    const {retries = 20, intervalMs = 60_000, ...orderOptions} = options
    let attempts = 0

    for (;;) {
      this.#assertLive(options.signal)
      try {
        return await this.getNumber(orderOptions)
      } catch (error) {
        if (!(error instanceof NumberUnavailableError) || attempts >= retries) {
          throw error
        }

        attempts++
        await sleep(intervalMs, options.signal)
      }
    }
  }

  /** One SMS poll. Returns `pending` while the code has not arrived. */
  async getSms(options: OrderRef & {resend?: boolean}): Promise<SmsPoll> {
    const {id, service, country = this.#country, resend} = options

    const body = await this.#send(
      'get_sms',
      {id, service: assertService(service), country, sms: resend ? 'sms' : undefined},
      {schema: smsResponse, idempotent: true, codes: 'value'},
    )
    const parsed = body as z.infer<typeof smsResponse>

    // 2 = nothing yet, 3 = unknown order or expired window, 4 = the code was already handed out.
    if (parsed.response === '4' && !parsed.sms) {
      throw new SmsAlreadyReceivedError({responseCode: '4'})
    }

    if (parsed.sms) {
      return {status: 'received', code: parsed.sms}
    }

    return {status: 'pending'}
  }

  /**
   Polls `getSms` every 20 seconds until the code arrives or the 10 minute window
   closes. The interval is the vendor's, not a preference: faster polls are ignored.
   */
  async waitForSms(options: WaitForSmsOptions): Promise<string> {
    const {intervalMs = 20_000, timeoutMs = 600_000, onPoll, signal, ...orderRef} = options
    const started = Date.now()

    for (;;) {
      this.#assertLive(signal)

      const poll = await this.getSms(orderRef)
      const elapsed = Date.now() - started
      onPoll?.(poll, elapsed)

      if (poll.status === 'received') {
        return poll.code
      }

      if (elapsed + intervalMs > timeoutMs) {
        throw new SmsNotFoundError({errorMessage: `No SMS within ${timeoutMs}ms.`})
      }

      await sleep(intervalMs, signal)
    }
  }

  /** Reports the number back as used (bans it). */
  async ban(options: OrderRef): Promise<void> {
    const {id, service, country = this.#country} = options
    await this.#send('ban', {id, service: assertService(service), country}, {schema: plainResponse, codes: 'value'})
  }

  /** Cancels the order and releases the number. */
  async deny(options: OrderRef): Promise<void> {
    const {id, service, country = this.#country} = options
    await this.#send('denial', {id, service: assertService(service), country}, {schema: plainResponse, codes: 'value'})
  }

  /** Clears previous SMS on the number so a fresh code can arrive. */
  async clearSms(options: {id: string; service: ServiceCode}): Promise<boolean> {
    const body = await this.#send(
      'get_clearsms',
      {id: options.id, service: assertService(options.service)},
      {schema: plainResponse, idempotent: true, codes: 'value'},
    )
    return (body as {clearsms?: string}).clearsms === 'ok'
  }

  /** Checks whether a number already ordered for the service is reusable. Returns the order id. */
  async checkNumber(options: {number: string; service: ServiceCode}): Promise<{id?: string}> {
    const body = await this.#send(
      'get_proverka',
      {number: options.number, service: assertService(options.service)},
      {schema: proverkaResponse, idempotent: true, codes: 'value'},
    )
    const parsed = body as z.infer<typeof proverkaResponse>
    return {id: parsed.id}
  }

  /** SIM balance for the Avito forwarding service. */
  async getSimBalance(options: {id: string; service: ServiceCode}): Promise<number> {
    const body = await this.#send(
      'balance_sim',
      {id: options.id, service: assertService(options.service)},
      {schema: simBalanceResponse, idempotent: true, codes: 'value'},
    )
    const {amount} = body as z.infer<typeof simBalanceResponse>
    if (Number.isNaN(amount)) {
      throw new ApiError('SMSPVA did not return a SIM balance.', {responseCode: '2'})
    }

    return amount
  }

  /** Enables call forwarding to `number` for the Avito forwarding service. */
  async redirect(options: {id: string; service: ServiceCode; number: string}): Promise<boolean> {
    const body = await this.#send(
      'redirect',
      {id: options.id, service: assertService(options.service), number_redirect: options.number},
      {schema: redirectResponse, codes: 'value'},
    )
    return (body as z.infer<typeof redirectResponse>).forwarding === 'ok'
  }

  /** Generates the current TOTP code for a shared 2FA secret. */
  async get2fa(secret: string): Promise<TwoFactorCode> {
    const body = await this.#send('get_2fa', {secret}, {schema: twoFactorResponse, idempotent: true})
    const parsed = body as z.infer<typeof twoFactorResponse>
    if (!parsed.code2fa) {
      throw new ApiError('SMSPVA returned no 2FA code.')
    }

    return {code: parsed.code2fa, secret: parsed.secret ?? secret, secondsUntilNew: parsed.tonew}
  }

  #assertLive(signal?: AbortSignal) {
    const aborted = signal ?? this.#signal
    if (aborted?.aborted) {
      throw new AbortedError({cause: aborted.reason})
    }
  }

  /** Public country list, useful for narrowing a `CountryCode`. */
  static get countries(): typeof COUNTRIES {
    return COUNTRIES
  }
}
