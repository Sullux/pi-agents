const defaultFs = require('node:fs')
const path = require('node:path')
const { scanSkillDir } = require('../cli/skillsScan')
const { ensureSkillBinsInPath } = require('./env')

const resolveServiceEntry = (skillDir, fs = defaultFs) => {
  const pkgPath = path.join(skillDir, 'package.json')
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
      const rel = pkg?.page?.services
      if (rel) {
        const target = path.resolve(skillDir, rel)
        if (fs.existsSync(target)) return target
      }
    } catch {}
  }
  const direct = path.join(skillDir, 'services.js')
  return fs.existsSync(direct) ? direct : null
}

const discoverProfileServices = ({
  profileRoot,
  homeDir,
  repoRoot = path.resolve(__dirname, '../..'),
  fs = defaultFs,
  requireFn = require,
} = {}) => {
  ensureSkillBinsInPath({ repoRoot, fs })
  const searchDirs = [
    profileRoot ? path.join(profileRoot, '.agents', 'skills') : null,
    homeDir ? path.join(homeDir, '.agents', 'skills') : null,
    repoRoot ? path.join(repoRoot, 'skills') : null,
  ].filter(Boolean)

  const seenSkills = new Set()
  const services = []
  const seenSvcIds = new Set()

  for (const dir of searchDirs) {
    for (const skill of scanSkillDir(dir, fs)) {
      if (seenSkills.has(skill.name)) continue
      seenSkills.add(skill.name)
      const entryPath = resolveServiceEntry(skill.path, fs)
      if (!entryPath) continue
      try {
        const factory = requireFn(entryPath)
        const list =
          typeof factory === 'function'
            ? factory({ profileRoot, homeDir, repoRoot, fs })
            : []
        for (const svc of Array.isArray(list) ? list : []) {
          if (!svc?.id || seenSvcIds.has(svc.id)) continue
          seenSvcIds.add(svc.id)
          services.push({
            skill: skill.name,
            order: 50,
            dependsOn: [],
            configured: true,
            configSummary: '',
            ...svc,
          })
        }
      } catch {}
    }
  }

  return services.sort(
    (a, b) => (a.order ?? 50) - (b.order ?? 50) || a.id.localeCompare(b.id),
  )
}

const getServiceStatuses = async (services = []) => {
  const results = []
  for (const svc of services) {
    let st = { running: false, pid: null }
    try {
      st = (await svc.status?.()) || { running: false, pid: null }
    } catch {}
    results.push({
      id: svc.id,
      name: svc.name || svc.id,
      description: svc.description || '',
      skill: svc.skill || '',
      order: svc.order ?? 50,
      dependsOn: svc.dependsOn || [],
      configured: Boolean(svc.configured),
      configSummary: svc.configSummary || '',
      logPath: svc.logPath || null,
      running: Boolean(st.running),
      pid: st.pid || null,
      service: svc,
    })
  }
  return results
}

const startServices = async ({
  services = [],
  onlyConfigured = true,
  serviceId = null,
} = {}) => {
  const byId = new Map(services.map((s) => [s.id, s]))
  const targets = serviceId
    ? [byId.get(serviceId)].filter(Boolean)
    : services.filter((s) => !onlyConfigured || s.configured)

  const started = []
  const errors = []
  const startedIds = new Set()

  const ensureOne = async (svc) => {
    if (!svc || startedIds.has(svc.id)) return
    for (const depId of svc.dependsOn || []) {
      const dep = byId.get(depId)
      if (dep) await ensureOne(dep)
    }
    startedIds.add(svc.id)
    try {
      const cur = (await svc.status?.()) || { running: false }
      if (cur.running) {
        started.push({
          id: svc.id,
          name: svc.name,
          alreadyRunning: true,
          pid: cur.pid || null,
        })
        return
      }
      const res = await svc.start?.()
      started.push({
        id: svc.id,
        name: svc.name,
        started: true,
        pid: res?.pid || null,
      })
    } catch (err) {
      errors.push({ id: svc.id, error: err.message })
    }
  }

  for (const svc of targets) {
    await ensureOne(svc)
  }

  return { started, errors }
}

const stopServices = async ({ services = [], serviceId = null } = {}) => {
  const targets = serviceId
    ? services.filter((s) => s.id === serviceId)
    : [...services].reverse()

  const stopped = []
  const errors = []

  for (const svc of targets) {
    try {
      const cur = (await svc.status?.()) || { running: false }
      if (!cur.running) continue
      const res = await svc.stop?.()
      stopped.push({
        id: svc.id,
        name: svc.name,
        stopped: Boolean(res?.stopped),
        pid: cur.pid || null,
      })
    } catch (err) {
      errors.push({ id: svc.id, error: err.message })
    }
  }

  return { stopped, errors }
}

module.exports = {
  discoverProfileServices,
  getServiceStatuses,
  startServices,
  stopServices,
}
