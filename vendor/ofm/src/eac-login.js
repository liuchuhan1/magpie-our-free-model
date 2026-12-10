/** Host-only login delivery. Tokens never appear in the browser response. */
import crypto from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

const LINK = /^[A-Za-z0-9_-]{16,64}$/
const BOUND_LINK = /^s256_[A-Za-z0-9_-]{32}$/
const BINDING_HEADER = 'x-ofm-login-binding'
const BINDING_SCHEME = 's256'

export function createEacLoginLink() {
  return crypto.randomBytes(24).toString('base64url')
}

// Keep the local session ID compatible with existing browser storage. On the
// wire the dot puts bound links outside the old worker's accepted alphabet.
const gatewayLink = link => BOUND_LINK.test(link) ? 's256.' + link.slice(5) : link

/** Worker API bases end in /v1; the auth and pool routes share its parent mount. */
export function eacGatewayRoot(credential) {
  return credential.base.replace(/\/v1\/*$/, '')
}

export function eacLoginStartUrl(credential, link, { browser = false } = {}) {
  const root = eacGatewayRoot(credential)
  // Only IP-literal gateways use a private CA requiring an HTTP first hop; public HTTPS domains stay HTTPS.
  const browserRoot = browser && /^https:\/\/\d+(?:\.\d+){3}(?::\d+)?(?:\/|$)/.test(root) ? root.replace(/^https:/, 'http:') : root
  return `${browserRoot}/auth/github/start?link=${encodeURIComponent(gatewayLink(link))}`
}

/**
 * A thrown request has a cause worth naming. The wire reason stays one of the
 * known buckets - the client validates it - but the transport code travels
 * alongside, so the host can log what actually went wrong instead of an
 * opaque "unreachable" three layers up.
 */
function describeError(error) {
  const code = error?.cause?.code ?? error?.code ?? error?.name
  return typeof code === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(code) ? code : 'unknown'
}
const RECEIPT_TTL = 15 * 60_000
const digest = token => crypto.createHash('sha256').update(token).digest('hex')
/** RFC 7636 S256: the gateway stores only this hash of the local verifier. */
const challengeOf = verifier => crypto.createHash('sha256').update(verifier).digest('base64url')

export function createEacLoginPoller({ credentialOf, fetch, readUser, writeUser, onSaved, now = Date.now }) {
  const inflight = new Map()
  const receipts = new Map()
  const controllers = new Map()
  const sessions = new Map()
  // PKCE-style secret per link (#1115): the link itself travels over plain http,
  // so the token goes only to whoever holds this verifier. Memory only, never
  // in a URL, log or file; an abandoned link drops out after RECEIPT_TTL.
  const verifiers = new Map()
  let generation = 0

  function verifierOf(link) {
    for (const [key, value] of verifiers) if (value.exp < now()) verifiers.delete(key)
    const entry = verifiers.get(link)
    if (entry === undefined) return undefined
    entry.exp = now() + RECEIPT_TTL
    return entry.value
  }

  function sessionFor(link) {
    for (const [key, value] of sessions) if (value.exp < now() && !controllers.has(key)) sessions.delete(key)
    if (!sessions.has(link)) sessions.set(link, { cancelled: false, exp: now() + RECEIPT_TTL })
    return sessions.get(link)
  }

  async function acknowledge(root, query, token, proof, signal) {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(3000)])
    for (let attempt = 0; attempt < 3 && !deadline.aborted; attempt++) {
      if (attempt > 0) {
        try { await delay(attempt * 100, undefined, { signal: deadline }) } catch { return }
      }
      try {
        const response = await fetch(`${root}/auth/ack?link=${query}`, {
          method: 'POST', headers: { accept: 'application/json', 'x-ofm-user': token, ...proof },
          signal: deadline,
        })
        void response.body?.cancel().catch(() => {})
        if (response.status < 500) return
      } catch { /* Retry transport errors within the same deadline. */ }
    }
  }

  async function collect(link, credential, startedGeneration, controller) {
    const cancelled = () => startedGeneration !== generation || controller.signal.aborted || sessions.get(link)?.cancelled === true
    const bound = BOUND_LINK.test(link)
    const root = eacGatewayRoot(credential)
    const query = encodeURIComponent(gatewayLink(link))
    let response, data
    const verifier = verifierOf(link)
    if (bound && verifier === undefined) return { status: 'expired' }
    const proof = verifier === undefined ? {} : { 'x-ofm-login-verifier': verifier }
    try {
      response = await fetch(`${root}/auth/poll?link=${query}&retain=1`, {
        headers: { accept: 'application/json', ...proof }, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
      })
      if (response.ok) data = await response.json().catch(() => null)
    } catch (error) { return { error: cancelled() ? 'cancelled' : 'unreachable', detail: describeError(error) } }
    if (cancelled()) return { error: 'cancelled' }
    if (data?.status === 'expired' || (bound && (response.status === 400
      || (response.ok && response.headers.get(BINDING_HEADER) !== BINDING_SCHEME)))) {
      verifiers.delete(link)
      return { status: 'expired' }
    }
    if (!response.ok) return { error: `gateway-http-${response.status}` }
    if (data?.status === 'pending') return { status: 'pending' }
    if (data?.status === 'unstarred') return { status: 'unstarred', login: typeof data.login === 'string' ? data.login : '', repo: typeof data.repo === 'string' ? data.repo : '' }
    if (data?.status !== 'ok' || typeof data.token !== 'string' || data.token === '') return { error: 'malformed' }

    const saved = writeUser({ token: data.token, login: typeof data.login === 'string' ? data.login : '', avatar: typeof data.avatar === 'string' ? data.avatar : '' })
    if (saved === null || readUser()?.token !== data.token) return { error: 'not-writable' }
    onSaved(saved)
    const result = { status: 'ok', login: saved.login }
    receipts.set(link, { hash: digest(saved.token), result, exp: now() + RECEIPT_TTL })
    // The local save is the commit point. Exhausting ACK retries leaves the
    // gateway's delivery available only until its original expiry.
    if (data.ackRequired === true) {
      await acknowledge(root, query, saved.token, proof, controller.signal)
    }
    // Redeemed: the receipt answers any retry from here, so the secret goes.
    verifiers.delete(link)
    return startedGeneration === generation ? result : { error: 'cancelled' }
  }

  return {
    async prepare(link) {
      if (typeof link !== 'string' || !LINK.test(link)) return { error: 'bad-link' }
      if (sessionFor(link).cancelled) return { error: 'cancelled' }
      const credential = credentialOf()
      if (credential === null || credential.mode !== 'worker') return { error: 'no-lane' }
      const startedGeneration = generation
      const controller = new AbortController()
      controllers.set(link, controller)
      try {
        // Restore 0.9.9 plain-link registration without requiring S256 login binding.
        const response = await fetch(eacLoginStartUrl(credential, link), {
          redirect: 'manual',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
        })
        await response.text().catch(() => {})
        if (startedGeneration !== generation || sessionFor(link).cancelled) return { error: 'cancelled' }
        return response.status === 302 ? { ok: true } : { error: `gateway-http-${response.status}` }
      } catch (error) { return { error: controller.signal.aborted ? 'cancelled' : 'unreachable', detail: describeError(error) } }
      finally {
        if (controllers.get(link) === controller) controllers.delete(link)
      }
    },
    poll(link) {
      if (typeof link !== 'string' || !LINK.test(link)) return Promise.resolve({ error: 'bad-link' })
      if (sessionFor(link).cancelled) return Promise.resolve({ error: 'cancelled' })
      const credential = credentialOf()
      if (credential === null || credential.mode !== 'worker') return Promise.resolve({ error: 'no-lane' })
      for (const [key, value] of receipts) if (value.exp < now()) receipts.delete(key)
      const receipt = receipts.get(link)
      const local = readUser()
      if (receipt !== undefined && local !== null && digest(local.token) === receipt.hash) return Promise.resolve(receipt.result)
      if (inflight.has(link)) return inflight.get(link)
      const controller = new AbortController()
      controllers.set(link, controller)
      const request = collect(link, credential, generation, controller).finally(() => {
        if (inflight.get(link) === request) inflight.delete(link)
        if (controllers.get(link) === controller) controllers.delete(link)
      })
      inflight.set(link, request)
      return request
    },
    cancel(link) {
      if (typeof link !== 'string' || !LINK.test(link)) return { error: 'bad-link' }
      const receipt = receipts.get(link)
      const local = readUser()
      // Saving is the commit point. If it already happened, report completion
      // instead of claiming cancellation or deleting an existing authorization.
      if (receipt !== undefined && local !== null && digest(local.token) === receipt.hash) return receipt.result
      sessions.set(link, { cancelled: true, exp: now() + RECEIPT_TTL })
      controllers.get(link)?.abort()
      receipts.delete(link); verifiers.delete(link)
      return { ok: true }
    },
    reset() {
      generation++
      for (const link of sessions.keys()) sessions.set(link, { cancelled: true, exp: now() + RECEIPT_TTL })
      for (const controller of controllers.values()) controller.abort()
      controllers.clear(); receipts.clear(); inflight.clear(); verifiers.clear()
    },
  }
}
