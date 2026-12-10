import { NextRequest, NextResponse } from 'next/server'
import { browserCookie, callbackPath, ChatGPTError, completeChatGPTLogin } from '@/lib/chatgpt-connection'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const host = request.headers.get('host') || ''
  const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }
  if (!/^127\.0\.0\.1(?::[0-9]{1,5})?$/.test(host)) {
    return new NextResponse('Use the loopback address shown in Settings to finish connecting.', { status: 400, headers })
  }
  const callback = new URL(callbackPath + request.nextUrl.search, 'http://' + host)
  const settings = new URL('/settings', callback.origin)
  try {
    const outcome = await completeChatGPTLogin(callback, request.cookies.get(browserCookie)?.value)
    settings.searchParams.set('chatgpt', outcome)
  } catch (error) {
    settings.searchParams.set('chatgptError', error instanceof ChatGPTError ? error.message : 'ChatGPT sign-in failed. Try connecting again.')
  }
  const response = new NextResponse(null, { status: 303, headers: { ...headers, Location: settings.toString() + '#chatgpt' } })
  response.cookies.set(browserCookie, '', { path: callbackPath, httpOnly: true, sameSite: 'lax', maxAge: 0 })
  return response
}
