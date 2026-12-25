import {
  skipToken,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type QueryFunction,
  type QueryKey,
} from '@tanstack/react-query'
import { useEffect } from 'react'
import { z } from 'zod'

import { api } from '@/lib/http-client'
import { ROLE } from '@/lib/roles'
import {
  createServerError,
  getServerErrorStatus,
  requireServerSuccess,
} from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

import { historyKey } from './history-api'

const endpoint = '/api/user/model-detection/featured'
const manage = '/api/option/model-detection/featured'
const featured = 'model-detection-featured'
const idSchema = z.string().regex(/^[0-9a-f]{32}$/)
const titleSchema = z
  .string()
  .trim()
  .min(1)
  .refine((value) => [...value].length <= 80)
const formatSchema = z.enum(['html', 'png', 'gif'])
const itemSchema = z.object({
  author: z.string().optional(),
  mine: z.boolean().optional(),
  system: z.boolean().optional(),
  preset_id: z.string().optional(),
  created_at: z.number().optional(),
  duration: z.number().optional(),
  id: idSchema,
  title: titleSchema,
  model: z.string().min(1),
  group: z.string().min(1),
  format: formatSchema,
  has_cover: z.boolean(),
})
const defaultIdSchema = z.union([idSchema, z.literal('')])
const gallerySchema = z
  .object({
    items: z.array(itemSchema),
    default_id: defaultIdSchema,
  })
  .refine(validGallery)
const pngSchema = z.base64().startsWith('iVBORw0KGgo')
const gifSchema = z.base64().regex(/^R0lGOD[ld]h/)
const coverSchema = z
  .instanceof(Blob)
  .refine((blob) => blob.type === 'image/png' && blob.size > 0)
const contentSchema = z
  .object({ format: formatSchema, content: z.string() })
  .refine((value) => {
    if (value.format === 'png') {
      return pngSchema.safeParse(value.content).success
    }
    if (value.format === 'gif') {
      return gifSchema.safeParse(value.content).success
    }
    return value.content.trim().length > 0
  })
const envelope = z.object({
  success: z.literal(true),
  data: z.unknown().optional(),
})
const revision = z.int().nonnegative()
const version = z.string().min(1)
const managedItemSchema = itemSchema.extend({
  published: z.boolean(),
  can_publish: z.boolean(),
})
const managedSchema = z
  .object({
    revision,
    items: z.array(managedItemSchema),
    default_id: defaultIdSchema,
  })
  .refine(validGallery)
const previewSchema = contentSchema.safeExtend({
  revision,
  version,
  title: titleSchema,
  group: itemSchema.shape.group,
  model: itemSchema.shape.model,
})
const publishSchema = z.strictObject({
  round_id: idSchema,
  revision,
  version,
  title: titleSchema,
  cover: pngSchema.optional(),
})
const updateSchema = z
  .strictObject({
    id: idSchema,
    revision,
    title: titleSchema.optional(),
    published: z.boolean().optional(),
  })
  .refine((value) => value.title !== undefined || value.published !== undefined)
const layoutSchema = z
  .strictObject({
    revision,
    ids: z.array(idSchema),
    default_id: defaultIdSchema,
  })
  .refine(
    ({ ids, default_id }) =>
      new Set(ids).size === ids.length &&
      (ids.length ? ids.includes(default_id) : !default_id)
  )

export type FeaturedItem = z.infer<typeof itemSchema>
export type FeaturedContent = z.infer<typeof contentSchema>
export type ManagedFeaturedItem = z.infer<typeof managedItemSchema>
export type ManagedFeaturedGallery = z.infer<typeof managedSchema>
export type FeaturedPreview = z.infer<typeof previewSchema>
type FeaturedChange = z.infer<
  typeof publishSchema | typeof updateSchema | typeof layoutSchema
>

type FeaturedContentCopy = {
  artwork: FeaturedContent
  etag: string
  lastUsed: number
  scope: number
}

const contentCopyLifetime = 30_000
const contentCopyLimit = 3
const contentCopies = new Map<string, FeaturedContentCopy>()

function validGallery(list: {
  items: (FeaturedItem & { published?: boolean })[]
  default_id: string
}): boolean {
  const ids = new Set(list.items.map((item) => item.id))
  if (ids.size !== list.items.length) return false
  const published = list.items.filter((item) => item.published !== false)
  return published.length === 0
    ? list.default_id === ''
    : published.some((item) => item.id === list.default_id)
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) throw createServerError(null)
  return result.data
}

function payload(body: unknown): unknown {
  return parse(envelope, requireServerSuccess(body)).data
}

function contentCopyKey(scope: number, id: string): string {
  return `${scope}:${id}`
}

