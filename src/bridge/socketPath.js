const path = require('node:path')

const resolveControlSocketPath = ({
  agentsRoot,
  agent,
  env = process.env,
} = {}) => {
  if (env.PAGE_CONTROL_SOCKET) return env.PAGE_CONTROL_SOCKET
  return path.join(agentsRoot, agent, '.control.sock')
}

module.exports = {
  resolveControlSocketPath,
}
