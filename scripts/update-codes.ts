// Regenerates src/services.ts and src/countries.ts from the vendor's API page.
// Run with `aubr services:update`; review the diff before committing.
import {writeFile} from 'node:fs/promises'

const SOURCE = 'https://smspva.com/new_theme_api.html'
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36'

type Row = {name: string; code: string}

const text = async (url: string) => {
  const res = await fetch(url, {headers: {'user-agent': UA}})
  if (!res.ok) {
    throw new Error(`${url} answered HTTP ${res.status}`)
  }

  return res.text()
}

const unescape = (value: string) =>
  value
    .replaceAll('&nbsp;', ' ')
    .replaceAll('&amp;', '&')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')

const strip = (value: string) => unescape(value.replaceAll(/<[^>]+>/gv, '')).trim()

/** Pulls `<td>no</td><td>flag</td><td>name</td><td>code</td>` rows out of the page. */
const parseRows = (html: string): Row[] => {
  const rows: Row[] = []
  for (const tableRow of html.matchAll(/<tr[^>]*>(?<row>[\s\S]*?)<\/tr>/gv)) {
    const cellMatches = [...tableRow.groups!.row!.matchAll(/<td[^>]*>(?<cell>[\s\S]*?)<\/td>/gv)]
    const cells = cellMatches.map((cell) => strip(cell.groups!.cell!))
    if (cells.length < 4 || !/^\d+$/v.test(cells[0]!)) {
      continue
    }

    const name = cells[2]!
    const code = cells.at(-1)!
    if (name && /^(?:opt\d+|[A-Z]{2})$/v.test(code)) {
      rows.push({name, code})
    }
  }

  return rows
}

const identifier = (name: string) => {
  const slug = name
    .toLowerCase()
    .replaceAll(/\([^\)]*\)/gv, '')
    .replaceAll('&', 'and')
    .replaceAll(/[^0-9a-z]+/gv, '_')
    .replaceAll(/^_+|_+$|_+/gv, '')

  return /^\d/v.test(slug) ? `s_${slug}` : slug
}

const writeServices = async (rows: Row[]) => {
  const used = new Map<string, number>()
  const entries = [...rows]
    .toSorted((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
    .map(({name, code}) => {
      let key = identifier(name)
      const seen = used.get(key) ?? 0
      used.set(key, seen + 1)
      if (seen > 0) {
        key += `_${seen + 1}`
      }

      return `  ${key}: '${code}',`
    })

  const lookups = rows.map(({name, code}) => `  ['${code}', ${JSON.stringify(name)}],`)

  const body = [
    '// Service codes accepted by the API, scraped from smspva.com/new_theme_api.html.',
    '// Regenerate with `aubr services:update` if the vendor list drifts.',
    '',
    `export const SERVICE_CODES = {`,
    ...entries,
    '} as const',
    '',
    'export type ServiceCode = (typeof SERVICE_CODES)[keyof typeof SERVICE_CODES]',
    '',
    'const nameByCode = new Map<string, string>([',
    ...lookups,
    '])',
    '',
    '/** Human-readable name for a service code, if the vendor still lists it. */',
    'export const serviceName = (code: string): string | undefined => nameByCode.get(code)',
    '',
  ].join('\n')

  await writeFile('src/services.ts', body)
}

const writeCountries = async (rows: Row[]) => {
  const body = [
    '// Country codes accepted by the `country` parameter, scraped from smspva.com/new_theme_api.html.',
    '',
    'export const COUNTRIES = {',
    ...rows
      .toSorted((a, b) => a.code.localeCompare(b.code))
      .map(({name, code}) => `  ${code}: ${JSON.stringify(name)},`),
    '} as const',
    '',
    'export type CountryCode = keyof typeof COUNTRIES',
    '',
  ].join('\n')

  await writeFile('src/countries.ts', body)
}

const rows = parseRows(await text(SOURCE))
const services = rows.filter((row) => row.code.startsWith('opt'))
const countries = rows.filter((row) => !row.code.startsWith('opt'))

if (services.length < 100 || countries.length < 40) {
  throw new Error(
    `Only found ${services.length} services and ${countries.length} countries; the page layout probably changed.`,
  )
}

await writeServices(services)
await writeCountries(countries)
console.log(`Wrote ${services.length} services and ${countries.length} countries.`)