function pruneContentCopies(scope: number, now: number): void {
  const currentScope = [...contentCopies.entries()].filter(
    ([, copy]) => copy.scope === scope
  )
  for (const [key, copy] of currentScope) {
    if (now - copy.lastUsed > contentCopyLifetime) contentCopies.delete(key)
  }
  const retained = [...contentCopies.entries()]
    .filter(([, copy]) => copy.scope === scope)
    .sort(([, left], [, right]) => left.lastUsed - right.lastUsed)
  for (const [key] of retained.slice(0, -contentCopyLimit)) {
    contentCopies.delete(key)
  }
}

function readContentCopy(
  scope: number,
  id: string,
  now = Date.now()
): FeaturedContentCopy | undefined {
  pruneContentCopies(scope, now)
  return contentCopies.get(contentCopyKey(scope, id))
}

function retainContentCopy(
  scope: number,
  id: string,
  artwork: FeaturedContent,
  etag: string,
  now = Date.now()
): void {
  const key = contentCopyKey(scope, id)
  contentCopies.delete(key)
  contentCopies.set(key, { artwork, etag, lastUsed: now, scope })
  pruneContentCopies(scope, now)
}

function clearContentCopies(
  scope?: number,
  matches: (id: string) => boolean = () => true
): void {
  for (const [key, copy] of contentCopies) {
    if (
      (scope === undefined || copy.scope === scope) &&
      matches(key.slice(key.indexOf(':') + 1))
    ) {
      contentCopies.delete(key)
    }
  }
}

function responseETag(headers: unknown): string | undefined {
  let value: unknown
  if (headers && typeof headers === 'object') {
    const candidate = headers as {
      get?: (name: string) => unknown
      etag?: unknown
      ETag?: unknown
    }
    value =
      typeof candidate.get === 'function'
        ? candidate.get('etag')
        : (candidate.etag ?? candidate.ETag)
  }
  if (Array.isArray(value)) value = value[0]
  if (typeof value !== 'string') return
  const etag = value.trim()
  return etag || undefined
}

// Cache keys and component keys need a shared generation, not a session ID.
// Renewing a bearer token within the same login must not tear down a viewer.
let generation = 1
let writes = new AbortController()
useAuthStore.subscribe(({ auth }, previous) => {
  if (
    auth.session?.sid !== previous.auth.session?.sid ||
    auth.session?.current !== previous.auth.session?.current ||
    auth.user?.id !== previous.auth.user?.id ||
    auth.user?.role !== previous.auth.user?.role
  ) {
    generation++
    writes.abort()
    writes = new AbortController()
    clearContentCopies()
  }
})

function currentFeaturedScope(admin = false): number {
  const { auth } = useAuthStore.getState()
  if (!auth.session?.current || !auth.session.sid || !auth.user?.id) return 0
  return auth.user.role >= (admin ? ROLE.ADMIN : ROLE.USER) ? generation : 0
}

export function useFeaturedScope(admin = false): number {
  return useAuthStore(({ auth }) => {
    if (!auth.session?.current || !auth.session.sid || !auth.user?.id) return 0
    return auth.user.role >= (admin ? ROLE.ADMIN : ROLE.USER) ? generation : 0
  })
}

const queryDefaults = {
  gcTime: 0,
  staleTime: 0,
  retry: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
  meta: { errorToast: false },
} as const

// A navigation can finish rendering just after its prefetch resolves. Keep
// that result long enough for the route's first observer to take it over,
// without turning the list into a longer-lived page cache.
const galleryQueryDefaults = {
  ...queryDefaults,
  gcTime: 1_000,
  staleTime: 1_000,
} as const

// A failed background refetch normally keeps the previous success. After a
// revocation that would leave an open viewer displaying withdrawn content.
function revoke(
  client: QueryClient,
  scope: number,
  status: number,
  matches: (key: QueryKey) => boolean,
  request?: QueryKey
): void {
  for (const query of client
    .getQueryCache()
    .findAll({ queryKey: [featured, scope] })) {
    if (!matches(query.queryKey)) continue
    if (query.queryKey === request) {
      query.setState({ data: undefined, dataUpdatedAt: 0 })
      continue
    }
    void query.cancel({ silent: true })
    query.setState({
      ...query.resetState,
      status: 'error',
      error: createServerError({ status }),
    })
  }
  clearContentCopies(scope, (id) =>
    matches([featured, scope, 'media', id, 'content'])
  )
}

function managementQuery(key: QueryKey): boolean {
  return key[2] === 'preview' || key[3] === 'managed'
}

