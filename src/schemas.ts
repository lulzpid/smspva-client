import {z} from 'zod'

// The vendor sends the status under `response`, but `ban`, `denial`, `get_clearsms`,
// `get_proverka`, `balance_sim` and `redirect` misspell it as `responce`.
const status = z.union([z.string(), z.number()]).transform(String)

const envelope = {
  response: status.optional(),
  responce: status.optional(),
  error_msg: z.string().optional(),
  not_number: z.string().optional(),
}

const loose = <T extends z.ZodRawShape>(shape: T) => z.looseObject({...envelope, ...shape})

export const balanceResponse = z.looseObject({
  ...envelope,
  balance: z.coerce.number(),
})

export const numberResponse = loose({
  id: z.union([z.string(), z.number()]).transform(String),
  number: z.string().optional(),
})

export const smsResponse = loose({
  id: z.union([z.string(), z.number()]).transform(String).optional(),
  number: z.string().nullish(),
  sms: z.string().nullish(),
})

export const plainResponse = z.looseObject(envelope)

export const proverkaResponse = loose({
  id: z.union([z.string(), z.number()]).transform(String).optional(),
  number: z.string().optional(),
})

export const simBalanceResponse = z.looseObject({
  ...envelope,
  amount: z.coerce.number(),
})

export const redirectResponse = z.looseObject({
  ...envelope,
  forwarding: z.string().optional(),
})

export const twoFactorResponse = z.looseObject({
  ...envelope,
  code2fa: z.string().optional(),
  secret: z.string().optional(),
  tonew: z.coerce.number().optional(),
})
