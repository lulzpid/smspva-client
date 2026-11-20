import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import {
  AbortedError,
  ApiError,
  ConcurrencyLimitError,
  InvalidKeyError,
  KarmaBanError,
  ModemBusyError,
  NumberUnavailableError,
  RateLimitedError,
  SmsAlreadyReceivedError,
  SERVICE_CODES,
  SmspvaClient,
  SmsNotFoundError,
  TimeoutError,
  TransportError,
} from '../src/index.js'

const service = SERVICE_CODES.zoho

type Reply = Response | Error | string

const json = (body: unknown) => Response.json(body, {status: 200, headers: {'content-type': 'application/json'}})

const stubFetch = (...replies: Reply[]) => {
  const queue = [...replies]
  return vi.fn<(input: URL | RequestInfo, init?: RequestInit) => Promise<Response>>(async () => {
    const next = queue.shift()
    if (next === undefined) {
      throw new Error('fetch called more times than stubbed')
    }

    if (next instanceof Error) {
      throw next
    }

    return typeof next === 'string' ? new Response(next, {status: 200}) : next
  })
}

const makeClient = (fetch: typeof globalThis.fetch, extra: Record<string, unknown> = {}) =>
  new SmspvaClient({key: 'test-key', fetch, retryDelayMs: 1, ...extra})

const requestedUrl = (fetch: ReturnType<typeof stubFetch>, call = 0) => new URL(String(fetch.mock.calls[call]![0]))

describe('construction', () => {
  afterEach(() => {
    delete process.env.SMSPVA_KEY
  })

  it('defaults the key to SMSPVA_KEY', async () => {
    process.env.SMSPVA_KEY = 'env-key'
    const fetch = stubFetch(json({response: '1', balance: '3.50'}))
    const client = new SmspvaClient({fetch})

    await client.getBalance()
    expect(requestedUrl(fetch).searchParams.get('apikey')).toBe('env-key')
  })

  it('throws when no key is available', () => {
    expect(() => new SmspvaClient()).toThrow(InvalidKeyError)
  })
})

describe('requests', () => {
  it('sends the documented method and parameter names', async () => {
    const fetch = stubFetch(json({response: '1', id: '42', number: '9871234567'}))
    const client = makeClient(fetch)

    await expect(client.getNumber({service, country: 'UK'})).resolves.toEqual({id: '42', number: '9871234567'})

    const url = requestedUrl(fetch)
    expect(url.pathname).toBe('/priemnik.php')
    expect(url.searchParams.get('metod')).toBe('get_number')
    expect(url.searchParams.get('service')).toBe('opt93')
    expect(url.searchParams.get('country')).toBe('UK')
  })

  it('falls back to the client country', async () => {
    const fetch = stubFetch(json({response: '1', id: '1', number: '555'}))
    await makeClient(fetch, {country: 'DE'}).getNumber({service})

    expect(requestedUrl(fetch).searchParams.get('country')).toBe('DE')
  })

  it('parses balance as a number', async () => {
    const fetch = stubFetch(json({response: '1', balance: '1.4140'}))
    await expect(makeClient(fetch).getBalance()).resolves.toBeCloseTo(1.414)
  })

  it('accepts the misspelled `responce` field', async () => {
    const fetch = stubFetch(json({responce: '1', number: '', id: '9'}))
    await expect(makeClient(fetch).ban({id: '9', service})).resolves.toBeUndefined()
  })

  it('validates the response body', async () => {
    const fetch = stubFetch(json({response: '1'}))
    await expect(makeClient(fetch).get2fa('SECRET')).rejects.toBeInstanceOf(ApiError)
  })

  it('returns the 2FA code', async () => {
    const fetch = stubFetch(json({response: 1, code2fa: '723152', secret: 'S', tonew: 24}))
    await expect(makeClient(fetch).get2fa('S')).resolves.toEqual({code: '723152', secret: 'S', secondsUntilNew: 24})
  })

  it('reports a failed redirect', async () => {
    const fetch = stubFetch(json({responce: 3, forwarding: 'wrong_number_format'}))
    await expect(makeClient(fetch).redirect({id: '1', service, number: '1'})).resolves.toBe(false)
  })
})

