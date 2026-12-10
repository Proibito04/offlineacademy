'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ExerciseModelSettings } from '@/components/ExerciseModelSettings'

type Status = { connected: boolean; exerciseModel: string | null; active: string | null; registrations: { clientId: string; email?: string }[] }

export function ChatGPTSettings() {
  const [status, setStatus] = useState<Status>()
  const [localURL, setLocalURL] = useState('')
  const [onServer, setOnServer] = useState(false)
  const [sshHost, setSshHost] = useState('')
  const [sshPort, setSshPort] = useState('6969')
  const [selected, setSelected] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [welcome, setWelcome] = useState(false)
  const [busy, setBusy] = useState(false)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    const url = new URL(window.location.href)
    const localBrowser = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    setOnServer(url.protocol === 'http:' && url.hostname === '127.0.0.1')
    setLocalURL('http://127.0.0.1:' + (localBrowser && url.protocol === 'http:' ? url.port || '80' : '1455') + '/settings#chatgpt')
    if (!localBrowser) {
      setSshHost(url.hostname)
      if (url.protocol === 'http:' && url.port) setSshPort(url.port)
    }
    const result = url.searchParams.get('chatgpt')
    if (result === 'welcome') setWelcome(true)
    if (result === 'connected') setMessage('ChatGPT is connected. You can return to your usual OfflineAcademy address.')
    if (result === 'permission') setMessage('Signed in. Enable ChatGPT plan usage to generate or grade exercises.')
    if (url.searchParams.has('chatgptError')) setError(url.searchParams.get('chatgptError') || 'Sign-in failed.')
    if (result || url.searchParams.has('chatgptError')) {
      url.searchParams.delete('chatgpt')
      url.searchParams.delete('chatgptError')
      window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash)
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    async function refresh() {
      try {
        const response = await fetch('/api/chatgpt', { cache: 'no-store', signal: controller.signal })
        if (!response.ok) throw new Error('Could not load the ChatGPT connection.')
        const next: Status = await response.json()
        setStatus(next)
        setSelected(previous => previous && next.registrations.some(r => r.clientId === previous) ? previous : next.active || next.registrations[0]?.clientId || '')
      } catch {
        if (!controller.signal.aborted) setError('Could not load the ChatGPT connection.')
      }
    }
    void refresh()
    window.addEventListener('focus', refresh)
    return () => { controller.abort(); window.removeEventListener('focus', refresh) }
  }, [reload])

  const reset = () => { setError(''); setMessage('') }
  async function disconnect() {
    setBusy(true)
    reset()
    try {
      const response = await fetch('/api/chatgpt?action=disconnect', { method: 'POST' })
      if (!response.ok) throw new Error('Could not disconnect ChatGPT.')
      const { revoked } = await response.json()
      setMessage(revoked ? 'ChatGPT disconnected.' : 'Disconnected locally. Confirm revocation in your ChatGPT account settings.')
      setReload(n => n + 1)
    } catch { setError('Could not disconnect ChatGPT. Try again.') }
    finally { setBusy(false) }
  }
  const normalizedHost = sshHost.trim()
  const valid = /^(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*@)?[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(normalizedHost) && /^\d+$/.test(sshPort) && Number(sshPort) > 0 && Number(sshPort) <= 65535
  const command = valid ? 'ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:1455:127.0.0.1:' + sshPort + ' ' + normalizedHost : ''
  const reg = status?.registrations.find(r => r.clientId === status.active)
  return (
    <Card id="chatgpt" className="mb-6">
      <CardHeader>
        <CardTitle>ChatGPT for exercises</CardTitle>
        <CardDescription>Use your ChatGPT plan to turn worksheets into exercises and get feedback on written answers.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {status ? <>
          {reg && <p className="text-sm">{status.connected ? 'Using ChatGPT plan' : 'ChatGPT plan permission needed'}{reg.email ? ' · ' + reg.email : ''}</p>}
          {status.connected && reg && <ExerciseModelSettings key={reg.clientId} clientId={reg.clientId} saved={status.exerciseModel} />}
          {onServer && <form method="post" action={'/api/chatgpt' + (selected ? '?client=' + encodeURIComponent(selected) : '')} className="space-y-3">
            {status.registrations.length > 0 && <div className="space-y-1">
              <Label htmlFor="chatgpt-account">ChatGPT account</Label>
              <select id="chatgpt-account" className="w-full rounded-md border bg-background p-2 text-sm" value={selected} onChange={e => setSelected(e.target.value)}>
                {status.registrations.map(r => <option key={r.clientId} value={r.clientId}>{r.email || 'ChatGPT account'} · {r.clientId.slice(-6)}</option>)}
                <option value="">Use a different account</option>
              </select>
            </div>}
            <Button type="submit" variant={status.connected ? 'outline' : 'default'}>Continue with ChatGPT</Button>
          </form>}
          {!onServer && localURL && <details open={!status.connected}>
            <summary className="cursor-pointer text-sm font-medium">{status.connected ? 'Reconnect from a computer' : 'Connect from a computer'}</summary>
            <div className="mt-3 space-y-3 text-sm">
              {sshHost !== '' || localURL.includes(':1455/') ? <>
                <p>Run the SSH tunnel on your computer. Keep it open until sign-in finishes.</p>
                <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
                  <div><Label htmlFor="chatgpt-ssh">SSH destination</Label><Input id="chatgpt-ssh" value={sshHost} onChange={e => setSshHost(e.target.value)} placeholder="user@raspberrypi" /></div>
                  <div><Label htmlFor="chatgpt-port">Pi app port</Label><Input id="chatgpt-port" inputMode="numeric" value={sshPort} onChange={e => setSshPort(e.target.value)} /></div>
                </div>
                {command && <div className="space-y-2"><code className="block break-all select-all rounded bg-muted p-3">{command}</code>
                  <Button size="sm" type="button" variant="outline" onClick={async () => {
                    try { await navigator.clipboard.writeText(command); setMessage('Tunnel command copied.') }
                    catch { setMessage('Select and copy the tunnel command above.') }
                  }}>Copy command</Button></div>}
              </> : null}
              <a className="underline" href={localURL}>Open local sign-in settings</a>
            </div>
          </details>}
          <div className="flex items-center gap-4 text-sm">
            {reg && <Button variant="outline" size="sm" type="button" disabled={busy} onClick={disconnect}>Disconnect</Button>}
            {(reg || message.includes('revocation')) && <a className="underline" href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer">Manage usage</a>}
          </div>
        </> : !error && <p className="text-sm text-muted-foreground">Loading connection…</p>}
        {message && <p className="text-sm" role="status">{message}</p>}
        {error && <p className="text-sm text-destructive" role="alert">{error} {!status && <button className="underline" onClick={() => { reset(); setReload(n => n + 1) }}>Retry</button>}</p>}
      </CardContent>
      <Dialog open={welcome} onOpenChange={setWelcome}><DialogContent>
        <DialogTitle>You’re using your ChatGPT plan</DialogTitle>
        <DialogDescription>Worksheet analysis and written corrections use your ChatGPT allowance. You can close the SSH tunnel and use OfflineAcademy on your devices.</DialogDescription>
        <div className="mt-4 flex items-center gap-4"><DialogClose asChild><Button>Got it</Button></DialogClose>
          <a className="text-sm underline" href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer">Manage usage</a></div>
      </DialogContent></Dialog>
    </Card>
  )
}
