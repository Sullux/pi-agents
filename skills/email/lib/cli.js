const { Imap } = require('@sullux/email-client')
const { loadEmailConfig, resolveEmailDbPath } = require('./config')
const { importFromComsDb, readComsInteractions } = require('./comsAdapter')
const {
  ensureEventsBusReady,
  requestEventsApi,
  resolveEventsEndpoint,
} = require('./eventsBridge')
const { buildDefaultSubscriptions } = require('./router')
const { EmailStore } = require('./store')
const {
  backfillFolder,
  createDraft,
  sendEmail,
  syncFolderCatchup,
} = require('./sync')
const { dispatchEventTargets } = require('./targets')
const { runWatchPass, watchEmail } = require('./watcher')

const VALUE_REQUIRED_FLAGS = new Set([
  'db',
  'config',
  'coms-db',
  'account',
  'folder',
  'from',
  'trust',
  'limit',
  'snippet-chars',
  'lines',
  'reason',
  'summary',
  'decided-by',
  'to',
  'cc',
  'subject',
  'body',
  'reply-to',
  'note',
  'agent',
  'triage-agent',
  'batch-size',
  'max-batches',
  'delay-ms',
  'interval',
  'since',
  'type',
  'page-bin',
  'add',
  'remove',
  'endpoint',
  'events-dir',
  'token',
])

const parseEmailArgs = (argv = []) => {
  const positionals = []
  const flags = {}
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (token === '--') {
      positionals.push(...argv.slice(i + 1))
      break
    }
    if (token.startsWith('--')) {
      const eq = token.indexOf('=')
      if (eq !== -1) {
        flags[token.slice(2, eq)] = token.slice(eq + 1)
      } else {
        const key = token.slice(2)
        const next = argv[i + 1]
        if (
          next !== undefined &&
          (VALUE_REQUIRED_FLAGS.has(key) || !next.startsWith('-'))
        ) {
          flags[key] = next
          i++
        } else {
          flags[key] = true
        }
      }
    } else if (token === '-h') {
      flags.help = true
    } else {
      positionals.push(token)
    }
  }
  return { positionals, flags }
}

const HELP_TEXT = `Usage: email <command> [options]

Commands:
  sync                            Sync IMAP folders (or --coms-db) into email.db
    [--folder <name> | --all-folders] [--backfill] [--batch-size 50]
    [--max-batches 10] [--delay-ms 250] [--coms-db <path>]
  watch --agent <name>            Stream IDLE + periodic sync and dispatch subscriptions
    [--triage-agent <name>] [--interval 60000] [--once] [--coms-db <path>]
  search <query>                  Snippet-first FTS5 search across archived emails
    [--folder <f>] [--from <addr>] [--trust <status>] [--limit 15] [--coms-db <path>]
  read <id|messageId>             Read an email (default omits quarantined body unless --raw)
    [--lines <start..end>] [--raw]
  thread <id|conversationId>      Show all messages in a conversation thread
  folders                         List remote IMAP folders
  folder create <name>            Create a new IMAP folder (IMAP CREATE)
  flag <id> [--add f] [--remove f] Add or remove IMAP flags (e.g. \\Seen, \\Flagged)
  allow <id> [--reason <text>]    Mark pending/quarantined email allowed & emit email.allowed
  quarantine <id> --summary <txt> Quarantine untrusted email with safe abstract summary
    [--reason <text>]
  allowlist <add|remove|list>     Manage trusted sender/domain allowlist (@domain.com)
  draft [reply <id>]              Create a native IMAP Draft (default outbound mode)
    [--to <addrs>] [--cc <addrs>] [--subject <s>] [--body <text>] [--folder Drafts] [--local-only]
  send                            Send via SMTP (disabled unless allowSend: true in config)
    [--to <addrs>] [--subject <s>] [--body <text>] [--reply-to <id>] [--confirm-send]
  move <id> <targetFolder>        Move IMAP message & emit email.moved
  events [--since <seq>] [--type <t>] [--limit 50]

Global Options:
  --db <path>       SQLite path (default: $PAGE_AGENT_HOME/email/email.db)
  --config <path>   YAML/JSON config path
  --account <addr>  Select configured account
  --events          Mirror emitted email/coms events to profile events daemon
  --endpoint <url>  Explicit events daemon endpoint (unix://... or http(s)://...)
  --json            JSON output
`

