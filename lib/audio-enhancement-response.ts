import { NextResponse } from 'next/server'
import { LessonMaterialError } from '@/lib/lesson-personal-materials'

export function audioErrorResponse(error: unknown) {
  if (error instanceof LessonMaterialError) return NextResponse.json({ error: error.message }, { status: error.status, headers: { 'Cache-Control': 'no-store' } })
  console.error('Enhanced audio API:', error)
  return NextResponse.json({ error: 'Impossibile caricare o generare l’audio migliorato. Riprova.' }, { status: 500, headers: { 'Cache-Control': 'no-store' } })
}
