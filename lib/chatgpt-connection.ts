import 'server-only'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import { lock } from 'proper-lockfile'
import { z } from 'zod'

const ISSUER = 'https://auth.openai.com'
const RESOURCE = 'https://api.openai.com/v1'
const USE_PLAN = 'chatgpt.tokens.use.direct'
const DYNAMIC_CLIENT = 'dynamic_agent_client'
const scopes = ['openid', 'email', 'profile', 'offline_access', 'resource.invoke', USE_PLAN]
const jwks = createRemoteJWKSet(new URL('/.well-known/jwks.json', ISSUER))
export const callbackPath = '/api/chatgpt/callback'
export const browserCookie = 'oa_chatgpt_signin'

type Tokens = { access: string; refresh?: string; id: string; expiresAt: number; scopes: string[] }
type Registration = { clientId: string; sub: string; email?: string; tokens?: Tokens; welcomed?: boolean; exerciseModel?: string }
type Pending = { state: string; browser: string; nonce: string; verifier: string; callback: string; clientId: string | null; expires: number }
type Connection = { host: string; registrations: Registration[]; active: string | null; pending?: Pending }

export class ChatGPTError extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}

function statePath() {
  const db = process.env.DATABASE_URL || ''
  if (!db.startsWith('file:') || db === 'file::memory:') throw new ChatGPTError('Set a persistent SQLite database path for the ChatGPT connection.', 503)
  return path.join(path.dirname(path.resolve('prisma', db.slice(5).split('?')[0])), 'chatgpt-connection', 'connection.json')
}

async function readState(): Promise<Connection | null> {
  try { return JSON.parse(await readFile(statePath(), 'utf8')) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new ChatGPTError('Cannot read the ChatGPT connection on this server.', 503)
  }
}

// A web process and a background worker may both need to rotate the same refresh token.
async function withConnection<T>(work: (state: Connection, save: () => Promise<void>) => Promise<T>) {
  const file = statePath()
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const release = await lock(file, {
    realpath: false, stale: 30_000, update: 5_000,
    retries: { retries: 90, minTimeout: 100, maxTimeout: 500, factor: 1.15, randomize: true },
  })
  try {
    const state = await readState() || { host: 'urn:uuid:' + randomUUID(), active: null, registrations: [] }
    const save = async () => {
      const temp = file + '.' + randomUUID()
      try {
        await writeFile(temp, JSON.stringify(state), { mode: 0o600, flag: 'wx' })
        await rename(temp, file)
      } finally { await rm(temp, { force: true }) }
    }
    return await work(state, save)
  } finally { await release() }
}

function active(state: Connection | null) {
  return state?.registrations.find(reg => reg.clientId === state.active)
}

export async function chatGPTStatus() {
  const state = await readState()
  const reg = active(state)
  return {
    active: reg?.clientId ?? null,
    connected: Boolean(reg?.tokens?.scopes.includes(USE_PLAN)),
    exerciseModel: reg?.exerciseModel ?? null,
    registrations: state?.registrations.map(({ email, clientId }) => ({ email, clientId })) || [],
  }
}

const random = () => randomBytes(32).toString('base64url')
const digest = (s: string) => createHash('sha256').update(s).digest('base64url')

export async function startChatGPTLogin(origin: string, clientId: string | null) {
  const local = new URL(origin)
  if (local.protocol !== 'http:' || local.hostname !== '127.0.0.1' || local.origin !== origin) {
    throw new ChatGPTError('Open Settings through the loopback SSH tunnel to connect ChatGPT.')
  }
  return withConnection(async (state, save) => {
    const reg = clientId ? state.registrations.find(r => r.clientId === clientId) : undefined
    if (clientId && !reg) throw new ChatGPTError('Choose a saved ChatGPT registration.')
    const browser = random()
    const pending: Pending = {
      state: random(), browser: digest(browser), nonce: random(), verifier: random(),
      callback: local.origin + callbackPath, clientId, expires: Date.now() + 10 * 60_000,
    }
    state.pending = pending
    await save()
    const url = new URL('/api/accounts/authorize', ISSUER)
    url.search = new URLSearchParams({
      response_type: 'code', client_id: reg?.clientId || DYNAMIC_CLIENT, redirect_uri: pending.callback,
      resource: RESOURCE, scope: scopes.join(' '), ext_agent_host_id: state.host,
      state: pending.state, nonce: pending.nonce, code_challenge_method: 'S256', code_challenge: digest(pending.verifier),
      ...(reg ? {} : { agent_name_hint: 'OfflineAcademy' }),
      ...(reg?.tokens?.id ? { id_token_hint: reg.tokens.id } : {}),
      ...(reg?.email ? { login_hint: reg.email } : {}),
    }).toString()
    return { url, browser }
  })
}

