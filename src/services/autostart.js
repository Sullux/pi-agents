const { execFile } = require('node:child_process')
const defaultFs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { toSlug } = require('../slug')

const defaultExecFile = (bin, args = []) =>
  new Promise((resolve) => {
    execFile(bin, args, (err, stdout, stderr) => {
      resolve({
        exitCode: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
        stdout: stdout || '',
        stderr: stderr || (err ? err.message : ''),
      })
    })
  })

const getAutostartTarget = ({
  profileName = 'default',
  homeDir = os.homedir(),
  platform = process.platform,
} = {}) => {
  const slug = toSlug(profileName) || 'default'
  if (platform === 'darwin') {
    const label = `com.sullux.page.${slug}`
    return {
      supported: true,
      backend: 'launchd',
      unitName: label,
      unitPath: path.join(homeDir, 'Library', 'LaunchAgents', `${label}.plist`),
    }
  }
  if (platform === 'linux') {
    const unitName = `page-profile-${slug}.service`
    return {
      supported: true,
      backend: 'systemd --user',
      unitName,
      unitPath: path.join(homeDir, '.config', 'systemd', 'user', unitName),
    }
  }
  return {
    supported: false,
    backend: platform,
    unitName: null,
    unitPath: null,
  }
}

const buildSystemdUnit = ({
  profileName = 'default',
  nodeBin = process.execPath,
  pageBin = path.resolve(__dirname, '../../bin/page'),
} = {}) => `[Unit]
Description=Pi Agents (page) profile services (${profileName})
After=network-online.target

[Service]
Type=simple
ExecStart="${nodeBin}" "${pageBin}" services up --foreground --profile ${profileName}
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
`

const buildLaunchdPlist = ({
  label,
  profileName = 'default',
  nodeBin = process.execPath,
  pageBin = path.resolve(__dirname, '../../bin/page'),
  logDir,
} = {}) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${label}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${nodeBin}</string>
    <string>${pageBin}</string>
    <string>services</string>
    <string>up</string>
    <string>--foreground</string>
    <string>--profile</string>
    <string>${profileName}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${path.join(logDir, 'services-autostart.log')}</string>
  <key>StandardErrorPath</key>
  <string>${path.join(logDir, 'services-autostart.log')}</string>
</dict>
</plist>
`

const getBootAutostartStatus = async ({
  profileName = 'default',
  homeDir = os.homedir(),
  platform = process.platform,
  fs = defaultFs,
  execImpl = defaultExecFile,
  env = process.env,
} = {}) => {
  const target = getAutostartTarget({ profileName, homeDir, platform })
  if (!target.supported) {
    return { ...target, enabled: false, active: false, linger: null }
  }
  const installed = Boolean(target.unitPath && fs.existsSync(target.unitPath))
  if (target.backend === 'systemd --user') {
    const en = await execImpl('systemctl', [
      '--user',
      'is-enabled',
      target.unitName,
    ])
    const act = await execImpl('systemctl', [
      '--user',
      'is-active',
      target.unitName,
    ])
    const user = env.USER || os.userInfo?.().username || ''
    let linger = null
    if (user) {
      const lg = await execImpl('loginctl', ['show-user', user, '-p', 'Linger'])
      if (lg.exitCode === 0) {
        linger = /Linger=yes/i.test(lg.stdout)
      }
    }
    return {
      ...target,
      installed,
      enabled: installed && en.exitCode === 0,
      active: act.exitCode === 0,
      linger,
    }
  }
  return {
    ...target,
    installed,
    enabled: installed,
    active: installed,
    linger: null,
  }
}

const enableBootAutostart = async ({
  profileName = 'default',
  profileRoot = null,
  homeDir = os.homedir(),
  platform = process.platform,
  nodeBin = process.execPath,
  pageBin = path.resolve(__dirname, '../../bin/page'),
  fs = defaultFs,
  execImpl = defaultExecFile,
  env = process.env,
} = {}) => {
  const target = getAutostartTarget({ profileName, homeDir, platform })
  if (!target.supported) {
    return {
      ok: false,
      error: `Boot autostart not supported on ${platform}.`,
    }
  }

  fs.mkdirSync(path.dirname(target.unitPath), { recursive: true })
  if (target.backend === 'systemd --user') {
    fs.writeFileSync(
      target.unitPath,
      buildSystemdUnit({ profileName, nodeBin, pageBin }),
      'utf8',
    )
    await execImpl('systemctl', ['--user', 'daemon-reload'])
    const en = await execImpl('systemctl', [
      '--user',
      'enable',
      '--now',
      target.unitName,
    ])
    const status = await getBootAutostartStatus({
      profileName,
      homeDir,
      platform,
      fs,
      execImpl,
      env,
    })
    return {
      ok: en.exitCode === 0 || status.installed,
      ...status,
      ...(en.exitCode !== 0 && en.stderr ? { warning: en.stderr.trim() } : {}),
    }
  }

  const logDir = profileRoot
    ? path.join(profileRoot, '.page')
    : path.join(homeDir, '.config', 'page')
  fs.mkdirSync(logDir, { recursive: true })
  fs.writeFileSync(
    target.unitPath,
    buildLaunchdPlist({
      label: target.unitName,
      profileName,
      nodeBin,
      pageBin,
      logDir,
    }),
    'utf8',
  )
  await execImpl('launchctl', ['unload', target.unitPath])
  const ld = await execImpl('launchctl', ['load', '-w', target.unitPath])
  return {
    ok: ld.exitCode === 0,
    ...target,
    installed: true,
    enabled: true,
    active: ld.exitCode === 0,
  }
}

const disableBootAutostart = async ({
  profileName = 'default',
  homeDir = os.homedir(),
  platform = process.platform,
  fs = defaultFs,
  execImpl = defaultExecFile,
} = {}) => {
  const target = getAutostartTarget({ profileName, homeDir, platform })
  if (!target.supported) {
    return {
      ok: false,
      error: `Boot autostart not supported on ${platform}.`,
    }
  }

  if (target.backend === 'systemd --user') {
    await execImpl('systemctl', ['--user', 'disable', '--now', target.unitName])
    if (fs.existsSync(target.unitPath)) fs.unlinkSync(target.unitPath)
    await execImpl('systemctl', ['--user', 'daemon-reload'])
    return {
      ...target,
      ok: true,
      installed: false,
      enabled: false,
      active: false,
    }
  }

  await execImpl('launchctl', ['unload', '-w', target.unitPath])
  if (fs.existsSync(target.unitPath)) fs.unlinkSync(target.unitPath)
  return {
    ...target,
    ok: true,
    installed: false,
    enabled: false,
    active: false,
  }
}

module.exports = {
  getAutostartTarget,
  buildSystemdUnit,
  buildLaunchdPlist,
  getBootAutostartStatus,
  enableBootAutostart,
  disableBootAutostart,
}