describe('error mapping', () => {
  const cases: Array<[string, () => unknown]> = [
    ['5', () => RateLimitedError],
    ['6', () => KarmaBanError],
    ['7', () => ConcurrencyLimitError],
    ['2', () => NumberUnavailableError],
  ]

  for (const [response, expected] of cases) {
    it(`maps response ${response} to ${(expected() as {name: string}).name}`, async () => {
      const fetch = stubFetch(json({response}))
      await expect(makeClient(fetch).getNumber({service})).rejects.toBeInstanceOf(expected())
    })
  }

  it('maps a plain-text invalid key body', async () => {
    const fetch = stubFetch('API KEY NOT FOUND!')
    await expect(makeClient(fetch).getBalance()).rejects.toBeInstanceOf(InvalidKeyError)
  })

  it('maps modem_busy', async () => {
    const fetch = stubFetch(json({response: 'modem_busy', error_msg: 'busy'}))
    await expect(makeClient(fetch).checkNumber({number: '1', service})).rejects.toBeInstanceOf(ModemBusyError)
  })

  it('maps an unknown error message to ApiError', async () => {
    const fetch = stubFetch(json({response: 'error', error_msg: 'Произошла неизвестная ошибка.'}))
    await expect(makeClient(fetch).getBalance()).rejects.toBeInstanceOf(ApiError)
  })

  it('wraps non-JSON bodies as transport errors', async () => {
    const fetch = stubFetch('<html>gateway</html>')
    await expect(makeClient(fetch).getBalance()).rejects.toBeInstanceOf(TransportError)
  })

  it('wraps a rejected fetch', async () => {
    const fetch = stubFetch(new TypeError('fetch failed'))
    await expect(makeClient(fetch, {retries: 0}).getBalance()).rejects.toBeInstanceOf(TransportError)
  })
})