const splitCsv = (val) =>
  !val
    ? []
    : String(val)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)

const selectAccount = (config, accountFlag) => {
  if (!accountFlag) return config.accounts[0]
  const found = config.accounts.find(
    (a) => a.emailAddress === accountFlag || a.name === accountFlag,
  )
  if (!found) throw new Error(`Account not found in config: ${accountFlag}`)
  return found
}

const EmailCli = ({
  env = process.env,
  now = Date.now,
  stdout = (s) => process.stdout.write(s),
  stderr = (s) => process.stderr.write(s),
  imapImpl = Imap,
  execImpl,
} = {}) => {
  const run = async (argv = []) => {
    const { positionals, flags } = parseEmailArgs(argv)
    const cmd = positionals[0]
    if (!cmd || flags.help || cmd === 'help') {
      stdout(HELP_TEXT)
      return 0
    }

    const config = loadEmailConfig({
      configPath: flags.config || null,
      env,
    })
    if (flags['coms-db']) config.comsDb = flags['coms-db']
    const account = selectAccount(config, flags.account)
    const dbPath = resolveEmailDbPath({ dbPath: flags.db || null, env })
    let eventsClient = null
    if (flags.events || flags.endpoint || env.PAGE_EMAIL_EVENTS === '1') {
      const conn = resolveEventsEndpoint({
        eventsDir: flags['events-dir'] || null,
        endpointFlag: flags.endpoint || null,
        tokenFlag: flags.token || null,
        env,
      })
      if (!flags['no-autostart']) {
        await ensureEventsBusReady({
          conn,
          eventsBin: flags['events-bin'] || 'events',
        })
      }
      eventsClient = {
        emit: (evt) =>
          requestEventsApi({
            endpoint: conn.endpoint,
            token: conn.token,
            method: 'POST',
            reqPath: '/events',
            body: evt,
          }),
      }
    }
    const store = EmailStore({
      dbPath,
      now,
      accountConfig: { accounts: config.accounts },
      eventsClient,
    })

    try {
      if (cmd === 'sync') {
        if (config.comsDb) {
          const res = await importFromComsDb({
            store,
            comsDbPath: config.comsDb,
            account: account.emailAddress,
            limit: Number(flags.limit || 200),
            backfill: Boolean(flags.backfill),
          })
          stdout(
            flags.json
              ? `${JSON.stringify(res)}\n`
              : `Imported ${res.imported} events from coms.db (cursor ${res.maxSeq})\n`,
          )
          return 0
        }

        const imap = imapImpl(account.imap)
        const folders = flags['all-folders']
          ? (await imap.listFolders()).map((f) => f.name)
          : flags.folder
            ? [String(flags.folder)]
            : account.folders

        const results = []
        for (const folder of folders) {
          if (flags.backfill) {
            results.push(
              await backfillFolder({
                store,
                account,
                folder,
                imapImpl,
                batchSize: Number(flags['batch-size'] || 50),
                maxBatches: Number(flags['max-batches'] || 10),
                delayMs: Number(flags['delay-ms'] ?? 250),
              }),
            )
          } else {
            results.push(
              await syncFolderCatchup({
                store,
                account,
                folder,
                imapImpl,
              }),
            )
          }
        }
        if (config.targets?.length > 0) {
          await dispatchEventTargets({
            store,
            subscriptions: [],
            targets: config.targets,
            execImpl,
            stdout,
          })
        }
        stdout(
          flags.json
            ? `${JSON.stringify(results, null, 2)}\n`
            : results
                .map(
                  (r) =>
                    `${r.folder}: fetched=${r.fetched ?? r.totalFetched} ingested=${r.ingested ?? r.totalIngested}\n`,
                )
                .join(''),
        )
        return 0
      }

      if (cmd === 'watch') {
        const subscriptions =
          config.subscriptions ||
          buildDefaultSubscriptions({
            agent: flags.agent,
            triageAgent: flags['triage-agent'] || null,
          })
        const targets = [...(config.targets || [])]
        if (config.memoryTarget && !targets.some((t) => t.type === 'memory')) {
          targets.push({ type: 'memory', ...config.memoryTarget })
        }
        if (flags.once) {
          const res = await runWatchPass({
            store,
            config,
            subscriptions,
            targets,
            imapImpl,
            execImpl,
            pageBin: flags['page-bin'] || 'page',
            stdout,
          })
          if (flags.json) stdout(`${JSON.stringify(res, null, 2)}\n`)
          return 0
        }
        await watchEmail({
          store,
          dbPath,
          config,
          subscriptions,
          targets,
          intervalMs: Number(flags.interval || 60_000),
          imapImpl,
          execImpl,
          pageBin: flags['page-bin'] || 'page',
          stdout,
          stderr,
        })
        return 0
      }

      if (cmd === 'search') {
        const query = positionals.slice(1).join(' ')
        if (flags['coms-db'] && !flags.local) {
          const hits = readComsInteractions({
            comsDbPath: flags['coms-db'],
            query,
            limit: Number(flags.limit || 15),
          })
          stdout(
            flags.json
              ? `${JSON.stringify(hits, null, 2)}\n`
              : hits
                  .map((h) => `${h.id} | ${h.fromAddress} | ${h.subject}\n`)
                  .join('') || 'No matches.\n',
          )
          return 0
        }
        const hits = store.search({
          query,
          account: flags.account || null,
          folder: flags.folder || null,
          from: flags.from || null,
          trustStatus: flags.trust || null,
          limit: Number(flags.limit || 15),
          snippetChars: Number(flags['snippet-chars'] || 240),
        })
        if (flags.json) {
          stdout(`${JSON.stringify(hits, null, 2)}\n`)
          return 0
        }
        if (hits.length === 0) {
          stdout('No matches.\n')
          return 0
        }
        for (const h of hits) {
          stdout(
            `${h.id} [${h.trustStatus}] (${h.folder}) ${h.fromAddress} — ${h.subject}\n  ${h.snippet}\n`,
          )
        }
        return 0
      }

      if (cmd === 'read') {
        const target = positionals[1]
        if (!target) throw new Error('Usage: email read <id|messageId>')
        const email = store.get(target, { lines: flags.lines || null })
        if (!email) throw new Error(`Email not found: ${target}`)
        const hideBody = email.trustStatus === 'quarantined' && !flags.raw
        if (flags.json) {
          stdout(
            `${JSON.stringify(
              hideBody
                ? {
                    ...email,
                    bodyMarkdown: '[quarantined — pass --raw to view]',
                    bodyRaw: '',
                  }
                : email,
              null,
              2,
            )}\n`,
          )
          return 0
        }
        stdout(
          `ID: ${email.id}\nFolder: ${email.folder}  Trust: ${email.trustStatus}\nFrom: ${email.fromName ? `${email.fromName} <${email.fromAddress}>` : email.fromAddress}\nSubject: ${email.subject}\nDate: ${new Date(email.receivedAt).toISOString()}\n` +
            (email.triageSummary
              ? `Triage Summary: ${email.triageSummary}\n`
              : '') +
            `\n${hideBody ? '[Body withheld: quarantined. Pass --raw if inspecting intentionally.]' : email.bodyMarkdown || email.bodyRaw}\n`,
        )
        return 0
      }

      if (cmd === 'thread') {
        const target = positionals[1]
        if (!target) throw new Error('Usage: email thread <id|conversationId>')
        const items = store.getThread(target)
        stdout(
          flags.json
            ? `${JSON.stringify(items, null, 2)}\n`
            : items
                .map(
                  (m) =>
                    `${m.id} [${m.folder}] ${m.fromAddress}: ${m.subject}\n`,
                )
                .join('') || 'Empty thread.\n',
        )
        return 0
      }

      if (cmd === 'folders') {
        const imap = imapImpl(account.imap)
        const folders = await imap.listFolders()
        stdout(
          flags.json
            ? `${JSON.stringify(folders, null, 2)}\n`
            : folders.map((f) => `${f.name}\n`).join(''),
        )
        return 0
      }

      if (cmd === 'folder') {
        const sub = positionals[1]
        const folderName = positionals[2]
        if (sub !== 'create' || !folderName) {
          throw new Error('Usage: email folder create <name>')
        }
        const imap = imapImpl(account.imap)
        if (typeof imap.createFolder !== 'function') {
          throw new Error('IMAP client does not support createFolder')
        }
        await imap.createFolder(folderName)
        const res = await store.recordFolderCreated({
          account: account.emailAddress,
          folder: folderName,
        })
        stdout(
          flags.json
            ? `${JSON.stringify(res)}\n`
            : `Created folder '${folderName}'\n`,
        )
        return 0
      }

      if (cmd === 'flag') {
        const id = positionals[1]
        if (!id) {
          throw new Error(
            'Usage: email flag <id> [--add <flags>] [--remove <flags>]',
          )
        }
        const email = store.get(id)
        if (!email) throw new Error(`Email not found: ${id}`)
        const toAdd = splitCsv(flags.add)
        const toRemove = splitCsv(flags.remove)
        if (toAdd.length === 0 && toRemove.length === 0) {
          throw new Error('Specify --add <flags> and/or --remove <flags>')
        }
        const imap = imapImpl(account.imap)
        if (
          email.uid > 0 &&
          account.imap?.host &&
          typeof imap.setFlags === 'function'
        ) {
          if (toAdd.length > 0) {
            await imap.setFlags({
              folder: email.folder,
              uid: email.uid,
              flags: toAdd,
              mode: 'add',
            })
          }
          if (toRemove.length > 0) {
            await imap.setFlags({
              folder: email.folder,
              uid: email.uid,
              flags: toRemove,
              mode: 'remove',
            })
          }
        }
        const removeSet = new Set(toRemove)
        const nextFlags = [
          ...new Set([
            ...(email.flags || []).filter((f) => !removeSet.has(f)),
            ...toAdd,
          ]),
        ]
        const updated = await store.recordFlagsChanged(id, { flags: nextFlags })
        stdout(
          flags.json
            ? `${JSON.stringify(updated, null, 2)}\n`
            : `Updated flags on ${updated.id}: ${JSON.stringify(updated.flags)}\n`,
        )
        return 0
      }

      if (cmd === 'allow') {
        const target = positionals[1]
        if (!target)
          throw new Error('Usage: email allow <id> [--reason <text>]')
        const updated = await store.allowEmail(target, {
          decidedBy: flags['decided-by'] || 'triage',
          reason: flags.reason || 'Allowed by triage',
        })
        stdout(
          flags.json
            ? `${JSON.stringify(updated, null, 2)}\n`
            : `Allowed ${updated.id} (${updated.fromAddress})\n`,
        )
        return 0
      }

      if (cmd === 'quarantine') {
        const target = positionals[1]
        if (!target) {
          throw new Error(
            'Usage: email quarantine <id> --summary "<safe summary>" [--reason "<reason>"]',
          )
        }
        const updated = await store.quarantineEmail(target, {
          summary: flags.summary || '',
          reason: flags.reason || 'Untrusted sender',
          decidedBy: flags['decided-by'] || 'triage',
        })
        stdout(
          flags.json
            ? `${JSON.stringify(updated, null, 2)}\n`
            : `Quarantined ${updated.id}: ${updated.triageSummary}\n`,
        )
        return 0
      }

      if (cmd === 'allowlist') {
        const sub = positionals[1] || 'list'
        if (sub === 'add') {
          const res = await store.addAllowlist(positionals[2], {
            note: flags.note || '',
          })
          stdout(
            flags.json
              ? `${JSON.stringify(res)}\n`
              : `Allowlisted ${res.pattern} (${res.scope})\n`,
          )
          return 0
        }
        if (sub === 'remove' || sub === 'rm') {
          const res = await store.removeAllowlist(positionals[2])
          stdout(
            flags.json
              ? `${JSON.stringify(res)}\n`
              : `Removed ${res.removed}\n`,
          )
          return 0
        }
        const rows = store.listAllowlist()
        stdout(
          flags.json
            ? `${JSON.stringify(rows, null, 2)}\n`
            : rows
                .map(
                  (r) =>
                    `${r.pattern} (${r.scope})${r.note ? ` — ${r.note}` : ''}\n`,
                )
                .join('') || 'Allowlist is empty.\n',
        )
        return 0
      }

      if (cmd === 'draft') {
        const isReply = positionals[1] === 'reply'
        const replyId = isReply ? positionals[2] : flags['reply-to'] || ''
        const draft = await createDraft({
          store,
          account,
          to: splitCsv(flags.to),
          cc: splitCsv(flags.cc),
          subject: flags.subject,
          body: flags.body || '',
          inReplyToEmailId: replyId,
          folder: flags.folder || null,
          localOnly: Boolean(flags['local-only']),
          imapImpl,
        })
        stdout(
          flags.json
            ? `${JSON.stringify(draft, null, 2)}\n`
            : `Created draft ${draft.id} in ${draft.folder} (uid=${draft.imap_uid})\n`,
        )
        return 0
      }

      if (cmd === 'send') {
        if (!flags['confirm-send']) {
          throw new Error(
            'Pass --confirm-send alongside allowSend: true in config to transmit mail via SMTP',
          )
        }
        const res = await sendEmail({
          store,
          account,
          to: splitCsv(flags.to),
          cc: splitCsv(flags.cc),
          subject: flags.subject,
          body: flags.body || '',
          inReplyToEmailId: flags['reply-to'] || '',
          allowSend: config.allowSend,
        })
        stdout(
          flags.json
            ? `${JSON.stringify(res)}\n`
            : `Sent ${res.messageId} to ${res.to.join(', ')}\n`,
        )
        return 0
      }

      if (cmd === 'move') {
        const id = positionals[1]
        const targetFolder = positionals[2]
        if (!id || !targetFolder)
          throw new Error('Usage: email move <id> <targetFolder>')
        const email = store.get(id)
        if (!email) throw new Error(`Email not found: ${id}`)
        if (email.uid > 0 && account.imap?.host) {
          await imapImpl(account.imap).move({
            folder: email.folder,
            uid: email.uid,
            targetFolder,
          })
        }
        const updated = await store.recordMove(id, { toFolder: targetFolder })
        stdout(
          flags.json
            ? `${JSON.stringify(updated, null, 2)}\n`
            : `Moved ${updated.id} -> ${targetFolder}\n`,
        )
        return 0
      }

      if (cmd === 'events') {
        const rows = store.listEvents({
          sinceSeq: Number(flags.since || 0),
          type: flags.type || null,
          limit: Number(flags.limit || 50),
        })
        stdout(
          flags.json
            ? `${JSON.stringify(rows, null, 2)}\n`
            : rows
                .map(
                  (r) =>
                    `#${r.seq} ${r.type} ${new Date(r.timestamp).toISOString()}\n`,
                )
                .join('') || 'No events.\n',
        )
        return 0
      }

      throw new Error(`Unknown email command: ${cmd}`)
    } finally {
      await store.close()
    }
  }

  return { run }
}

module.exports = {
  parseEmailArgs,
  EmailCli,
}
