import { z } from 'zod'

export const tabSchema = z.enum(['all', 'fingerprint', 'drawing'])
const idSchema = z.string().regex(/^[0-9a-f]{32}$/)
export const dashboardSearch = z.object({
  search: z.string().max(255).optional().catch(undefined),
  view: z.enum(['manage', 'analysis', 'compare']).optional().catch(undefined),
  analysisGroup: z.string().max(64).optional().catch(undefined),
  model: z.string().max(255).optional().catch(undefined),
  challenge: z.string().max(48).optional().catch(undefined),
  job: idSchema.optional().catch(undefined),
  compare: idSchema.optional().catch(undefined),
  tab: tabSchema.optional().catch(undefined),
  group: z.string().max(64).optional().catch(undefined),
  fingerprintMine: z.boolean().optional().catch(undefined),
  drawingMine: z.boolean().optional().catch(undefined),
  preset: z.string().max(64).optional().catch(undefined),
  round: idSchema.optional().catch(undefined),
})
export type DashboardSearch = z.infer<typeof dashboardSearch>
export type DashboardTab = z.infer<typeof tabSchema>