describe('retries', () => {
  it('retries idempotent calls', async () => {
    const fetch = stubFetch(new TypeError('socket hang up'), json({response: '1', balance: '2.00'}))
    await expect(makeClient(fetch).getBalance()).resolves.toBeCloseTo(2)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('does not retry an order placement', async () => {
    const fetch = stubFetch(new TypeError('socket hang up'))
    await expect(makeClient(fetch).getNumber({service})).rejects.toBeInstanceOf(TransportError)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('gives up after the retry budget', async () => {
    const fetch = stubFetch(new TypeError('a'), new TypeError('b'), new TypeError('c'))
    await expect(makeClient(fetch, {retries: 2}).getBalance()).rejects.toBeInstanceOf(TransportError)
    expect(fetch).toHaveBeenCalledTimes(3)
  })
})

describe('SMS', () => {
  it('returns a received code', async () => {
    const fetch = stubFetch(json({response: '1', sms: '234562'}))
    await expect(makeClient(fetch).getSms({id: '1', service})).resolves.toEqual({status: 'received', code: '234562'})
  })

  it('treats an empty slot as pending', async () => {
    const fetch = stubFetch(json({response: '2', sms: null}))
    await expect(makeClient(fetch).getSms({id: '1', service})).resolves.toEqual({status: 'pending'})
  })

  it('treats an expired order as pending', async () => {
    const fetch = stubFetch(json({response: '3'}))
    await expect(makeClient(fetch).getSms({id: '1', service})).resolves.toEqual({status: 'pending'})
  })

  it('asks for a re-SMS when resend is set', async () => {
    const fetch = stubFetch(json({response: '2'}))
    await makeClient(fetch).getSms({id: '1', service, resend: true})

    expect(requestedUrl(fetch).searchParams.get('sms')).toBe('sms')
  })
})

describe('waitForSms', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('polls until the code arrives', async () => {
    const fetch = stubFetch(json({response: '2', sms: null}), json({response: '1', sms: '111222'}))
    const onPoll = vi.fn<(poll: {status: string}, elapsed: number) => void>()
    const client = makeClient(fetch)

    const promise = client.waitForSms({id: '1', service, intervalMs: 20_000, onPoll})
    await vi.advanceTimersByTimeAsync(20_000)

    await expect(promise).resolves.toBe('111222')
    expect(onPoll).toHaveBeenCalledTimes(2)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('gives up when the window closes', async () => {
    const fetch = stubFetch(json({response: '2'}), json({response: '2'}), json({response: '2'}))
    const client = makeClient(fetch)

    const promise = client.waitForSms({id: '1', service, intervalMs: 20_000, timeoutMs: 40_000})
    const assertion = expect(promise).rejects.toBeInstanceOf(SmsNotFoundError)
    await vi.advanceTimersByTimeAsync(60_000)

    await assertion
  })
})

describe('helpers', () => {
  it('waitForNumber retries while numbers are taken', async () => {
    vi.useFakeTimers()
    const fetch = stubFetch(json({response: '2'}), json({response: '1', id: '2', number: '555'}))
    const promise = makeClient(fetch).waitForNumber({service, intervalMs: 60_000})
    await vi.advanceTimersByTimeAsync(60_000)

    await expect(promise).resolves.toEqual({id: '2', number: '555'})
    vi.useRealTimers()
  })

  it('waitForNumber gives up after its retries', async () => {
    const fetch = stubFetch(json({response: '2'}), json({response: '2'}))
    const promise = makeClient(fetch).waitForNumber({service, retries: 1, intervalMs: 1})
    const assertion = expect(promise).rejects.toBeInstanceOf(NumberUnavailableError)

    await assertion
  })

  it('honours an already aborted signal', async () => {
    const fetch = stubFetch(json({response: '1', balance: '1'}))
    const client = makeClient(fetch, {signal: AbortSignal.abort()})

    await expect(client.waitForSms({id: '1', service})).rejects.toBeInstanceOf(AbortedError)
  })

  it('honours the timeout', async () => {
    const fetch = vi.fn(
      async (_url: URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'))
          })
        }),
    )
    await expect(makeClient(fetch as never, {timeoutMs: 5}).getBalance()).rejects.toBeInstanceOf(TimeoutError)
  })

  it('exposes the country table', () => {
    expect(SmspvaClient.countries.US).toBe('United States')
  })
})

describe('remaining methods', () => {
  it('clears SMS', async () => {
    const fetch = stubFetch(json({responce: '1', clearsms: 'ok'}))
    await expect(makeClient(fetch).clearSms({id: '1', service})).resolves.toBe(true)
  })

  it('reports a failed clear', async () => {
    const fetch = stubFetch(json({responce: '2', clearsms: 'non_ok'}))
    await expect(makeClient(fetch).clearSms({id: '1', service})).resolves.toBe(false)
  })

  it('checks a number', async () => {
    const fetch = stubFetch(json({responce: 'ok', number: '9685156912', id: 25_623}))
    await expect(makeClient(fetch).checkNumber({number: '9685156912', service})).resolves.toEqual({id: '25623'})
  })

  it('reads the SIM balance', async () => {
    const fetch = stubFetch(json({responce: 1, amount: 0}))
    await expect(makeClient(fetch).getSimBalance({id: '1', service})).resolves.toBe(0)
  })

  it('rejects an unreadable SIM balance', async () => {
    const fetch = stubFetch(json({response: 2, amount: 'error_amount'}))
    await expect(makeClient(fetch).getSimBalance({id: '1', service})).rejects.toBeInstanceOf(ApiError)
  })

  it('confirms a redirect', async () => {
    const fetch = stubFetch(json({responce: 1, forwarding: 'ok'}))
    await expect(makeClient(fetch).redirect({id: '1', service, number: '9869788422'})).resolves.toBe(true)
  })

  it('passes the operator through', async () => {
    const fetch = stubFetch(json({response: '1', id: '1', number: '555'}))
    await makeClient(fetch).getNumber({service, operator: 'MTS_RU'})

    expect(requestedUrl(fetch).searchParams.get('operator')).toBe('MTS_RU')
  })

  it('flags an already-consumed code', async () => {
    const fetch = stubFetch(json({response: '4'}))
    await expect(makeClient(fetch).getSms({id: '1', service})).rejects.toBeInstanceOf(SmsAlreadyReceivedError)
  })

  it('wraps an empty body', async () => {
    const fetch = stubFetch('')
    await expect(makeClient(fetch).getBalance()).rejects.toBeInstanceOf(TransportError)
  })

  it('rejects a non-2xx status', async () => {
    const fetch = stubFetch(new Response('nope', {status: 502}))
    await expect(makeClient(fetch, {retries: 0}).getBalance()).rejects.toBeInstanceOf(TransportError)
  })

  it('releases a number with deny', async () => {
    const fetch = stubFetch(json({responce: '1', id: 25_623}))
    await expect(makeClient(fetch).deny({id: '1', service})).resolves.toBeUndefined()
  })

  it('survives a body without a status field', async () => {
    const fetch = stubFetch(json({balance: '4'}))
    await expect(makeClient(fetch).getBalance()).resolves.toBe(4)
  })
})