const tokenSchema = z.object({
  access_token: z.string().min(1), refresh_token: z.string().min(1).optional(),
  id_token: z.string().min(1).optional(), scope: z.string().optional(),
  token_type: z.string().regex(/^bearer$/i), expires_in: z.number().positive(),
})
class InvalidGrantError extends ChatGPTError {}
async function exchange(parameters: Record<string, string>) {
  const response = await fetch(ISSUER + '/api/accounts/oauth/token', {
    method: 'POST', body: new URLSearchParams({ ...parameters, resource: RESOURCE }),
    signal: AbortSignal.timeout(15_000), cache: 'no-store', redirect: 'error',
  }).catch(() => { throw new ChatGPTError('OpenAI could not be reached. Try again when the server is online.', 503) })
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    const code = typeof body.error === 'string' ? body.error : body.error?.code
    if (['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused'].includes(code)) {
      throw new InvalidGrantError('Reconnect ChatGPT in Settings to continue.', 401)
    }
    throw new ChatGPTError('OpenAI could not renew or establish the connection. Try signing in again.', 503)
  }
  const parsed = tokenSchema.safeParse(await response.json().catch(() => null))
  if (!parsed.success) throw new ChatGPTError('OpenAI returned an incomplete connection. Try again.', 502)
  return parsed.data
}

export async function completeChatGPTLogin(callback: URL, cookie: string | undefined) {
  return withConnection(async (state, save) => {
    const p = state.pending
    if (!p || p.expires < Date.now() || !cookie || digest(cookie) !== p.browser ||
      callback.origin + callback.pathname !== p.callback || callback.searchParams.get('state') !== p.state) {
      throw new ChatGPTError('This sign-in has expired or belongs to another browser. Start again from Settings.')
    }
    delete state.pending
    await save()
    const code = callback.searchParams.get('code')
    const returnedId = callback.searchParams.get('client_id')
    if (callback.searchParams.has('error') || !code) throw new ChatGPTError('Sign-in was cancelled or declined. You can try again from Settings.')
    const clientId = p.clientId || returnedId
    if (!clientId || clientId === DYNAMIC_CLIENT || (p.clientId && returnedId && returnedId !== p.clientId)) {
      throw new ChatGPTError('OpenAI returned an unexpected registration. Start sign-in again.')
    }
    const result = await exchange({ grant_type: 'authorization_code', client_id: clientId, code, code_verifier: p.verifier, redirect_uri: p.callback })
    if (!result.id_token) throw new ChatGPTError('OpenAI did not return an identity token.')
    const { payload } = await jwtVerify(result.id_token, jwks, {
      issuer: ISSUER, audience: clientId, algorithms: ['RS256'], requiredClaims: ['sub', 'exp', 'nonce'],
    }).catch(() => { throw new ChatGPTError('The ChatGPT identity could not be verified. Start sign-in again.') })
    const existing = state.registrations.find(r => r.clientId === clientId)
    if (!payload.sub || payload.nonce !== p.nonce || (payload.azp && payload.azp !== clientId) ||
      (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== clientId) ||
      (existing && existing.sub !== payload.sub)) throw new ChatGPTError('The ChatGPT identity did not match this sign-in.')
    const reg = existing || { sub: payload.sub, clientId }
    if (!existing) state.registrations.push(reg)
    reg.email = typeof payload.email === 'string' ? payload.email : undefined
    reg.tokens = {
      access: result.access_token, refresh: result.refresh_token, id: result.id_token, scopes: result.scope?.split(' ') || [],
      expiresAt: Date.now() + result.expires_in * 1000,
    }
    state.active = clientId
    const enabled = reg.tokens.scopes.includes(USE_PLAN)
    const welcome = enabled && !reg.welcomed
    if (welcome) reg.welcomed = true
    await save()
    return enabled ? welcome ? 'welcome' : 'connected' : 'permission'
  })
}

