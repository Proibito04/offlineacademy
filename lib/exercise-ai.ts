import 'server-only'
import { createParser } from 'eventsource-parser'
import { chatGPTAccess, ChatGPTError, storeChatGPTModel } from '@/lib/chatgpt-connection'

const API = 'https://api.openai.com/v1'
type CatalogModel = { slug: string; name: string; compatible: boolean }
export type ExerciseModelCatalog = {
  clientId: string; selected: string | null; defaultModel: string | null; models: CatalogModel[]
}
const availableModels = new Map<string, { models: CatalogModel[]; preferred: string | null; until: number }>()

function apiError(code: unknown, status: number) {
  if (code === 'subscription_sharing_usage_limit_exceeded' || status === 429) return new ChatGPTError('ChatGPT usage is limited. Review Manage usage in Settings, then retry.', 429)
  if (status === 401 || status === 403 || code === 'subscription_sharing_usage_unavailable') return new ChatGPTError('ChatGPT plan usage is unavailable. Check your connection and permissions in Settings.', 403)
  if (code === 'model_not_found' || code === 'model_not_available') return new ChatGPTError('The selected exercise model is no longer available. Review the model selection and retry.', 422)
  if (status === 400 || status === 413) return new ChatGPTError('The selected ChatGPT model could not process this input. Check the worksheet or choose another exercise model in Settings.', 422)
  return new ChatGPTError('ChatGPT could not complete this request. Try again.', 503)
}

async function expectOK(response: Response) {
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    throw apiError(body.error?.code, response.status)
  }
  return response
}

async function modelClient(deadline: AbortSignal) {
  let access = await chatGPTAccess()
  const send = async (url: string, init: RequestInit = {}) => {
    const request = () => fetch(url, {
      ...init, headers: { Authorization: 'Bearer ' + access.token, 'Content-Type': 'application/json' },
      cache: 'no-store', signal: deadline, redirect: 'error',
    })
    let response = await request()
    if (response.status === 401) {
      await response.body?.cancel()
      const renewed = await chatGPTAccess(access.token)
      if (renewed.clientId !== access.clientId) throw new ChatGPTError('The connected ChatGPT account changed. Retry with the new account.', 409)
      access = renewed
      response = await request()
    }
    return response
  }
  return { clientId: access.clientId, selected: access.selected, send }
}

// Model slugs, names and availability come from the OAuth account's public Responses catalog.
async function readCatalog(client: Awaited<ReturnType<typeof modelClient>>, fresh = false) {
  let cached = availableModels.get(client.clientId)
  if (fresh || !cached || cached.until <= Date.now()) {
    const response = await expectOK(await client.send(API + '/models').catch(error => {
      if (error instanceof ChatGPTError) throw error
      throw new ChatGPTError('Could not reach the ChatGPT model catalog. Check the connection and try again.', 503)
    }))
    const data = await response.json().catch(() => null)
    if (!Array.isArray(data?.models)) throw new ChatGPTError('ChatGPT returned an unreadable model list. Try again.', 502)
    const models: CatalogModel[] = []
    let preferred: string | null = null
    for (const entry of data.models) {
      if (!entry || entry.visibility !== 'list' || typeof entry.slug !== 'string' || !entry.slug || models.some(m => m.slug === entry.slug)) continue
      const modalities = Array.isArray(entry.input_modalities) ? entry.input_modalities : null
      const supportsPdf = modalities?.includes('image') || modalities?.includes('file')
      // Older catalogs omit modalities. Keep those entries usable, preferring explicit support for Auto.
      models.push({ slug: entry.slug, name: typeof entry.display_name === 'string' && entry.display_name.trim() ? entry.display_name : entry.slug,
        compatible: !modalities || Boolean(supportsPdf) })
      if (!preferred && supportsPdf) preferred = entry.slug
    }
    cached = { models, preferred, until: Date.now() + 5 * 60_000 }
    availableModels.set(client.clientId, cached)
  }
  const { models, preferred } = cached
  const configured = process.env.EXERCISE_AI_MODEL?.trim()
  const defaultModel = models.find(m => m.compatible && m.slug === configured)?.slug ?? preferred ?? models.find(m => m.compatible)?.slug ?? null
  return { clientId: client.clientId, selected: client.selected, defaultModel, models }
}

