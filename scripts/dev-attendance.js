import { pathToFileURL } from 'node:url'
export * from './dev.js'

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await import('./dev.js')
}
