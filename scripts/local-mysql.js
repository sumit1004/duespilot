// Provision an independent loopback-only instance for local development.
import { mkdir, readFile, writeFile, access, unlink } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { resolve, join } from 'node:path'
import mysql from 'mysql2/promise'
import dotenv from 'dotenv'
const home = resolve('.local/mysql'),
  data = join(home, 'data'),
  init = join(home, 'bootstrap.sql')
const exe =
  process.env.MYSQLD_PATH ||
  (process.platform === 'win32'
    ? 'C:/Program Files/MySQL/MySQL Server 8.0/bin/mysqld.exe'
    : 'mysqld')
const file = resolve('backend/.env')
const exists = async (path) =>
  access(path).then(
    () => true,
    () => false,
  )
const port = Number(process.env.DUESPILOT_LOCAL_PORT || 33317)
const secret = () => randomBytes(32).toString('hex')
await mkdir(home, { recursive: true })
let config
if (await exists(file)) {
  config = dotenv.parse(await readFile(file))
  if (config.LOCAL_MYSQL_INSTANCE !== 'true')
    throw Error('Existing backend/.env left intact. Use its database or choose a clean checkout.')
} else {
  if (await exists(data)) throw Error('Existing local database found without its configuration.')
  const template = await readFile('backend/.env.example', 'utf8')
  await writeFile(
    file,
    template
      .replace('DB_PORT=3306', 'DB_PORT=' + port)
      .replace('DB_PASSWORD=', 'DB_PASSWORD=' + secret())
      .replace('SESSION_SECRET=', 'SESSION_SECRET=' + secret()) + '\nLOCAL_MYSQL_INSTANCE=true\n',
    { flag: 'wx', mode: 0o600 },
  )
  config = dotenv.parse(await readFile(file))
}
const credentialFile = join(home, 'client.json')
if (!(await exists(credentialFile))) {
  const bootstrap = await readFile(init, 'utf8').catch(() => '')
  const generated = bootstrap.match(
    /CREATE USER IF NOT EXISTS 'duespilot_user'@'127\.0\.0\.1' IDENTIFIED BY '([a-f0-9]{64})'/,
  )?.[1]
  const password = generated || (config.DB_USER === 'duespilot_user' ? config.DB_PASSWORD : null)
  if (!password)
    throw Error('Dedicated instance credentials unavailable. Check the local database setup.')
  await writeFile(credentialFile, JSON.stringify({ user: 'duespilot_user', password }), {
    flag: 'wx',
    mode: 0o600,
  })
}
const local = JSON.parse(await readFile(credentialFile, 'utf8'))
async function connected() {
  try {
    const c = await mysql.createConnection({
      serverPublicKey: await readFile(join(data, 'public_key.pem'), 'utf8'),
      host: '127.0.0.1',
      port,
      ...local,
      database: 'duespilot',
    })
    await c.end()
    return true
  } catch {
    return false
  }
}
if (await connected()) {
  await writeFile(join(home, 'configured'), 'ready')
  if (await exists(init)) await unlink(init)
  console.log('Local MySQL ready on port', port)
  process.exit(0)
}
const args = ['--no-defaults', '--datadir=' + data, '--log-error=' + join(home, 'mysql.log')]
if (!(await exists(join(data, 'auto.cnf')))) {
  await mkdir(data, { recursive: true })
  await new Promise((ok, bad) => {
    const p = spawn(exe, [...args, '--initialize-insecure'], {
      windowsHide: true,
      stdio: 'inherit',
    })
    p.on('error', bad)
    p.on('exit', (code) =>
      code === 0 ? ok() : bad(Error('MySQL initialization failed. See .local/mysql/mysql.log.')),
    )
  })
}
if (!(await exists(join(home, 'configured')))) {
  const pwd = local.password
  if (!/^[a-f0-9]{64}$/.test(pwd)) throw Error('Unexpected local configuration.')
  await writeFile(
    init,
    "ALTER USER 'root'@'localhost' IDENTIFIED BY '" +
      secret() +
      "';\nCREATE DATABASE IF NOT EXISTS duespilot CHARACTER SET utf8mb4;\nCREATE USER IF NOT EXISTS 'duespilot_user'@'127.0.0.1' IDENTIFIED BY '" +
      pwd +
      "';\nGRANT ALL PRIVILEGES ON duespilot.* TO 'duespilot_user'@'127.0.0.1';\n",
    { mode: 0o600 },
  )
  args.push('--init-file=' + init)
}
const child = spawn(
  exe,
  [...args, '--bind-address=127.0.0.1', '--port=' + port, '--mysqlx=OFF', '--skip-name-resolve'],
  { detached: true, windowsHide: true, stdio: 'ignore' },
)
child.unref()
for (let n = 0; n < 100; n++) {
  if (await connected()) {
    await writeFile(join(home, 'configured'), 'ready')
    if (await exists(init)) await unlink(init)
    console.log('Local MySQL ready on port', port)
    process.exit(0)
  }
  await new Promise((r) => setTimeout(r, 250))
}
throw Error('Local MySQL unavailable. Inspect .local/mysql/mysql.log.')
