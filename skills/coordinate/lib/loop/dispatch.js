const { execFile } = require('node:child_process')

const execFileAsync = (cmd, args, options = {}) =>
  new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      { maxBuffer: 8 * 1024 * 1024, ...options },
      (err, stdout, stderr) => {
        if (err) {
          const msg = (stderr || err.message || '').trim()
          reject(new Error(msg || `${cmd} failed with code ${err.code}`))
          return
        }
        resolve({ stdout, stderr })
      },
    )
  })

const createCliDispatch = ({
  agent,
  contextName,
  pageBin = 'page',
  execImpl = execFileAsync,
} = {}) => {
  return async ({ prompt }) => {
    const args = ['follow', agent, '--await', '--json']
    if (contextName) {
      args.push('--context', contextName)
    }
    args.push(prompt)

    const { stdout } = await execImpl(pageBin, args)
    try {
      const parsed = JSON.parse(String(stdout || '').trim())
      if (parsed && parsed.ok === false) {
        throw new Error(parsed.error || 'page follow failed.')
      }
      return parsed
    } catch (err) {
      if (err.message && !err.message.includes('JSON')) throw err
      return {
        ok: true,
        aborted: false,
        assistantText: String(stdout || ''),
        hadToolUse: false,
        hadEdit: false,
      }
    }
  }
}

module.exports = {
  createCliDispatch,
}
