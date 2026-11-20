# smspva-client

Typed Node.js client for the [SMSPVA](https://smspva.com) SMS-activation API.

SMSPVA rents numbers from mobile device farms. You order one, a third-party site sends it an
SMS, and you read the code back. This package wraps that flow with the method and parameter names
the API actually documents, validates every response, and maps the vendor's failure codes onto
named error classes.

## Install

```sh
aube add @nicoandmee/smspva-client
```

The package sits on a private registry, so installing needs a token in `~/.npmrc-auth`; see the
comment in `.npmrc`. Node 22+. ESM only.

## Usage

```ts
import {SERVICE_CODES, SmspvaClient, SmsNotFoundError} from '@nicoandmee/smspva-client'

const client = new SmspvaClient({key: process.env.SMSPVA_KEY})

const order = await client.getNumber({service: SERVICE_CODES.google_youtube_gmail, country: 'UK'})

try {
  const code = await client.waitForSms({id: order.id, service: SERVICE_CODES.google_youtube_gmail})
  console.log(code)
} catch (error) {
  if (error instanceof SmsNotFoundError) await client.ban({id: order.id, service})
  throw error
}
```

The key defaults to `SMSPVA_KEY`, so `new SmspvaClient()` works with the environment set. Bootstrap
a `.env` with `node --env-file=.env` (see `.env.example`).

## API

| Method                                               | Endpoint       | Behaviour                                        |
| ---------------------------------------------------- | -------------- | ------------------------------------------------ |
| `getBalance(service?)`                               | `get_balance`  | Account balance.                                 |
| `getNumber({service, country?, operator?, number?})` | `get_number`   | Orders a number.                                 |
| `waitForNumber(options)`                             | `get_number`   | Retries every 60s while numbers are taken.       |
| `getSms({id, service, resend?})`                     | `get_sms`      | Single poll, returns `received` or `pending`.    |
| `waitForSms(options)`                                | `get_sms`      | Polls every 20s for up to 10 minutes.            |
| `ban({id, service})`                                 | `ban`          | Reports the number as used.                      |
| `deny({id, service})`                                | `denial`       | Releases the number and cancels the order.       |
| `clearSms({id, service})`                            | `get_clearsms` | Clears earlier SMS so a new code can arrive.     |
| `checkNumber({number, service})`                     | `get_proverka` | Reuses a number already ordered for the service. |
| `getSimBalance({id, service})`                       | `balance_sim`  | SIM credit, Avito forwarding only.               |
| `redirect({id, service, number})`                    | `redirect`     | Enables call forwarding, Avito forwarding only.  |
| `get2fa(secret)`                                     | `get_2fa`      | Current TOTP code for a shared secret.           |

`SERVICE_CODES` and `COUNTRIES` carry the vendor's own code tables, so calls are checked at compile
time. `aubr services:update` re-scrapes them from the API page when the vendor changes something.

Client options: `key`, `country` (default `US`), `baseUrl`, `timeoutMs` (30s), `retries` (2, only
for idempotent calls), `retryDelayMs`, `signal`, `fetch`.

## Errors

Everything thrown extends `SmspvaError` and carries a `code`:

`invalid_key`, `insufficient_funds`, `rate_limited`, `karma_ban`, `concurrency_limit`,
`number_unavailable`, `sms_not_found`, `sms_already_received`, `modem_busy`, `bad_request`,
`api_error`, `transport`, `timeout`, `aborted`.

`responseCode` and `errorMessage` hold the raw vendor values. Order placement is never retried
automatically, because a retry can double-charge; `getNumber` throws `NumberUnavailableError` and
leaves the decision to you or to `waitForNumber`.

## Rate limits

The docs contradict themselves (100 requests/second in one place, 40/minute in another) and a
burst of `response: "5"` or `"7"` means you lost that argument. Keep a few seconds between calls
for long runs. Six responses of `"6"` in a row bench the account for ten minutes.

## Notes and limits

- The API answers over plain HTTP; this client talks to it over HTTPS, which the host also
  terminates.
- `get_sms` only reaches numbers ordered for the same account, and the order id expires after ten
  minutes. Past that, `ban` the number; a `denial` after expiry does nothing.
- Responses are validated with zod. A shape change on the vendor side surfaces as `api_error`
  rather than `undefined` in your code.
- `getBalance` takes a `service` argument because the docs do; `opt4` is their own example.
- Service codes come from the vendor's current table. Venmo, which the 1.x client hard-coded, is no
  longer offered; `SERVICE_CODES.zoho` and `google_youtube_gmail` are the closest live entries.

## Development

```sh
aube install
aubr typecheck
aubr test
aubr build
```

`aubr test` is fully offline: fetch is injected and stubbed. `SMSPVA_KEY=... aubx tsx scripts/smoke.ts`
hits the live API for a balance read; add `--order google_youtube_gmail` to place and release a real
number.

Releases go to the private Verdaccio registry: bump the version, then `aubr build && aube publish`
with a token in `~/.npmrc-auth`.

The package is a TypeScript rewrite of a 2020 JavaScript client, updated for the current endpoint
and rebuilt around typed responses.

## License

[MIT](LICENSE.md)