export async function chatGPTAccess(rejectedAccess?: string) {
  const getTokens = (state: Connection | null) => {
    const reg = active(state)
    if (!reg?.tokens?.scopes.includes(USE_PLAN)) throw new ChatGPTError('Connect ChatGPT and enable plan usage in Settings to continue.', 401)
    return { reg, tokens: reg.tokens }
  }
  function current(tokens: Tokens) { return tokens.expiresAt > Date.now() + 60_000 && rejectedAccess !== tokens.access }
  const { reg, tokens } = getTokens(await readState())
  if (current(tokens)) return { clientId: reg.clientId, token: tokens.access, selected: reg.exerciseModel ?? null }
  return withConnection(async (state, save) => {
    const { reg, tokens } = getTokens(state)
    if (current(tokens)) return { clientId: reg.clientId, token: tokens.access, selected: reg.exerciseModel ?? null }
    if (!tokens.refresh) throw new ChatGPTError('Reconnect ChatGPT in Settings to renew access.', 401)
    const result = await exchange({ grant_type: 'refresh_token', client_id: reg.clientId, refresh_token: tokens.refresh }).catch(async error => {
      if (error instanceof InvalidGrantError) { delete reg.tokens; await save() }
      throw error
    })
    reg.tokens = {
      access: result.access_token, refresh: result.refresh_token || tokens.refresh,
      // Retain the identity token that we validated during interactive sign-in.
      id: tokens.id, scopes: result.scope === undefined ? tokens.scopes : result.scope.split(' '),
      expiresAt: Date.now() + result.expires_in * 1000,
    }
    await save()
    getTokens(state)
    return { clientId: reg.clientId, token: reg.tokens.access, selected: reg.exerciseModel ?? null }
  })
}

// The catalog is account-specific. Recheck the active account under the same lock as sign-in.
export async function storeChatGPTModel(clientId: string, model: string | null) {
  return withConnection(async (state, save) => {
    const reg = active(state)
    if (!reg || reg.clientId !== clientId || !reg.tokens?.scopes.includes(USE_PLAN)) {
      throw new ChatGPTError('The connected ChatGPT account changed. Reload the model list.', 409)
    }
    if (model) reg.exerciseModel = model
    else delete reg.exerciseModel
    await save()
  })
}

export async function disconnectChatGPT() {
  return withConnection(async (state, save) => {
    const reg = active(state)
    let revoked = true
    if (reg?.tokens?.refresh) {
      revoked = false
      for (let attempt = 0; attempt < 2; attempt++) {
        if (attempt) await new Promise(resolve => setTimeout(resolve, 300))
        try {
          const discovery = await fetch(ISSUER + '/.well-known/openid-configuration', { signal: AbortSignal.timeout(5000), cache: 'no-store', redirect: 'error' })
          if (!discovery.ok) continue
          const metadata = await discovery.json()
          const endpoint = new URL(metadata.revocation_endpoint)
          if (metadata.issuer !== ISSUER || endpoint.origin !== ISSUER) break
          const result = await fetch(endpoint, {
            method: 'POST', body: new URLSearchParams({ token: reg.tokens.refresh, token_type_hint: 'refresh_token', client_id: reg.clientId }),
            signal: AbortSignal.timeout(5000), cache: 'no-store', redirect: 'error',
          })
          if (result.status === 200) revoked = true
          if (result.status < 500) break
        } catch { /* Retry temporary connectivity errors before clearing local credentials. */ }
      }
    }
    if (reg) delete reg.tokens
    state.active = null
    delete state.pending
    await save()
    return revoked
  })
}
