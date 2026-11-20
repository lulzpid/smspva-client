import {z} from 'zod'
import {
  AbortedError,
  ApiError,
  InvalidKeyError,
  ModemBusyError,
  TimeoutError,
  TransportError,
  errorFromResponse,
} from './errors.js'

type RequestSettings = {
  baseUrl: string
  key: string
  timeoutMs: number
  retries: number
  retryDelayMs: number
  fetch: typeof globalThis.fetch
  signal?: AbortSignal
  userAgent: string
}

type RequestInit_ = {
  schema: z.ZodType
  /** Safe to repeat after a transport failure. Order-placing calls are not. */
  idempotent?: boolean
  /**
   `error` (default) raises on the vendor's numeric failure codes. `value` returns
   them, for methods where the caller reads the code itself.
   */
  codes?: 'error' | 'value'
}

export const sleep = async (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new AbortedError({cause: signal?.reason}))
      return
    }

    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)

    const onAbort = () => {
      clearTimeout(timer)
      reject(new AbortedError({cause: signal?.reason}))
    }

    signal?.addEventListener('abort', onAbort, {once: true})
  })

const toEnvelope = (body: unknown) => {
  if (typeof body !== 'object' || body === null) {
    return {response: undefined, errorMessage: undefined}
  }

  const record = body as Record<string, unknown>
  const raw = record.response ?? record.responce
  const errorMessage = [record.error_msg, record.not_number].find((value) => typeof value === 'string') as
    string | undefined
  return {response: raw === undefined ? undefined : String(raw), errorMessage}
}

export const createRequester = (settings: RequestSettings) => {
  const send = async (method: string, parameters: Record<string, string | undefined>, init: RequestInit_) => {
    const url = new URL(settings.baseUrl)
    url.searchParams.set('metod', method)
    url.searchParams.set('apikey', settings.key)
    for (const [name, value] of Object.entries(parameters)) {
      if (value !== undefined && value !== '') {
        url.searchParams.set(name, value)
      }
    }

    const attempts = init.idempotent ? settings.retries + 1 : 1
    let lastError: unknown

    for (let attempt = 0; attempt < attempts; attempt++) {
      if (attempt > 0) {
        await sleep(settings.retryDelayMs * attempt, settings.signal)
      }

      const timeout = AbortSignal.timeout(settings.timeoutMs)
      const signal = settings.signal ? AbortSignal.any([settings.signal, timeout]) : timeout

      try {
        const res = await settings.fetch(url, {
          signal,
          headers: {'user-agent': settings.userAgent, accept: 'application/json'},
        })

        if (!res.ok) {
          throw new TransportError(`SMSPVA returned HTTP ${res.status}.`, {responseCode: String(res.status)})
        }

        const text = await res.text()
        let body: unknown
        try {
          body = JSON.parse(text)
        } catch {
          throw nonJsonError(text)
        }

        if (settings.signal?.aborted) {
          throw new AbortedError({cause: settings.signal.reason})
        }

        return check(body, init.schema, init.codes ?? 'error')
      } catch (error) {
        if (error instanceof AbortedError) {
          throw error
        }

        if (settings.signal?.aborted) {
          throw new AbortedError({cause: settings.signal.reason})
        }

        if (timeout.aborted) {
          lastError = new TimeoutError({cause: error})
        } else if (error instanceof TransportError) {
          lastError = error
        } else if (isClientError(error)) {
          throw error
        } else {
          lastError = new TransportError((error as Error).message, {cause: error})
        }
      }
    }

    throw lastError
  }

  return send
}

const isClientError = (error: unknown) =>
  error instanceof ApiError || (error instanceof Error && error.name !== 'TypeError' && 'code' in error)

/** An invalid key answers with plain text ("API KEY NOT FOUND!") rather than JSON. */
const nonJsonError = (text: string) => {
  const trimmed = text.trim()
  if (!trimmed) {
    return new TransportError('SMSPVA returned an empty body.')
  }

  const error = errorFromResponse('error', trimmed)
  return error instanceof InvalidKeyError || !(error instanceof ApiError)
    ? error
    : new TransportError(`SMSPVA returned a non-JSON body: ${trimmed.slice(0, 120)}`, {errorMessage: trimmed})
}

const check = (body: unknown, schema: z.ZodType, codes: 'error' | 'value') => {
  const {response, errorMessage} = toEnvelope(body)

  if (response === 'error') {
    throw errorFromResponse('error', errorMessage)
  }

  if (response === 'modem_busy') {
    throw new ModemBusyError({responseCode: response, errorMessage})
  }

  if (codes === 'error' && response !== undefined && ['2', '3', '4', '5', '6', '7'].includes(response)) {
    throw errorFromResponse(response, errorMessage)
  }

  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    throw new ApiError(`Unexpected SMSPVA response: ${z.prettifyError(parsed.error)}`, {responseCode: response})
  }

  return parsed.data
}
