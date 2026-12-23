import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'

import '@/styles/featured-gallery.css'

import {
  useFeaturedGallery,
  useFeaturedScope,
  type FeaturedItem,
} from './featured-api'
import { FeaturedCarousel } from './featured-carousel'
import { FeaturedViewer } from './featured-viewer'

export function FeaturedGallery(props: { active: boolean }) {
  const { t } = useTranslation()
  const scope = useFeaturedScope()
  const query = useFeaturedGallery(props.active)

  if (!scope) return null
  if (query.isError) {
    return props.active ? (
      <div role='alert'>
        <ErrorState
          className='min-h-0'
          title={t('Could not load featured artwork.')}
          onRetry={() => void query.refetch()}
        />
      </div>
    ) : null
  }
  if (!query.data) {
    return props.active ? (
      <div role='status'>
        <LoadingState className='min-h-24' size='sm' />
      </div>
    ) : null
  }
  return (
    <FeaturedCollection
      key={scope}
      active={props.active}
      items={query.data.items}
      defaultId={query.data.default_id}
    />
  )
}

function FeaturedCollection(props: {
  active: boolean
  items: FeaturedItem[]
  defaultId: string
}) {
  const [selectedId, setSelectedId] = useState(props.defaultId)
  const [viewingId, setViewingId] = useState('')
  const [foreground, setForeground] = useState(!document.hidden)
  const stage = useRef<HTMLDivElement>(null)
  const index = props.items.findIndex((item) => item.id === selectedId)
  const viewed = props.items.find((item) => item.id === viewingId)

  useEffect(() => {
    const update = () => setForeground(!document.hidden)
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [])

  // Remember the actual selection across reorders and tabs, not its old slot
  // or the administrator's potentially new default.
  if (index < 0 && selectedId !== props.defaultId) {
    setSelectedId(props.defaultId)
  }
  if (!props.active) {
    if (viewingId) setViewingId('')
    return null
  }

  return (
    <>
      {index >= 0 && (
        <div ref={stage} className='featured-gallery min-w-0'>
          <FeaturedCarousel
            index={index}
            items={props.items}
            enabled={foreground && !viewingId}
            onSelect={setSelectedId}
            onOpen={setViewingId}
          />
        </div>
      )}
      {viewingId && (
        <FeaturedViewer
          item={viewed}
          active={foreground}
          onClose={() => setViewingId('')}
          returnFocus={() =>
            stage.current?.querySelector<HTMLElement>(
              '[aria-current="true"]'
            ) ?? null
          }
        />
      )}
    </>
  )
}
