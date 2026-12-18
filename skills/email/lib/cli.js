const { Imap } = require('@sullux/email-client')
const { loadEmailConfig } = require('./config')
const { importFromComsDb, readComsInteractions } = require('./comsAdapter')
const {
  createEventsClient,
  ensureEmailDaemonReady,
  resolveEventsEndpoint,
} = require('./eventsBridge')
const { EmailStore } = require('./store')
const {
  createDraft,
  createFolder,
  flagEmail,
  moveEmail,
  sendEmail,
} = require('./sync')

const VALUE_REQUIRED_FLAGS = new Set([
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
  'before-uid',
  'since-uid',
  'since',
  'type',
  'add',
  'remove',
  'endpoint',
  'events-dir',
  'events-bin',
  'token',
])

const VALUELESS_FLAGS = new Set([
  'help',
  'json',
  'all-folders',
  'backfill',
  'raw',
  'local-only',
  'confirm-send',
  'no-autostart',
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
          !VALUELESS_FLAGS.has(key) &&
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

All email state and IMAP/SMTP orchestration live in the profile events daemon
(<profile>/.page/events/events.db, configured via <profile>/.page/email/config.yaml).

Commands:
  sync                            Trigger IMAP catchup/backfill (or --coms-db import) via events daemon
    [--folder <name> | --all-folders] [--backfill] [--limit 100] [--before-uid <n>] [--coms-db <path>]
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
  --config <path>      Email YAML/JSON config path (default: <profile>/.page/email/config.yaml)
  --account <addr>     Select configured account
  --endpoint <url>     Explicit events daemon endpoint (unix://... or http(s)://...)
  --events-dir <dir>   Override profile events directory
  --no-autostart       Do not auto-start local events daemon
  --json               JSON output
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
    (a) =>
      a.emailAddress === accountFlag ||
      a.name === accountFlag ||
      a.id === accountFlag,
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
  execFileSyncImpl,
} = {}) => {
  const run = async (argv = []) => {
    const { positionals, flags } = parseEmailArgs(argv)
    const cmd = positionals[0]
    if (!cmd || flags.help || cmd === 'help') {
      stdout(HELP_TEXT)
      return 0
    }
    if (cmd === 'watch') {
      stderr(
        'email watch has been retired; use `events daemon start` + `events hooks` + `events router start`.\n',
      )
      return 1
    }

    const config = loadEmailConfig({
      configPath: flags.config || null,
      env,
    })
    if (flags['coms-db']) config.comsDb = flags['coms-db']
    const account = selectAccount(config, flags.account)

    const conn = resolveEventsEndpoint({
      eventsDir: flags['events-dir'] || null,
      endpointFlag: flags.endpoint || null,
      tokenFlag: flags.token || null,
      env,
    })
    await ensureEmailDaemonReady({
      conn,
      emailConfigPath: config.loadedFrom,
      noAutostart: Boolean(flags['no-autostart']),
      eventsBin: flags['events-bin'] || 'events',
      ...(execFileSyncImpl ? { execFileSyncImpl } : {}),
    })

    const eventsClient = createEventsClient(conn)
    const store = EmailStore({
      dbPath: conn.dbPath,
      eventsClient,
      now,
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

        const direction = flags.backfill ? 'backfill' : 'catchup'
        const folders = flags.folder
          ? [flags.folder]
          : flags['all-folders'] && account.imap?.host
            ? (await imapImpl(account.imap).listFolders()).map((f) => f.name)
            : [undefined]

        const receipts = []
        for (const folder of folders) {
          const receipt = await store.triggerSync({
            account: account.emailAddress,
            folder,
            direction,
            ...(flags.limit ? { limit: Number(flags.limit) } : {}),
            ...(flags['since-uid']
              ? { sinceUid: Number(flags['since-uid']) }
              : {}),
            ...(flags['before-uid']
              ? { beforeUid: Number(flags['before-uid']) }
              : {}),
          })
          receipts.push({ folder: folder || 'configured', ...receipt })
        }
        stdout(
          flags.json
            ? `${JSON.stringify({ direction, receipts })}\n`
            : `Triggered ${direction} sync (${receipts.length} request${receipts.length === 1 ? '' : 's'}).\n`,
        )
        return 0
      }

      if (cmd === 'search') {
        const query = positionals.slice(1).join(' ').trim()
        if (config.comsDb && !flags.folder && !flags.trust) {
          const comsHits = readComsInteractions({
            comsDbPath: config.comsDb,
            query,
            limit: Number(flags.limit || 15),
          })
          stdout(
            flags.json
              ? `${JSON.stringify(comsHits)}\n`
              : comsHits
                  .map(
                    (h) =>
                      `[${h.id}] ${h.fromAddress} | ${h.subject}\n  ${h.bodyMarkdown.slice(0, 160)}`,
                  )
                  .join('\n') + (comsHits.length ? '\n' : 'No matches.\n'),
          )
          return 0
        }

        const hits = store.search({
          query,
          account: flags.account ? account.emailAddress : null,
          folder: flags.folder || null,
          from: flags.from || null,
          trustStatus: flags.trust || null,
          limit: Number(flags.limit || 15),
          snippetChars: Number(flags['snippet-chars'] || 240),
        })
        if (flags.json) {
          stdout(`${JSON.stringify(hits)}\n`)
        } else if (hits.length === 0) {
          stdout('No matching emails.\n')
        } else {
          for (const h of hits) {
            stdout(
              `[${h.id}] (${h.trustStatus}) ${h.folder} | ${h.fromAddress} | ${h.subject}\n  ${h.snippet}\n`,
            )
          }
        }
        return 0
      }

      if (cmd === 'read') {
        const targetId = positionals[1]
        if (!targetId) throw new Error('Usage: email read <id|messageId>')
        const email = store.get(targetId, { lines: flags.lines || null })
        if (!email) throw new Error(`Email not found: ${targetId}`)
        const isQuarantined = email.trustStatus === 'quarantined' && !flags.raw
        const outObj = isQuarantined
          ? {
              id: email.id,
              account: email.account,
              folder: email.folder,
              fromAddress: email.fromAddress,
              subject: email.subject,
              receivedAt: email.receivedAt,
              trustStatus: email.trustStatus,
              quarantineReason: email.quarantineReason,
              triageSummary: email.triageSummary,
              note: 'Raw body omitted because email is quarantined (pass --raw to inspect).',
            }
          : email
        if (flags.json) {
          stdout(`${JSON.stringify(outObj)}\n`)
        } else {
          stdout(`ID: ${outObj.id} (${outObj.trustStatus})\n`)
          stdout(`Account: ${outObj.account} | Folder: ${outObj.folder}\n`)
          stdout(`From: ${outObj.fromAddress}\n`)
          stdout(`Subject: ${outObj.subject}\n`)
          if (isQuarantined) {
            stdout(`Reason: ${outObj.quarantineReason}\n`)
            stdout(`Summary: ${outObj.triageSummary}\n`)
            stdout(`${outObj.note}\n`)
          } else {
            stdout(`\n${outObj.bodyMarkdown || outObj.bodyRaw || ''}\n`)
          }
        }
        return 0
      }

      if (cmd === 'thread') {
        const targetId = positionals[1]
        if (!targetId)
          throw new Error('Usage: email thread <id|conversationId>')
        const items = store.getThread(targetId)
        if (flags.json) {
          stdout(`${JSON.stringify(items)}\n`)
        } else {
          for (const item of items) {
            const body =
              item.trustStatus === 'quarantined' && !flags.raw
                ? `[QUARANTINED: ${item.triageSummary}]`
                : item.bodyMarkdown
            stdout(
              `[${item.id}] ${new Date(item.receivedAt).toISOString()} ${item.fromAddress}: ${item.subject}\n${body}\n---\n`,
            )
          }
        }
        return 0
      }

      if (cmd === 'folders') {
        const imap = imapImpl(account.imap)
        const list = await imap.listFolders()
        stdout(
          flags.json
            ? `${JSON.stringify(list)}\n`
            : list.map((f) => f.name).join('\n') + (list.length ? '\n' : ''),
        )
        return 0
      }

      if (cmd === 'folder') {
        const sub = positionals[1]
        const folderName = positionals[2]
        if (sub !== 'create' || !folderName) {
          throw new Error('Usage: email folder create <name>')
        }
        const res = await createFolder({
          store,
          account,
          folder: folderName,
          imapImpl,
        })
        stdout(
          flags.json
            ? `${JSON.stringify(res)}\n`
            : `Created folder ${res.folder} for ${res.account}.\n`,
        )
        return 0
      }

      if (cmd === 'flag') {
        const targetId = positionals[1]
        if (!targetId) {
          throw new Error(
            'Usage: email flag <id> [--add <flags>] [--remove <flags>]',
          )
        }
        const addFlags = splitCsv(flags.add)
        const removeFlags = splitCsv(flags.remove)
        if (addFlags.length === 0 && removeFlags.length === 0) {
          throw new Error('Specify --add <flags> and/or --remove <flags>')
        }
        const updated = await flagEmail({
          store,
          account,
          emailId: targetId,
          addFlags,
          removeFlags,
          imapImpl,
        })
        stdout(
          flags.json
            ? `${JSON.stringify(updated)}\n`
            : `Updated flags on ${updated.id}: ${JSON.stringify(updated.flags)}\n`,
        )
        return 0
      }

      if (cmd === 'allow') {
        const targetId = positionals[1]
        if (!targetId) throw new Error('Usage: email allow <id>')
        const updated = await store.allowEmail(targetId, {
          decidedBy: flags['decided-by'] || 'triage',
          reason: flags.reason || 'Allowed via CLI',
        })
        stdout(
          flags.json
            ? `${JSON.stringify(updated)}\n`
            : `Allowed ${updated.id} (${updated.subject}).\n`,
        )
        return 0
      }

      if (cmd === 'quarantine') {
        const targetId = positionals[1]
        if (!targetId) {
          throw new Error('Usage: email quarantine <id> --summary <text>')
        }
        const updated = await store.quarantineEmail(targetId, {
          summary: flags.summary || '',
          reason: flags.reason || 'Quarantined via CLI',
          decidedBy: flags['decided-by'] || 'triage',
        })
        stdout(
          flags.json
            ? `${JSON.stringify(updated)}\n`
            : `Quarantined ${updated.id}.\n`,
        )
        return 0
      }

      if (cmd === 'allowlist') {
        const sub = positionals[1]
        if (sub === 'add') {
          const pattern = positionals[2]
          const res = await store.addAllowlist(pattern, {
            note: flags.note || '',
          })
          stdout(
            flags.json
              ? `${JSON.stringify(res)}\n`
              : `Added ${res.pattern} (${res.scope}) to allowlist.\n`,
          )
          return 0
        }
        if (sub === 'remove') {
          const pattern = positionals[2]
          const res = await store.removeAllowlist(pattern)
          stdout(
            flags.json
              ? `${JSON.stringify(res)}\n`
              : `Removed ${res.removed} from allowlist.\n`,
          )
          return 0
        }
        const rows = store.listAllowlist()
        stdout(
          flags.json
            ? `${JSON.stringify(rows)}\n`
            : rows
                .map((r) => `${r.pattern}\t${r.scope}\t${r.note}`)
                .join('\n') + (rows.length ? '\n' : 'Allowlist is empty.\n'),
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
          subject: flags.subject || '',
          body: flags.body || '',
          inReplyToEmailId: replyId,
          folder: flags.folder || account.draftsFolder || 'Drafts',
          localOnly: Boolean(flags['local-only']),
        })
        stdout(
          flags.json
            ? `${JSON.stringify(draft)}\n`
            : `Saved draft ${draft.id} in ${draft.folder} (IMAP UID: ${draft.imap_uid || 0}).\n`,
        )
        return 0
      }

      if (cmd === 'send') {
        if (!flags['confirm-send']) {
          throw new Error(
            'Refusing to send without --confirm-send. Use `email draft` to prepare a draft safely.',
          )
        }
        const res = await sendEmail({
          store,
          account,
          to: splitCsv(flags.to),
          cc: splitCsv(flags.cc),
          subject: flags.subject || '',
          body: flags.body || '',
          inReplyToEmailId: flags['reply-to'] || '',
          allowSend: Boolean(account.allowSend || config.allowSend),
        })
        stdout(
          flags.json
            ? `${JSON.stringify(res)}\n`
            : `Sent email ${res.messageId || res.interactionId} to ${res.to.join(', ')}.\n`,
        )
        return 0
      }

      if (cmd === 'move') {
        const emailId = positionals[1]
        const targetFolder = positionals[2]
        const moved = await moveEmail({
          store,
          account,
          emailId,
          targetFolder,
          imapImpl,
        })
        stdout(
          flags.json
            ? `${JSON.stringify(moved)}\n`
            : `Moved ${moved.id} to ${moved.folder}.\n`,
        )
        return 0
      }

      if (cmd === 'events') {
        const evts = store.listEvents({
          sinceSeq: Number(flags.since || 0),
          type: flags.type || null,
          limit: Number(flags.limit || 50),
        })
        stdout(
          flags.json
            ? `${JSON.stringify(evts)}\n`
            : evts
                .map(
                  (e) =>
                    `${e.seq}\t${new Date(e.timestamp).toISOString()}\t${e.type}\t${JSON.stringify(e.payload)}`,
                )
                .join('\n') + (evts.length ? '\n' : ''),
        )
        return 0
      }

      throw new Error(`Unknown command: ${cmd}`)
    } finally {
      store.close()
    }
  }

  return { run }
}

module.exports = { EmailCli, parseEmailArgs }
