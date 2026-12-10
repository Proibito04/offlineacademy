export interface EnhancedAudioVideo {
  url: string
  contentType: string
}

export interface AudioEnhancementView {
  status: 'not_generated' | 'queued' | 'processing' | 'ready' | 'failed'
  stale: boolean
  error: string | null
  video: EnhancedAudioVideo | null
  originalAudioUrl: string | null
}
