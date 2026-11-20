import type {CountryCode} from './countries.js'
import type {ServiceCode} from './services.js'

/** Options accepted by {@link SmspvaClient}. */
export type SmspvaClientOptions = {
  /** API key. Defaults to `process.env.SMSPVA_KEY`. */
  key?: string
  /** Country used when a call omits one. Defaults to `US`. */
  country?: CountryCode
  /** Base endpoint. Defaults to the documented `priemnik.php`. */
  baseUrl?: string
  /** Per-request timeout in milliseconds. Defaults to 30000. */
  timeoutMs?: number
  /** Transport retries for idempotent calls. Defaults to 2. */
  retries?: number
  /** Base delay between transport retries in milliseconds. Defaults to 500. */
  retryDelayMs?: number
  /** Aborts every request the client makes. */
  signal?: AbortSignal
  /** Custom fetch implementation, mainly for tests and proxies. */
  fetch?: typeof globalThis.fetch
}

/** One ordered number. `id` addresses the order for every later call. */
export type NumberOrder = {
  id: string
  number: string
}

/** Result of a single `getSms` poll. */
export type SmsPoll = {status: 'received'; code: string} | {status: 'pending'}

/** Options for {@link SmspvaClient.waitForSms}. */
export type WaitForSmsOptions = {
  id: string
  service: ServiceCode
  country?: CountryCode
  /** Poll interval in milliseconds. Defaults to 20000, as the vendor requires. */
  intervalMs?: number
  /** Give up after this long. Defaults to 600000, the vendor's 10 minute window. */
  timeoutMs?: number
  signal?: AbortSignal
  /** Called between polls, after each pending result. */
  onPoll?: (poll: SmsPoll, elapsedMs: number) => void
}

/** Parameters shared by the order-scoped calls. */
export type OrderRef = {
  id: string
  service: ServiceCode
  country?: CountryCode
}

/** 2FA code generated from a TOTP secret. */
export type TwoFactorCode = {
  code: string
  secret: string
  /** Seconds until the code rotates. */
  secondsUntilNew?: number
}

export {type CountryCode} from './countries.js'
export {type ServiceCode} from './services.js'
