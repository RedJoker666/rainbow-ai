import type { TFunction } from 'i18next'
import { z } from 'zod'

import type { ManagedDrawingPreset } from '../history-api'

export const maxDrawingPresets = 32

export function drawingPresetFormSchema(
  t: TFunction,
  presets: ManagedDrawingPreset[]
) {
  return z.object({
    presets: z
      .array(
        z
          .object({
            presetId: z.string().optional(),
            category: z.string().trim().optional(),
            difficulty: z.string().trim().optional(),
            technology: z.string().optional(),
            cover: z.string().trim().optional(),
            title: z
              .string()
              .trim()
              .min(1, t('Required'))
              .refine(
                (title) => [...title].length <= 80,
                t('Enter at most {{count}} characters', { count: 80 })
              ),
            prompt: z
              .string()
              .trim()
              .min(1, t('Required'))
              .refine(
                (prompt) => new TextEncoder().encode(prompt).length <= 4000,
                t('Enter a prompt of at most 4,000 UTF-8 bytes.')
              ),
            checks: z.string(),
            enabled: z.boolean(),
          })
          .transform((preset, ctx) => {
            const existing = presets.find((item) => item.id === preset.presetId)
            const checks =
              existing &&
              visualChecksDraft(existing.requirements ?? existing.checks) ===
                preset.checks
                ? existing.checks
                : preset.checks
                    .split('\n')
                    .map((line) => line.trim())
                    .filter(Boolean)
            if (
              checks.length > 12 ||
              checks.some((check) => [...check].length > 120)
            ) {
              ctx.addIssue({
                code: 'custom',
                path: ['checks'],
                message: t(
                  'Enter up to 12 checks of at most 120 characters each.'
                ),
              })
              return z.NEVER
            }
            return { ...preset, checks }
          })
      )
      .max(maxDrawingPresets),
  })
}

export type DrawingPresetDraft = z.input<
  ReturnType<typeof drawingPresetFormSchema>
>
export type DrawingPresetForm = z.output<
  ReturnType<typeof drawingPresetFormSchema>
>

export function visualChecksDraft(checks: string[]): string {
  return checks.join('\n').replaceAll(/\r\n?/g, '\n')
}
