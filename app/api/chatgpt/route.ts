import { NextRequest, NextResponse } from 'next/server'
import { browserCookie, callbackPath, ChatGPTError, chatGPTStatus, disconnectChatGPT, startChatGPTLogin } from '@/lib/chatgpt-connection'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }

export async function GET() {
  try { return NextResponse.json(await chatGPTStatus(), { headers }) }
  catch { return NextResponse.json({ error: 'Could not load the ChatGPT connection.' }, { status: 503, headers }) }
}

export async function POST(request: NextRequest) {
  const origin = request.headers.get('origin')
  const host = request.headers.get('host')
  if (!origin || !host || (origin !== 'http://' + host && origin !== 'https://' + host)) {
    return NextResponse.json({ error: 'Sign-in requests must come from Settings.' }, { status: 403, headers })
  }
  try {
    if (request.nextUrl.searchParams.get('action') === 'disconnect') {
      return NextResponse.json({ revoked: await disconnectChatGPT() }, { headers })
    }
    const result = await startChatGPTLogin(origin, request.nextUrl.searchParams.get('client'))
    const response = new NextResponse(null, { status: 303, headers: { ...headers, Location: result.url.toString() } })
    response.cookies.set(browserCookie, result.browser, { path: callbackPath, httpOnly: true, sameSite: 'lax', maxAge: 600 })
    return response
  } catch (error) {
    const message = error instanceof ChatGPTError ? error.message : 'Could not update the ChatGPT connection.'
    if (request.nextUrl.searchParams.get('action') !== 'disconnect' && /^http:\/\/127\.0\.0\.1(?::[0-9]{1,5})?$/.test(origin)) {
      const settings = new URL('/settings', origin)
      settings.searchParams.set('chatgptError', message)
      settings.hash = 'chatgpt'
      return new NextResponse(null, { status: 303, headers: { ...headers, Location: settings.toString() } })
    }
    return NextResponse.json({ error: message }, { status: error instanceof ChatGPTError ? error.status : 503, headers })
  }
}
