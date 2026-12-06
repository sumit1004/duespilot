import { spawn } from 'node:child_process'
const run = (file, args = []) =>
  spawn(process.execPath, [file, ...args], { stdio: 'inherit', windowsHide: true })
const once = (file) =>
  new Promise((resolve, reject) =>
    run(file).on('exit', (code) => (code === 0 ? resolve() : reject(Error(file + ' failed')))),
  )
try {
  await once('backend/scripts/init.js')
} catch {
  process.exit(1)
}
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