function readFeatured<T>(
  scope: number,
  load: (signal: AbortSignal) => Promise<T>
): QueryFunction<T> | typeof skipToken {
  if (!scope) return skipToken
  return async ({ signal, client, queryKey }) => {
    try {
      const data = await load(signal)
      signal.throwIfAborted()
      if (currentFeaturedScope(managementQuery(queryKey)) !== scope) {
        throw new DOMException('Featured session changed', 'AbortError')
      }
      return data
    } catch (error) {
      const status = getServerErrorStatus(error)
      if (signal.aborted) throw error
      if (status === 403 && managementQuery(queryKey)) {
        revoke(client, scope, status, managementQuery, queryKey)
      } else if (status === 401 || status === 403) {
        revoke(client, scope, status, () => true, queryKey)
      } else if (status === 404) {
        revoke(
          client,
          scope,
          status,
          (key) => key[2] === queryKey[2] && key[3] === queryKey[3],
          queryKey
        )
      }
      throw error
    }
  }
}

export function useFeaturedGallery(active: boolean) {
  const client = useQueryClient()
  const scope = useFeaturedScope()
  const query = useQuery({
    ...galleryQueryDefaults,
    queryKey: [featured, scope, 'list', 'public'],
    queryFn: readFeatured(active ? scope : 0, async (signal) => {
      const { data } = await api.get(endpoint, {
        signal,
        disableDuplicate: true,
      })
      signal.throwIfAborted()
      const list = parse(gallerySchema, payload(data))
      const published = new Set(list.items.map((item) => item.id))
      revoke(
        client,
        scope,
        404,
        (key) => key[2] === 'media' && !published.has(String(key[3]))
      )
      return list
    }),
    refetchInterval: 30_000,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: true,
  })
  useEffect(() => {
    if (!active) {
      void client.cancelQueries({
        queryKey: [featured, scope, 'list', 'public'],
        type: 'inactive',
      })
    }
  }, [active, client, scope])
  return query
}

export function prefetchFeaturedGallery(
  client: QueryClient,
  signal?: AbortSignal
): Promise<void> | undefined {
  const scope = currentFeaturedScope()
  if (!scope || signal?.aborted) return
  const queryKey = [featured, scope, 'list', 'public']
  const request = client.prefetchQuery({
    ...galleryQueryDefaults,
    queryKey,
    queryFn: readFeatured(scope, async (requestSignal) => {
      const { data } = await api.get(endpoint, {
        signal: requestSignal,
        disableDuplicate: true,
      })
      requestSignal.throwIfAborted()
      const list = parse(gallerySchema, payload(data))
      const published = new Set(list.items.map((item) => item.id))
      revoke(
        client,
        scope,
        404,
        (key) => key[2] === 'media' && !published.has(String(key[3]))
      )
      return list
    }),
  })
  if (signal) {
    const cancel = () => void client.cancelQueries({ queryKey, exact: true })
    signal.addEventListener('abort', cancel, { once: true })
    void request.finally(() => signal.removeEventListener('abort', cancel))
  }
  return request
}

export function useFeaturedCover(id: string, enabled: boolean) {
  const scope = useFeaturedScope()
  const active = enabled && idSchema.safeParse(id).success ? scope : 0
  return useQuery({
    ...queryDefaults,
    // Published covers are immutable. Keep nearby cards warm briefly so a
    // horizontal swipe back does not download the same cover again.
    staleTime: Infinity,
    gcTime: 60_000,
    queryKey: [featured, active, 'media', active ? id : '', 'cover'],
    queryFn: readFeatured(active, (signal) => getFeaturedCover(id, signal)),
  })
}

export async function getFeaturedCover(
  id: string,
  signal: AbortSignal
): Promise<Blob> {
  const { data } = await api.get(`${endpoint}/${id}/cover`, {
    signal,
    responseType: 'blob',
    disableDuplicate: true,
    // Let the browser retain the eligible cover and ask this endpoint's
    // session-aware, visibility-checking handler before reusing it.
    headers: { 'Cache-Control': null },
  })
  return parse(coverSchema, data)
}

export function useFeaturedContent(
  id: string,
  enabled: boolean,
  mode: 'interactive' | 'card' = 'interactive'
) {
  const scope = useFeaturedScope()
  const active = enabled && idSchema.safeParse(id).success ? scope : 0
  const card = mode === 'card'
  return useQuery({
    ...queryDefaults,
    // Card previews are short-lived and can be reused while swiping. Opening
    // a viewer still rechecks publication without restarting a running card.
    ...(card && {
      gcTime: 60_000,
      staleTime: 60_000,
      refetchOnMount: false,
    }),
    queryKey: [
      featured,
      active,
      'media',
      active ? id : '',
      mode === 'card' ? 'card' : 'content',
    ],
    queryFn: readFeatured(active, (signal) =>
      getFeaturedContent(id, active, signal)
    ),
    refetchOnMount: 'always',
  })
}

