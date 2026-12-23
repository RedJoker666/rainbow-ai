import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { Dialog } from '@/components/dialog'
import { Badge } from '@/components/ui/badge'
import { getServerErrorStatus } from '@/lib/server-error-message'

import {
  useFeaturedPreview,
  usePublishFeatured,
  type FeaturedContent,
} from './featured-api'
import { FeaturedLoadState, FeaturedTitleForm } from './featured-editor'
import { FeaturedPreview } from './featured-preview'

function CoverImage(props: {
  title: string
  artwork: FeaturedContent
  cover?: string
  onError: () => void
}) {
  const [unavailable, setUnavailable] = useState(false)
  const { format, content } = props.artwork
  const source =
    format === 'html'
      ? props.cover && `data:image/png;base64,${props.cover}`
      : `data:image/${format};base64,${content}`
  if (!source || unavailable) {
    return (
      <span className='line-clamp-3 px-3 text-center font-medium break-all'>
        {props.title}
      </span>
    )
  }
  return (
    <img
      className='size-full object-contain'
      alt={props.title}
      src={source}
      onError={() => {
        setUnavailable(true)
        props.onError()
      }}
      onLoad={(event) => {
        // drawImage uses the GIF's default frame. The server generates the stored cover.
        const image = event.currentTarget
        if (!image.src.startsWith('data:image/gif;')) return
        try {
          const canvas = document.createElement('canvas')
          const scale = Math.min(
            1,
            480 / Math.max(image.naturalWidth, image.naturalHeight)
          )
          canvas.width = Math.max(1, image.naturalWidth * scale)
          canvas.height = Math.max(1, image.naturalHeight * scale)
          const context = canvas.getContext('2d')
          if (!context) {
            setUnavailable(true)
            return
          }
          context.drawImage(image, 0, 0, canvas.width, canvas.height)
          image.src = canvas.toDataURL('image/png')
        } catch {
          setUnavailable(true)
        }
      }}
    />
  )
}

export default function FeaturedPublish(props: {
  roundID: string
  onClose: () => void
}) {
  const { t } = useTranslation()
  const query = useFeaturedPreview(props.roundID, true)
  const publish = usePublishFeatured()
  const preview = query.data
  const version = preview?.version
  const [capture, setCapture] = useState<{ version: string; png: string }>()
  const onCover = useCallback(
    (png: string) => {
      if (version) setCapture({ version, png })
    },
    [version]
  )
  const cover = capture && capture.version === version ? capture.png : undefined
  const busy = publish.isPending || query.isFetching
  const denied = [publish.error, query.error].find((error) =>
    [401, 403].includes(getServerErrorStatus(error) ?? 0)
  )
  const reload = async () => {
    const result = await query.refetch()
    if (result.isSuccess) publish.reset()
  }
  const artwork = preview && (
    <FeaturedPreview
      artwork={preview}
      mode='capture'
      version={preview.version}
      onCover={onCover}
    />
  )

  return (
    <Dialog
      open
      title={t('Set as featured')}
      description={t('All signed-in users will be able to view this artwork.')}
      showCloseButton={!publish.isPending}
      onOpenChange={(open) => {
        if (!open && !publish.isPending) props.onClose()
      }}
    >
      {(!query.isSuccess || denied) && (
        <FeaturedLoadState
          title={t('Could not load the artwork preview.')}
          error={denied ?? query.error}
          onRetry={denied ? undefined : reload}
        />
      )}
      {preview && !denied && (
        <FeaturedTitleForm
          title={preview.title}
          busy={busy}
          error={publish.error}
          submitLabel={t('Publish artwork')}
          onCancel={props.onClose}
          onReload={reload}
          onSave={(title) =>
            publish.mutate(
              {
                round_id: props.roundID,
                revision: preview.revision,
                version: preview.version,
                title,
                ...(cover && preview.format === 'html' && { cover }),
              },
              {
                onSuccess: () => {
                  toast.success(t('Saved successfully'))
                  props.onClose()
                },
              }
            )
          }
        >
          {(title) => (
            <div className='grid min-w-0 items-center gap-3 sm:grid-cols-[2fr_1fr]'>
              <div className='bg-muted aspect-video min-w-0 overflow-hidden rounded-lg border'>
                {artwork}
              </div>
              <figure className='grid min-w-0 gap-2'>
                <figcaption className='text-muted-foreground text-xs'>
                  {t('Cover')}
                </figcaption>
                <div className='bg-muted flex aspect-video min-w-0 items-center justify-center overflow-hidden rounded-lg border'>
                  <CoverImage
                    key={preview.version}
                    title={title}
                    cover={cover}
                    artwork={preview}
                    onError={() => setCapture(undefined)}
                  />
                </div>
                <div className='flex flex-wrap gap-1'>
                  <Badge className='h-auto max-w-full break-all whitespace-normal'>
                    {preview.model}
                  </Badge>
                  <Badge
                    variant='secondary'
                    className='h-auto max-w-full break-all whitespace-normal'
                  >
                    {preview.group}
                  </Badge>
                </div>
              </figure>
            </div>
          )}
        </FeaturedTitleForm>
      )}
    </Dialog>
  )
}
