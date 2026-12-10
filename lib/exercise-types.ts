import { z } from 'zod'

// Identifiers are used as dictionary keys in both the editor and saved attempts.
const identifier = z.string().regex(/^[\w-]{1,100}$/).refine(
  value => !Object.prototype.hasOwnProperty.call(Object.prototype, value) && value !== 'prototype',
  'Choose a different identifier.',
)
const text = z.string().max(20_000)
const label = z.string().trim().min(1).max(4_000)
const choices = z.array(label).max(100)
const common = {
  id: identifier, prompt: text, explanation: text,
  missingMaterial: z.string().trim().min(1).max(2_000).optional(),
  keySource: z.enum(['worksheet', 'inferred']),
}
const partSchema = z.discriminatedUnion('type', [
  z.object({ ...common, type: z.literal('choice'), multiple: z.boolean(), options: choices, correct: choices }),
  z.object({ ...common, type: z.literal('blank'), accepted: choices }),
  z.object({ ...common, type: z.literal('match'), left: choices, right: choices, correct: choices }),
  z.object({ ...common, type: z.literal('order'), items: choices, correct: choices }),
  z.object({ ...common, type: z.literal('written'), rubric: text, example: text }),
])
export type ExercisePart = z.infer<typeof partSchema>

const unique = (values: string[]) => new Set(values).size === values.length
const subset = (values: string[], allowed: string[]) => values.every(value => allowed.includes(value))
function validKey(part: ExercisePart) {
  if (part.missingMaterial) return true
  switch (part.type) {
    case 'choice': return part.options.length >= 2 && unique(part.options) && unique(part.correct)
      && part.correct.length > 0 && (part.multiple || part.correct.length === 1) && subset(part.correct, part.options)
    case 'blank': return part.accepted.length > 0
    case 'match': return part.left.length >= 2 && unique(part.left) && unique(part.right)
      && part.right.length >= 2 && part.correct.length === part.left.length && subset(part.correct, part.right)
    case 'order': return part.items.length >= 2 && unique(part.items) && unique(part.correct)
      && part.correct.length === part.items.length && subset(part.correct, part.items)
    case 'written': return Boolean(part.rubric.trim() && part.example.trim())
  }
}

export const exerciseDefinitionSchema = z.object({
  feedbackLanguage: z.string().trim().min(1).max(100),
  questions: z.array(z.object({
    id: identifier, label: z.string().max(500), prompt: text, page: z.number().int().positive(),
    figure: z.boolean().optional(), parts: z.array(partSchema).min(1).max(100),
  })).min(1).max(1000),
}).superRefine((definition, context) => {
  const partIds = new Set<string>()
  if (!unique(definition.questions.map(q => q.id))) context.addIssue({ code: 'custom', message: 'Question IDs must be unique.' })
  definition.questions.forEach((question, qi) => {
    question.parts.forEach((part, pi) => {
      if (partIds.has(part.id) || !validKey(part)) context.addIssue({
        code: 'custom', path: ['questions', qi, 'parts', pi], message: 'Each part needs a unique ID and a valid answer key.',
      })
      partIds.add(part.id)
    })
  })
})

export type ExerciseDefinition = z.infer<typeof exerciseDefinitionSchema>
export type ExerciseQuestion = ExerciseDefinition['questions'][number]
export const parseExerciseDefinition = (value: unknown) => exerciseDefinitionSchema.parse(value)

type PublicPart<P> = P extends ExercisePart
  ? Omit<P, 'explanation' | 'keySource' | 'accepted' | 'correct' | 'example' | 'rubric'>
  : never
export type PracticePart = PublicPart<ExercisePart>
export type PracticeQuestion = Omit<ExerciseQuestion, 'parts'> & { parts: PracticePart[] }
export type PracticeDefinition = Omit<ExerciseDefinition, 'questions'> & { questions: PracticeQuestion[] }
export type ExerciseAnswers = Record<string, string | string[]>
export type PartResult = { correct: boolean; expected: string; feedback: string }
export type AttemptSummary = {
  id: string; version: number; status: 'draft' | 'pending' | 'graded'
  createdAt: string; submittedAt: string | null; correct: number; total: number; graded: number
}
export type AttemptView = AttemptSummary & {
  revision: number; definition: PracticeDefinition; answers: ExerciseAnswers; results: Record<string, PartResult>; error: string | null
}
export type ExerciseOverview = {
  version: number; definition: PracticeDefinition; sourceUrl: string; pageImageBase: string
  attempts: AttemptSummary[]; stats: { best: number | null; latest: number | null; average: number | null }; activeId: string | null
}
