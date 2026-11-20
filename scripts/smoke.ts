// Live smoke test against the real API. Costs nothing unless `--order` is passed.
//   SMSPVA_KEY=... aubx tsx scripts/smoke.ts
//   SMSPVA_KEY=... aubx tsx scripts/smoke.ts --order gmail
import {SERVICE_CODES, SmspvaClient, SmspvaError} from '../src/index.js'

const args = process.argv.slice(2)
const orderIndex = args.indexOf('--order')
const orderName = orderIndex === -1 ? undefined : args[orderIndex + 1]

const client = new SmspvaClient({timeoutMs: 20_000})

try {
  const balance = await client.getBalance()
  console.log(`balance: ${balance.toFixed(2)}`)

  if (!orderName) {
    process.exit(0)
  }

  const service = SERVICE_CODES[orderName as keyof typeof SERVICE_CODES]
  if (!service) {
    throw new Error(`Unknown service "${orderName}".`)
  }

  const order = await client.getNumber({service})
  console.log(`ordered ${order.number} (id ${order.id})`)

  const poll = await client.getSms({id: order.id, service})
  console.log(`sms: ${poll.status}`)

  await client.deny({id: order.id, service})
  console.log(`released ${order.id}`)
} catch (error) {
  console.error(error instanceof SmspvaError ? `${error.name} [${error.code}]: ${error.message}` : error)
  process.exit(1)
}