function requireModel(catalog: ExerciseModelCatalog, slug: string) {
  if (!catalog.models.some(m => m.slug === slug && m.compatible)) {
    throw new ChatGPTError('This model is unavailable for worksheets on the connected account. Choose a model from its current list.', 422)
  }
  return slug
}

export async function exerciseModelCatalog() {
  const client = await modelClient(AbortSignal.timeout(15_000))
  const { clientId, selected, defaultModel, models } = await readCatalog(client, true)
  return { clientId, selected, defaultModel, models }
}

export async function validateExerciseModel(slug: string): Promise<void> {
  requireModel(await exerciseModelCatalog(), slug)
}

export async function saveExerciseModel(clientId: string, slug: string | null) {
  const catalog = await exerciseModelCatalog()
  if (clientId !== catalog.clientId) throw new ChatGPTError('The connected ChatGPT account changed. Reload the model list.', 409)
  if (slug !== null) requireModel(catalog, slug)
  await storeChatGPTModel(clientId, slug)
  return { ...catalog, selected: slug }
}

export async function readExerciseAIStream(response: Response) {
  if (!response.body) throw new ChatGPTError('ChatGPT returned an empty stream. Try again.', 502)
  let text = ''
  let complete = false
  const decoder = new TextDecoder()
  const parser = createParser({
    maxBufferSize: 16_000_000,
    onEvent(event) {
      if (event.data === '[DONE]') return
      let data
      try { data = JSON.parse(event.data) }
      catch { throw new ChatGPTError('ChatGPT returned an unreadable stream. Try again.', 502) }
      switch (data.type) {
        case 'response.output_text.delta':
          if (typeof data.delta !== 'string') throw new ChatGPTError('ChatGPT returned an invalid answer.', 502)
          text += data.delta
          break
        case 'response.completed':
          complete = true
          break
        case 'response.failed':
        case 'error':
          throw apiError(data.response?.error?.code ?? data.error?.code ?? data.code, 502)
        case 'response.incomplete':
          throw new ChatGPTError('ChatGPT stopped before finishing this request. Try again.', 502)
      }
    },
  })
  const reader = response.body.getReader()
  try {
    while (!complete) {
      const { done, value } = await reader.read()
      if (done) break
      parser.feed(decoder.decode(value, { stream: true }))
    }
    parser.feed(decoder.decode())
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
  if (!complete || !text.trim()) throw new ChatGPTError('ChatGPT did not return a complete answer. Try again.', 502)
  return text
}

type TextInput = { type: 'input_text'; text: string }
type FileInput = { type: 'input_file'; filename: string; file_data: string }

export async function requestExerciseAI(instructions: string, input: { text: string; model?: string; pdf?: { name: string; data: Buffer } }, signal?: AbortSignal) {
  const content: Array<TextInput | FileInput> = [{ type: 'input_text', text: input.text }]
  if (input.pdf) content.push({ type: 'input_file', filename: input.pdf.name, file_data: 'data:application/pdf;base64,' + input.pdf.data.toString('base64') })
  const timeout = AbortSignal.timeout(180_000)
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout
  try {
    const client = await modelClient(deadline)
    let catalog = await readCatalog(client)
    const desired = input.model ?? client.selected
    // The worker can have an older catalog than the web process where a model was selected.
    if (desired && !catalog.models.some(m => m.slug === desired && m.compatible)) catalog = await readCatalog(client, true)
    const model = desired ? requireModel(catalog, desired) : catalog.defaultModel
    if (!model) throw new ChatGPTError('No worksheet-compatible model is available for this ChatGPT account.', 422)
    const response = await client.send(API + '/responses', {
      method: 'POST', body: JSON.stringify({ model, instructions, input: [{ role: 'user', content }], store: false, stream: true }),
    })
    // Entitlements can change while a catalog is cached in a long-running worker.
    if (response.status === 404 || response.status === 403) availableModels.delete(client.clientId)
    return await readExerciseAIStream(await expectOK(response))
  } catch (error) {
    if (signal?.aborted) throw signal.reason
    if (error instanceof ChatGPTError) throw error
    throw new ChatGPTError(timeout.aborted ? 'ChatGPT took too long to respond. Try again.' : 'The ChatGPT connection was interrupted. Try again.', 503)
  }
}

