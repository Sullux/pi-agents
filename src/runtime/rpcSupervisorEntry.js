const { runRpcSupervisor } = require('./rpcSupervisor')

process.once('message', (config) => {
  runRpcSupervisor({ config }).catch((err) => {
    if (process.send) process.send({ ok: false, error: err.message })
    process.exit(1)
  })
})
