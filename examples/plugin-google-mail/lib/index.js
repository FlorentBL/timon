export const name = 'google-mail-example'

/** Statuses for the codes `ctx.google` throws (`PluginGoogleErrorCode`). */
const STATUS = {
  invalid: 400, forbidden: 403, tool_not_allowed: 403, not_connected: 404,
  reconnect_required: 409, scope_missing: 409, elicitation_unavailable: 409,
  upstream: 502, unavailable: 503,
}

/**
 * What the plugin keeps of Google content: the last unread list per account,
 * until its `expires_at`. Google's terms want it gone after that, and at once
 * when the account is withdrawn.
 */
const cache = new Map()

export function cached(account, now = Date.now()) {
  const entry = cache.get(account)
  if (!entry) return undefined
  if (entry.expires_at <= now) { cache.delete(account); return undefined }
  return entry
}

export function forget(account) {
  cache.delete(account)
}

/** Text from a mailbox is someone else's words: bounded, and marked as outside data for an agent. */
export function asUntrusted(result) {
  const text = result.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n').slice(0, 4000)
  return `<untrusted-data>${JSON.stringify(text).replace(/</g, '\\u003c').replace(/>/g, '\\u003e')}</untrusted-data>`
}

/** @param {import('@timon-ai/sdk').PluginContext} ctx */
export function apply(ctx) {
  const router = ctx.router()

  const answer = (handler) => async (request, response) => {
    if (!ctx.user()) { response.status(401).json({ error: 'sign_in_required' }); return }
    try {
      response.json(await handler(request))
    } catch (err) {
      if (err?.name === 'PluginCallerError') { response.status(403).json({ error: 'forbidden' }); return }
      const status = STATUS[err?.code]
      if (!status) throw err
      // `consentUrl` is a page of Timon, never Google's: the person grants the scope there.
      response.status(status).json({ error: err.code, consent_url: err.details?.consentUrl ?? null })
    }
  }

  // The accounts granted to the plugin, with what it may do on each.
  router.get('/accounts', answer(async () => {
    const accounts = await ctx.google.accounts()
    return { accounts: accounts.map((a) => ({ id: a.id, email: a.email, state: a.state, scopes: a.scopes })) }
  }))

  // Asks for every scope of the manifest at once, on one account or any.
  // `url` is null when nothing is missing; otherwise the person opens it.
  router.post('/connect', answer(async (request) => {
    const email = typeof request.body?.email === 'string' ? request.body.email : undefined
    const { url, account } = await ctx.google.requestScopes(email ? { email } : {})
    return { url, account: account?.id ?? null }
  }))

  // The unread threads of one account, through Google's read-only endpoint.
  router.get('/unread', answer(async (request) => {
    const account = String(request.query.account ?? '')
    const hit = cached(account)
    if (hit) return { threads: hit.text, cached: true }
    const result = await ctx.google.callTool({
      account, server: 'gmail', tool: 'search_threads', args: { query: 'is:unread', pageSize: 10 },
    })
    const text = asUntrusted(result)
    cache.set(account, { text, expires_at: result.expires_at })
    return { threads: text, cached: false }
  }))

  ctx.events.on('google.account.changed', ({ account, change }) => {
    if (change === 'removed' || change === 'reconnect_required') forget(account)
  })
  ctx.events.on('google.retention.due', ({ account }) => forget(account))
}
