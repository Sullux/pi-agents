const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const YAML = require('yaml')
const {
  discoverProfileServices,
  getServiceStatuses,
  startServices,
  stopServices,
  getAutostartTarget,
  enableBootAutostart,
  disableBootAutostart,
  getBootAutostartStatus,
} = require('../../src/services')
const { Cli } = require('../../src/cli')
const { ConfigLoader } = require('../../src/config')

describe('Profile services discovery, dependency ordering, and boot autostart', () => {
  it('discovers skill services dynamically and respects configured & dependency order', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-services-'))
    try {
      const profileRoot = path.join(tmp, 'agents')
      fs.mkdirSync(path.join(profileRoot, '.page', 'email'), {
        recursive: true,
      })
      fs.writeFileSync(
        path.join(profileRoot, '.page', 'email', 'config.yaml'),
        YAML.stringify({
          accounts: [{ id: 'work', emailAddress: 'a@example.com' }],
        }),
      )

      const svcs = discoverProfileServices({
        profileRoot,
        homeDir: tmp,
        repoRoot: path.resolve(__dirname, '../..'),
      })
      const ids = svcs.map((s) => s.id)
      assert.deepEqual(ids, [
        'events.daemon',
        'events.router',
        'telegram.bridge',
        'rooms.router',
      ])

      const daemon = svcs.find((s) => s.id === 'events.daemon')
      const router = svcs.find((s) => s.id === 'events.router')
      const tg = svcs.find((s) => s.id === 'telegram.bridge')
      assert.equal(daemon.configured, true)
      assert.equal(router.configured, false)
      assert.equal(tg.configured, false)

      const statuses = await getServiceStatuses(svcs)
      assert.equal(statuses.length, 4)
      assert.equal(statuses[0].running, false)

      // Test dependency ordering with mock service handles
      const order = []
      const mockSvcs = [
        {
          id: 'telegram.bridge',
          name: 'TG',
          dependsOn: ['events.daemon'],
          configured: true,
          status: async () => ({ running: false }),
          start: async () => {
            order.push('telegram.bridge')
            return { started: true, pid: 2 }
          },
          stop: async () => ({ stopped: true }),
        },
        {
          id: 'events.daemon',
          name: 'Events',
          dependsOn: [],
          configured: true,
          status: async () => ({ running: false }),
          start: async () => {
            order.push('events.daemon')
            return { started: true, pid: 1 }
          },
          stop: async () => ({ stopped: true }),
        },
      ]
      await startServices({ services: mockSvcs, onlyConfigured: true })
      assert.deepEqual(order, ['events.daemon', 'telegram.bridge'])

      const stopRes = await stopServices({ services: mockSvcs })
      assert.equal(stopRes.stopped.length, 0) // status returned running=false
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('writes and manages systemd --user and launchd boot autostart units via DI', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-autostart-'))
    try {
      // Linux systemd --user
      const cmds = []
      let enabledState = false
      const execLinux = async (bin, args) => {
        cmds.push([bin, ...args])
        if (args.includes('enable')) enabledState = true
        if (args.includes('disable')) enabledState = false
        if (args.includes('is-enabled')) {
          return { exitCode: enabledState ? 0 : 1, stdout: '', stderr: '' }
        }
        if (args.includes('is-active')) {
          return { exitCode: enabledState ? 0 : 3, stdout: '', stderr: '' }
        }
        if (bin === 'loginctl') {
          return { exitCode: 0, stdout: 'Linger=no\n', stderr: '' }
        }
        return { exitCode: 0, stdout: '', stderr: '' }
      }

      const en = await enableBootAutostart({
        profileName: 'work',
        homeDir: tmp,
        platform: 'linux',
        execImpl: execLinux,
      })
      assert.equal(en.ok, true)
      assert.equal(en.enabled, true)
      assert.equal(en.linger, false)
      assert.ok(fs.existsSync(en.unitPath))
      const unitTxt = fs.readFileSync(en.unitPath, 'utf8')
      assert.ok(unitTxt.includes('services up --foreground --profile work'))

      const dis = await disableBootAutostart({
        profileName: 'work',
        homeDir: tmp,
        platform: 'linux',
        execImpl: execLinux,
      })
      assert.equal(dis.enabled, false)
      assert.equal(fs.existsSync(en.unitPath), false)

      // macOS launchd
      const targetMac = getAutostartTarget({
        profileName: 'work',
        homeDir: tmp,
        platform: 'darwin',
      })
      assert.equal(targetMac.backend, 'launchd')
      const enMac = await enableBootAutostart({
        profileName: 'work',
        homeDir: tmp,
        platform: 'darwin',
        execImpl: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
      })
      assert.equal(enMac.ok, true)
      assert.ok(fs.existsSync(targetMac.unitPath))
      const stMac = await getBootAutostartStatus({
        profileName: 'work',
        homeDir: tmp,
        platform: 'darwin',
      })
      assert.equal(stMac.enabled, true)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('supports `page services status --json` on CLI', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-cli-svc-'))
    try {
      const loader = ConfigLoader({ homeDir: tmp })
      const out = []
      const cli = Cli({
        configLoader: loader,
        homeDir: tmp,
        stdout: (m) => out.push(m),
        stderr: () => {},
      })
      assert.equal(await cli.run(['services', 'status', '--json']), 0)
      const parsed = JSON.parse(out[0])
      assert.equal(parsed.profile, 'default')
      assert.ok(Array.isArray(parsed.services))
      assert.ok(parsed.services.some((s) => s.id === 'events.daemon'))
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
