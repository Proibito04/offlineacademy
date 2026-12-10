import assert from 'node:assert/strict'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { NextRequest } from 'next/server'
import { POST as startRoute } from '../app/api/chatgpt/route'
import { GET as callbackRoute } from '../app/api/chatgpt/callback/route'
import { GET as modelsRoute, PUT as selectModelRoute } from '../app/api/chatgpt/models/route'
import {
  callbackPath, chatGPTAccess, chatGPTStatus, completeChatGPTLogin, disconnectChatGPT, startChatGPTLogin,
} from '../lib/chatgpt-connection'
import { readExerciseAIStream, requestExerciseAI, validateExerciseModel } from '../lib/exercise-ai'

async function verify() {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'offlineacademy-chatgpt-'))
  const database = process.env.DATABASE_URL
  const model = process.env.EXERCISE_AI_MODEL
  const originalFetch = globalThis.fetch
  process.env.DATABASE_URL = 'file:' + path.join(temp, 'verification.db')
  delete process.env.EXERCISE_AI_MODEL
  const issuer = 'https://auth.openai.com'
  const scope = 'openid email profile offline_access resource.invoke chatgpt.tokens.use.direct'
  const origin = 'http://127.0.0.1:1455'
  const credentials = path.join(temp, 'chatgpt-connection', 'connection.json')
  const { publicKey, privateKey } = await generateKeyPair('RS256')
  const jwk = { ...await exportJWK(publicKey), kid: 'mock', alg: 'RS256' }
  let clientId = 'oaiapp_mock'
  const firstModel = { slug: 'mock-model', visibility: 'list', display_name: 'First model', input_modalities: ['image', 'text'] }
  const secondModel = { slug: 'second-model', visibility: 'list', display_name: 'Second model', input_modalities: ['text', 'file'] }
  const catalogEntries = [
    { slug: 'unspecified', visibility: 'list' }, firstModel, secondModel,
    { slug: 'text-only', visibility: 'list', input_modalities: ['text'] },
    { slug: 'hidden', visibility: 'hide', input_modalities: ['image'] },
  ]
  let liveModels = catalogEntries
  let catalogFailure = false
  const responses: string[] = []
  function setModel(selection: string | null, account = clientId, requestOrigin = origin) {
    return selectModelRoute(new NextRequest(origin + '/api/chatgpt/models', {
      method: 'PUT', headers: { origin: requestOrigin, host: '127.0.0.1:1455', 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: account, model: selection }),
    }))
  }
  let nonce = ''
  let includeGrant = true
  let validSignature = true
  let refreshCount = 0
  let revocations = 0
  let authCalls = 0
  let verifier = ''
  try {
    globalThis.fetch = async (input, init) => {
      const url = input.toString()
      if (url.endsWith('/.well-known/jwks.json')) return Response.json({ keys: [jwk] })
      if (url.endsWith('/.well-known/openid-configuration')) return Response.json({ issuer, revocation_endpoint: issuer + '/api/accounts/oauth/revoke' })
      if (url.endsWith('/api/accounts/oauth/revoke')) {
        const form = init?.body as URLSearchParams
        assert.equal(form.get('token'), 'refresh-2')
        revocations++
        return new Response(null, { status: 200 })
      }
      if (url.endsWith('/api/accounts/oauth/token')) {
        const form = init?.body as URLSearchParams
        assert.equal(form.get('client_id'), clientId)
        if (form.get('grant_type') === 'refresh_token') {
          assert.equal(form.get('refresh_token'), 'refresh-1')
          refreshCount++
          await new Promise(resolve => setTimeout(resolve, 20))
          return Response.json({ access_token: 'fresh', refresh_token: 'refresh-2', expires_in: 3600, token_type: 'Bearer' })
        }
        authCalls++
        verifier = form.get('code_verifier') || ''
        assert.equal(form.get('redirect_uri'), origin + callbackPath)
        let token = await new SignJWT({ nonce, email: 'learner@example.test' }).setProtectedHeader({ alg: 'RS256', kid: 'mock' }).setSubject('local-sub').setIssuer(issuer).setAudience(clientId).setExpirationTime('1h').sign(privateKey)
        if (!validSignature) {
          const segments = token.split('.')
          segments[2] = (segments[2][0] === 'A' ? 'B' : 'A') + segments[2].slice(1)
          token = segments.join('.')
        }
        return Response.json({ access_token: 'initial', refresh_token: 'refresh-1', expires_in: 50, scope: includeGrant ? scope : 'openid', id_token: token, token_type: 'Bearer' })
      }
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer fresh')
      if (url.endsWith('/models')) return catalogFailure ? Response.json({}, { status: 503 }) : Response.json({ models: liveModels })
      if (url.endsWith('/responses')) {
        const body = JSON.parse(String(init?.body))
        assert.deepEqual([body.stream, body.store], [true, false])
        if (body.input[0].content.length > 1) assert.equal(body.input[0].content[1].file_data, 'data:application/pdf;base64,cGRm')
        responses.push(body.model)
        return new Response('data: {"type":"response.output_text.delta","delta":"ok"}\r\n\r\ndata: {"type":"response.completed"}\r\n\r\n')
      }
      throw new Error('Unexpected mocked endpoint')
    }
    await assert.rejects(startChatGPTLogin('https://remote.example', null))
    const login = async (registration: string | null = null) => {
      const start = await startChatGPTLogin(origin, registration)
      nonce = start.url.searchParams.get('nonce')!
      assert.equal(start.url.searchParams.get('client_id'), registration || 'dynamic_agent_client')
      const cb = new URL(callbackPath, origin)
      cb.search = new URLSearchParams({ state: start.url.searchParams.get('state')!, code: 'once', client_id: clientId }).toString()
      await assert.rejects(completeChatGPTLogin(cb, 'unrelated-browser'), /another browser/)
      return { result: completeChatGPTLogin(cb, start.browser), start, cb }
    }
    validSignature = false
    const invalid = await login()
    await assert.rejects(invalid.result, /could not be verified/)
    assert.equal((await chatGPTStatus()).active, null)
    validSignature = true
    includeGrant = false
    const denied = await login()
    assert.equal(await denied.result, 'permission')
    await assert.rejects(chatGPTAccess(), /enable plan usage/)
    assert.equal((await modelsRoute()).status, 401)
    includeGrant = true
    const granted = await login(clientId)
    assert.equal(await granted.result, 'welcome')
    assert.ok(verifier.length >= 43)
    assert.equal(granted.start.url.searchParams.get('agent_name_hint'), null)
    await assert.rejects(completeChatGPTLogin(granted.cb, granted.start.browser), /expired/)
    assert.equal(authCalls, 3)
    const { connected, registrations } = await chatGPTStatus()
    assert.equal(connected, true)
    assert.equal(registrations.length, 1)
    assert.equal((await stat(credentials)).mode & 0o777, 0o600)
    assert.equal((await stat(path.dirname(credentials))).mode & 0o777, 0o700)
    assert.deepEqual((await Promise.all([chatGPTAccess(), chatGPTAccess()])).map(r => r.token), ['fresh', 'fresh'])
    assert.equal(refreshCount, 1)
    assert.equal(await requestExerciseAI('Extract the worksheet.', { text: 'Read this.', pdf: { name: 'test.pdf', data: Buffer.from('pdf') } }), 'ok')
    const catalog = await (await modelsRoute()).json()
    assert.equal(catalog.defaultModel, firstModel.slug)
    assert.equal(catalog.selected, null)
    assert.deepEqual(catalog.models.map((m: {slug: string; compatible: boolean}) => [m.slug, m.compatible]), [
      ['unspecified', true], ['mock-model', true], ['second-model', true], ['text-only', false],
    ])
    assert.equal(catalog.models[2].name, 'Second model')
    assert.equal((await setModel('hidden')).status, 422)
    assert.equal((await setModel('text-only')).status, 422)
    assert.equal((await setModel(secondModel.slug, 'another-registration')).status, 409)
    assert.equal((await setModel(secondModel.slug, clientId, 'https://other.example')).status, 403)
    assert.equal((await setModel(secondModel.slug)).status, 200)
    assert.equal((await chatGPTStatus()).exerciseModel, secondModel.slug)
    assert.equal((await chatGPTAccess()).selected, secondModel.slug)
    process.env.EXERCISE_AI_MODEL = firstModel.slug
    await requestExerciseAI('Extract', { text: 'Read this.', pdf: { name: 'test.pdf', data: Buffer.from('pdf') } })
    await requestExerciseAI('Grade', { text: 'Correct this answer.' })
    await validateExerciseModel(firstModel.slug)
    await requestExerciseAI('Grade', { text: 'An explicit worksheet choice.', model: firstModel.slug })
    await assert.rejects(validateExerciseModel('text-only'), /unavailable/)
    await assert.rejects(requestExerciseAI('Grade', { text: 'Override', model: 'hidden' }), /unavailable/)
    liveModels = [firstModel]
    assert.equal((await (await modelsRoute()).json()).selected, secondModel.slug)
    await assert.rejects(requestExerciseAI('Grade', { text: 'No silent substitution.' }), /unavailable/)
    liveModels = catalogEntries
    process.env.EXERCISE_AI_MODEL = secondModel.slug
    assert.equal((await (await setModel(null)).json()).defaultModel, secondModel.slug)
    await requestExerciseAI('Grade', { text: 'Use server default.' })
    delete process.env.EXERCISE_AI_MODEL
    await requestExerciseAI('Grade', { text: 'Use automatic discovery.' })
    assert.deepEqual(responses, [firstModel.slug, secondModel.slug, secondModel.slug, firstModel.slug, secondModel.slug, firstModel.slug])
    assert.equal((await setModel(secondModel.slug)).status, 200)
    catalogFailure = true
    assert.equal((await modelsRoute()).status, 503)
    assert.equal((await chatGPTStatus()).exerciseModel, secondModel.slug)
    catalogFailure = false
    await assert.rejects(readExerciseAIStream(new Response('data: {"type":"response.output_text.delta","delta":"unfinished"}\n\n')), /complete answer/)
    await assert.rejects(readExerciseAIStream(new Response('data: {"type":"response.failed","response":{"error":{"code":"subscription_sharing_usage_limit_exceeded"}}}\n\n')), /usage is limited/)
    assert.equal(await disconnectChatGPT(), true)
    assert.equal(revocations, 1)
    await assert.rejects(chatGPTAccess(), /Connect ChatGPT/)
    assert.equal((await chatGPTStatus()).registrations.length, 1)
    const portHost = '127.0.0.1:1455'
    const form = (requestOrigin: string) => new NextRequest(origin + '/api/chatgpt?client=' + clientId, {
      method: 'POST', headers: { origin: requestOrigin, host: portHost },
    })
    assert.equal((await startRoute(form('https://unrelated.example'))).status, 403)
    const redirect = await startRoute(form(origin))
    assert.equal(redirect.status, 303)
    assert.match(redirect.headers.get('set-cookie') || '', /HttpOnly/i)
    const authorize = new URL(redirect.headers.get('location')!)
    nonce = authorize.searchParams.get('nonce')!
    assert.equal(authorize.searchParams.get('redirect_uri'), origin + callbackPath)
    assert.equal(authorize.searchParams.has('id_token_hint'), false)
    const callback = new NextRequest(origin + callbackPath + '?' + new URLSearchParams({ state: authorize.searchParams.get('state')!, code: 'new' }), {
      headers: { host: portHost, cookie: redirect.headers.get('set-cookie')!.split(';')[0] },
    })
    const finished = await callbackRoute(callback)
    assert.equal(finished.status, 303)
    assert.equal(finished.headers.get('location'), origin + '/settings?chatgpt=connected#chatgpt')
    assert.equal((await (await modelsRoute()).json()).selected, secondModel.slug)
    clientId = 'oaiapp_second_registration'
    assert.equal(await (await login()).result, 'welcome')
    assert.equal((await (await modelsRoute()).json()).selected, null)
    assert.equal((await setModel(firstModel.slug)).status, 200)
    clientId = 'oaiapp_mock'
    assert.equal(await (await login(clientId)).result, 'connected')
    assert.equal((await (await modelsRoute()).json()).selected, secondModel.slug)
    console.log('Verified ChatGPT sign-in, token rotation, account-specific model choices, worksheet overrides, PDF and grading requests, stream recovery, and disconnect.')
  } finally {
    globalThis.fetch = originalFetch
    if (database === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = database
    if (model === undefined) delete process.env.EXERCISE_AI_MODEL
    else process.env.EXERCISE_AI_MODEL = model
    await rm(temp, { recursive: true, force: true })
  }
}
verify().catch(error => { console.error(error); process.exitCode = 1 })
