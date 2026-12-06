import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
const run = (file, args = []) =>
  spawn(process.execPath, [file, ...args], { stdio: 'inherit', windowsHide: true })
const once = (file) =>
  new Promise((resolve, reject) =>
    run(file).on('exit', (code) => (code === 0 ? resolve() : reject(Error(file + ' failed')))),
  )
if (
  existsSync('backend/.env') &&
  readFileSync('backend/.env', 'utf8').includes('LOCAL_MYSQL_INSTANCE=true')
)
  await once('scripts/local-mysql.js')
await once('backend/scripts/init.js')
const children = [
  run('backend/server.js'),
  run('node_modules/vite/bin/vite.js', [
    'frontend',
    '--host',
    '127.0.0.1',
    '--port',
    '5173',
    '--strictPort',
  ]),
]
let stopping = false
function stop(code) {
  if (stopping) return
  stopping = true
  for (const child of children) child.kill()
  process.exit(code || 0)
}
children.forEach((c) => c.on('exit', stop))
process.on('SIGINT', () => stop(0))
process.on('SIGTERM', () => stop(0))
