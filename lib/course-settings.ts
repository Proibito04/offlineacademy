import { prisma } from '@/lib/prisma'

export function getEnvironmentCoursesRoot(): string | undefined {
  return process.env.COURSES_ROOT?.trim() || undefined
}

export async function getCoursesRootPath(): Promise<string> {
  const environmentRoot = getEnvironmentCoursesRoot()
  if (environmentRoot) return environmentRoot

  const setting = await prisma.setting.findUnique({ where: { key: 'coursesRoot' } })
  return setting?.value.trim() || './My_Courses'
}