async function getFeaturedContent(
  id: string,
  scope: number,
  signal: AbortSignal
): Promise<FeaturedContent> {
  const copy = readContentCopy(scope, id)
  const request = (etag?: string) =>
    api.get(`${endpoint}/${id}/content`, {
      signal,
      disableDuplicate: true,
      headers: etag ? { 'If-None-Match': etag } : undefined,
      validateStatus: (status) =>
        status === 304 || (status >= 200 && status < 300),
    })
  let response = await request(copy?.etag)
  if (response.status === 304) {
    const paired = readContentCopy(scope, id)
    const responseTag = responseETag(response.headers)
    if (
      copy &&
      paired?.etag === copy.etag &&
      (!responseTag || responseTag === copy.etag)
    ) {
      retainContentCopy(scope, id, paired.artwork, paired.etag)
      signal.throwIfAborted()
      if (currentFeaturedScope() === scope) return paired.artwork
    }
    // A 304 without its retained body cannot restore a representation. Ask
    // once for an unconditional response and never loop on repeated 304s.
    response = await request()
    if (response.status === 304) throw createServerError(null)
  }

  const artwork = parse(contentSchema, payload(response.data))
  const etag = responseETag(response.headers)
  signal.throwIfAborted()
  if (currentFeaturedScope() !== scope) {
    throw new DOMException('Featured session changed', 'AbortError')
  }
  if (etag) retainContentCopy(scope, id, artwork, etag)
  else clearContentCopies(scope, (cachedID) => cachedID === id)
  return artwork
}

export function useManagedFeaturedGallery(enabled: boolean) {
  const scope = useFeaturedScope(true)
  const active = enabled ? scope : 0
  return useQuery({
    ...queryDefaults,
    queryKey: [featured, active, 'list', 'managed'],
    queryFn: readFeatured(active, async (signal) => {
      const { data } = await api.get(manage, { signal, disableDuplicate: true })
      return parse(managedSchema, payload(data))
    }),
  })
}

export function useFeaturedPreview(roundID: string, enabled: boolean) {
  const scope = useFeaturedScope(true)
  const active = enabled && idSchema.safeParse(roundID).success ? scope : 0
  return useQuery({
    ...queryDefaults,
    queryKey: [featured, active, 'preview', active ? roundID : ''],
    queryFn: readFeatured(active, async (signal) => {
      const { data } = await api.post(
        `${manage}/preview`,
        { round_id: roundID },
        { signal }
      )
      return parse(previewSchema, payload(data))
    }),
  })
}

function useFeaturedMutation<T extends FeaturedChange>(
  schema: z.ZodType<T>,
  send: (input: T, signal: AbortSignal) => Promise<{ data: unknown }>
) {
  const client = useQueryClient()
  const scope = useFeaturedScope(true)
  const { signal } = writes
  return useMutation({
    mutationKey: [featured, scope],
    gcTime: 0,
    retry: false,
    meta: { errorToast: false },
    mutationFn: async (input: T): Promise<void> => {
      if (!scope) {
        throw createServerError({
          status: 403,
          code: 'SECURITY_ACTION_FORBIDDEN',
        })
      }
      signal.throwIfAborted()
      try {
        const { data } = await send(parse(schema, input), signal)
        signal.throwIfAborted()
        payload(data)
      } catch (error) {
        signal.throwIfAborted()
        const status = getServerErrorStatus(error)
        if (status === 401) revoke(client, scope, status, () => true)
        if (status === 403) revoke(client, scope, status, managementQuery)
        throw error
      }
    },
    onSuccess: async (_, input) => {
      signal.throwIfAborted()
      if ('id' in input && input.published === false) {
        revoke(
          client,
          scope,
          404,
          (key) => key[2] === 'media' && key[3] === input.id
        )
      }
      const lists = [
        [featured, scope, 'list'],
        [...historyKey, 'list', 'drawing'],
      ]
      // Also cancel a first load: invalidation alone would reuse its stale response.
      await Promise.all(
        lists.map((queryKey) => client.cancelQueries({ queryKey }))
      )
      signal.throwIfAborted()
      await Promise.all(
        lists.map((queryKey) => client.invalidateQueries({ queryKey }))
      )
      signal.throwIfAborted()
    },
  })
}

export function usePublishFeatured() {
  return useFeaturedMutation(publishSchema, (input, signal) =>
    api.post(manage, input, { signal })
  )
}

export function useUpdateFeatured() {
  return useFeaturedMutation(updateSchema, ({ id, ...body }, signal) =>
    api.put(`${manage}/${id}`, body, { signal })
  )
}

export function useLayoutFeatured() {
  return useFeaturedMutation(layoutSchema, (input, signal) =>
    api.put(`${manage}/layout`, input, { signal })
  )
}
