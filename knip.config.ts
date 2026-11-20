import type {KnipConfig} from 'knip'

export default {
  project: ['src/**/*.ts', 'scripts/**/*.ts', 'test/**/*.ts'],
  ignoreBinaries: ['aubr'],
  entry: ['scripts/smoke.ts'],
} satisfies KnipConfig
