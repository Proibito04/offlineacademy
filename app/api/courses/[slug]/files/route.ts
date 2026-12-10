import type { NextRequest } from 'next/server'
import { listCourseFiles, requireCourseForFiles, uploadCourseFile } from '@/lib/course-files'
import { materialErrorResponse, materialJson } from '@/lib/lesson-personal-materials'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
type Context = { params: Promise<{ slug: string }> }

export async function GET(_request: NextRequest, { params }: Context) {
  try {
    const { slug } = await params
    const { id } = await requireCourseForFiles(slug)
    return materialJson({ files: await listCourseFiles(id) })
  } catch (error) {
    return materialErrorResponse(error)
  }
}

export async function POST(request: NextRequest, { params }: Context) {
  try {
    const { slug } = await params
    return materialJson({ file: await uploadCourseFile(slug, request) }, 201)
  } catch (error) {
    return materialErrorResponse(error)
  }
}
