import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { z } from 'zod'
import { getCoursesRootPath, getEnvironmentCoursesRoot } from '@/lib/course-settings'
import { getVideoPlayerType, VIDEO_PLAYER_TYPES } from '@/lib/video-player-settings'

export const dynamic = 'force-dynamic'

const SETTINGS_KEYS = ['coursesRoot', 'autoFetchQuizzes', 'quizApiSource', 'quizApiKey', 'videoPlayer'] as const
const SETTINGS_KEYS_ARRAY: string[] = [...SETTINGS_KEYS]

const singleSettingSchema = z.object({
  key: z.enum(['coursesRoot', 'autoFetchQuizzes', 'quizApiSource', 'quizApiKey']),
  value: z.union([z.string(), z.boolean()]),
}).or(z.object({
  key: z.literal('videoPlayer'),
  value: z.enum(VIDEO_PLAYER_TYPES),
}))

const bulkSettingsSchema = z.object({
  coursesRoot: z.string().min(1).optional(),
  autoFetchQuizzes: z.union([z.boolean(), z.string()]).optional(),
  quizApiSource: z.enum(['the-trivia-api', 'quizapi']).optional(),
  quizApiKey: z.string().optional(),
  videoPlayer: z.enum(VIDEO_PLAYER_TYPES).optional(),
})

export async function GET() {
  try {
    const settings = await prisma.setting.findMany({
      where: { key: { in: SETTINGS_KEYS_ARRAY } },
    })

    const settingsMap: Record<string, string> = {}
    for (const s of settings) {
      settingsMap[s.key] = s.value
    }

    settingsMap.coursesRoot = await getCoursesRootPath()
    settingsMap.coursesRootSource = getEnvironmentCoursesRoot() ? 'environment' : 'settings'

    if (!settingsMap.autoFetchQuizzes) {
      settingsMap.autoFetchQuizzes = 'false'
    }

    if (!settingsMap.quizApiSource) {
      settingsMap.quizApiSource = 'quizapi'
    }

    // Always include quizApiKey in response (empty string if not set)
    settingsMap.quizApiKey = settingsMap.quizApiKey || ''
    settingsMap.videoPlayer = getVideoPlayerType(settingsMap.videoPlayer)

    return NextResponse.json(settingsMap, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    console.error('Settings fetch error:', error)
    return NextResponse.json({ error: 'Failed to fetch settings' }, { status: 500 })
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json()
    const environmentRoot = getEnvironmentCoursesRoot()
    const requestedRoot = body?.key === 'coursesRoot' ? body.value : body?.coursesRoot
    if (environmentRoot && requestedRoot !== undefined && requestedRoot !== environmentRoot) {
      return NextResponse.json(
        { error: 'The course directory is managed by COURSES_ROOT. Update the environment setting and restart the app.' },
        { status: 400 }
      )
    }

    const singleParsed = singleSettingSchema.safeParse(body)
    if (singleParsed.success) {
      const { key, value } = singleParsed.data
      const normalizedValue = typeof value === 'boolean' ? String(value) : value

      const setting = await prisma.setting.upsert({
        where: { key },
        update: { value: normalizedValue },
        create: { key, value: normalizedValue },
      })

      return NextResponse.json({ success: true, setting })
    }

    const bulkParsed = bulkSettingsSchema.safeParse(body)
    if (!bulkParsed.success) {
      return NextResponse.json(
        { error: 'Invalid request', details: bulkParsed.error.flatten() },
        { status: 400 }
      )
    }

    const entries = Object.entries(bulkParsed.data).filter(([, value]) => value !== undefined)

    if (entries.length === 0) {
      return NextResponse.json({ error: 'No settings provided' }, { status: 400 })
    }

    const savedSettings = []
    for (const [key, value] of entries) {
      const normalizedValue = typeof value === 'boolean' ? String(value) : value
      const setting = await prisma.setting.upsert({
        where: { key },
        update: { value: normalizedValue },
        create: { key, value: normalizedValue },
      })
      savedSettings.push(setting)
    }

    return NextResponse.json({ success: true, settings: savedSettings })
  } catch (error) {
    console.error('Settings update error:', error)
    return NextResponse.json({ error: 'Failed to update setting' }, { status: 500 })
  }
}
