/**
 * Serving the site for the Playwright scripts: a free port, a check that the
 * port really serves Bernina, and starting and stopping `nuxt dev` or a
 * static server for the built site.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BRAND } from '../../app/data/brand'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..')

/** Asks the OS for an unused port, so a dev server on 3000 is never mistaken for ours. */
export function findFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const probe = createServer()
    probe.unref()
    probe.on('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      const port = typeof address === 'object' && address ? address.port : 0
      probe.close(() => (port ? resolvePort(port) : reject(new Error('no free port'))))
    })
  })
}

/**
 * True only when the port answers with a Bernina page. Any other dev server
 * on the same port is a different project and must not be screenshotted.
 */
export async function isServingBernina(origin: string): Promise<boolean> {
  try {
    const response = await fetch(origin, { signal: AbortSignal.timeout(2000) })
    if (!response.ok) return false
    return (await response.text()).includes(BRAND.name)
  } catch {
    return false
  }
}

/**
 * Kills a server and everything it spawned.
 *
 * `npx nuxt dev` is a wrapper around the real node process, so signalling the
 * child alone leaves an orphaned server holding the project's build cache, and
 * the next run then fails. The server is started in its own process group so
 * the whole group can be signalled with a negative pid.
 */
export function stopServer(child: ChildProcess | null): void {
  if (!child?.pid) return
  try {
    process.kill(-child.pid, 'SIGTERM')
  } catch {
    child.kill('SIGTERM')
  }
}

/** `folder` serves a built site from elsewhere, such as another worktree's `.output/public`; it implies `built`. */
export async function startServer(port: number, origin: string, built: boolean, folder = '.output/public'): Promise<ChildProcess> {
  const command = built
    ? ['npx', ['serve', '-s', folder, '-l', String(port), '--no-clipboard']]
    : ['npx', ['nuxt', 'dev', '--port', String(port), '--host', '127.0.0.1']]
  console.log(`Starting ${built ? `a static server for ${folder}` : 'nuxt dev'} on ${origin}.`)

  const child = spawn(command[0] as string, command[1] as string[], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, NODE_ENV: built ? 'production' : 'development' },
    detached: true,
  })
  child.stdout?.on('data', (chunk) => process.stdout.write(`  [server] ${chunk}`))
  child.stderr?.on('data', (chunk) => process.stderr.write(`  [server] ${chunk}`))

  const deadline = Date.now() + 120_000
  while (Date.now() < deadline) {
    if (await isServingBernina(origin)) return child
    await new Promise((r) => setTimeout(r, 800))
  }
  stopServer(child)
  throw new Error(`the server did not answer with a Bernina page on ${origin} within 120 s`)
}

