import { Reorder } from 'motion/react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { AutoGroupOrderItem } from '@/components/auto-group-order-item'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { Dialog } from '@/components/dialog'
import { EmptyState } from '@/components/empty-state'
import { Button } from '@/components/ui/button'
import { FieldLegend, FieldSet } from '@/components/ui/field'
import { useDialogState } from '@/hooks/use-dialog'
import { handleServerError } from '@/lib/handle-server-error'
import { getServerErrorStatus } from '@/lib/server-error-message'

import {
  useLayoutFeatured,
  useManagedFeaturedGallery,
  useUpdateFeatured,
  type ManagedFeaturedGallery,
  type ManagedFeaturedItem,
} from './featured-api'
import {
  FeaturedLoadState,
  FeaturedSaveError,
  FeaturedTitleForm,
} from './featured-editor'

type ItemEdit = {
  type: 'rename' | 'visibility'
  item: ManagedFeaturedItem
  revision: number
}

type LayoutDraft = { ids: string[]; default_id: string; revision: number }

export default function FeaturedManagement(props: { onClose?: () => void }) {
  const { t } = useTranslation()
  const query = useManagedFeaturedGallery(true)
  const layout = useLayoutFeatured()
  const update = useUpdateFeatured()
  const [edit, setEdit, dialog] = useDialogState<ItemEdit>()
  const [draft, setDraft] = useState<LayoutDraft>()
  const writing = layout.isPending || update.isPending
  const busy = writing || query.isFetching
  const denied = [update.error, layout.error, query.error].find((error) =>
    [401, 403].includes(getServerErrorStatus(error) ?? 0)
  )
  const gallery = query.data
  const closeEdit = () => {
    dialog.reset()
    update.reset()
  }
  const resetLayout = () => {
    setDraft(undefined)
    layout.reset()
  }
  const reload = async () => {
    const fresh = await query.refetch()
    if (!fresh.isSuccess) {
      handleServerError(fresh.error, t('Could not load featured artwork.'))
      return
    }
    resetLayout()
    closeEdit()
  }
  const saveItem = (changes: { title: string } | { published: boolean }) => {
    if (!edit || busy) return
    update.mutate(
      { id: edit.item.id, revision: edit.revision, ...changes },
      {
        onSuccess: () => {
          toast.success(t('Saved successfully'))
          closeEdit()
        },
      }
    )
  }
  const showError = denied || (query.isError && !draft && !edit)
  const visibility = edit?.item.published ? t('Unpublish') : t('Republish')

  const footer = draft && !denied && (
    <div className='grid w-full gap-3'>
      <FeaturedSaveError error={layout.error} busy={busy} onReload={reload} />
      <div className='flex flex-wrap justify-end gap-2'>
        <Button variant='outline' disabled={busy} onClick={resetLayout}>
          {t('Discard changes')}
        </Button>
        <Button
          disabled={busy || getServerErrorStatus(layout.error) === 409}
          onClick={() =>
            layout.mutate(draft, {
              onSuccess: () => {
                toast.success(t('Saved successfully'))
                resetLayout()
              },
            })
          }
        >
          {layout.isPending ? t('Saving...') : t('Save changes')}
        </Button>
      </div>
    </div>
  )
  const rename = edit?.type === 'rename' && !denied && (
    <FeaturedTitleForm
      title={edit.item.title}
      busy={busy}
      error={update.error}
      submitLabel={t('Save changes')}
      onCancel={closeEdit}
      onReload={reload}
      onSave={(title) => saveItem({ title })}
    />
  )
  const explanation = edit?.item.published
    ? t('Unpublishing hides this artwork but keeps a copy for later.')
    : t('All signed-in users will be able to view this artwork.')
  const details = edit?.type === 'visibility' && !denied && (
    <>
      <p className='font-medium break-all'>{edit.item.title}</p>
      <FeaturedSaveError error={update.error} busy={busy} onReload={reload} />
    </>
  )
  if (!props.onClose && rename) return rename
  if (!props.onClose && details) {
    return (
      <section className='grid gap-4 rounded-xl border p-5'>
        <h3 className='font-semibold'>{visibility}</h3>
        {details}
        <p>{explanation}</p>
        <div className='flex gap-2'>
          <Button variant='outline' disabled={busy} onClick={closeEdit}>
            {t('Cancel')}
          </Button>
          <Button
            variant={edit.item.published ? 'destructive' : 'default'}
            disabled={busy || getServerErrorStatus(update.error) === 409}
            onClick={() => saveItem({ published: !edit.item.published })}
          >
            {visibility}
          </Button>
        </div>
      </section>
    )
  }
  const content = (
    <>
      {(query.isPending || showError) && (
        <FeaturedLoadState
          title={t('Could not load featured artwork.')}
          error={denied ?? query.error}
          onRetry={denied ? undefined : () => void query.refetch()}
        />
      )}
      {gallery && !showError && (
        <FeaturedLists
          gallery={gallery}
          disabled={busy || getServerErrorStatus(layout.error) === 409}
          draft={draft}
          onLayout={(next) => {
            setDraft(next)
            layout.reset()
          }}
          onEdit={(type, item) => {
            if (draft) {
              toast.error(t('Save or discard layout changes first.'))
              return
            }
            setEdit({ type, item, revision: gallery.revision })
          }}
        />
      )}
      {rename && props.onClose && (
        <Dialog
          open
          title={t('Rename')}
          showCloseButton={!busy}
          onOpenChange={(open) => {
            if (!open && !busy) closeEdit()
          }}
        >
          {rename}
        </Dialog>
      )}
      {edit?.type === 'visibility' && !denied && props.onClose && (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open && !busy) closeEdit()
          }}
          title={visibility}
          desc={explanation}
          confirmText={visibility}
          destructive={edit.item.published}
          isLoading={busy}
          disabled={getServerErrorStatus(update.error) === 409}
          handleConfirm={() => saveItem({ published: !edit.item.published })}
        >
          {details}
        </ConfirmDialog>
      )}
    </>
  )
  if (!props.onClose) {
    return (
      <section className='grid min-w-0 gap-5 rounded-xl border p-5'>
        <p className='text-muted-foreground'>
          {t('The default artwork appears first in the gallery.')}
        </p>
        {content}
        {footer}
      </section>
    )
  }
  return (
    <Dialog
      open
      title={t('Manage featured artwork')}
      description={t('The default artwork appears first in the gallery.')}
      showCloseButton={!writing}
      onOpenChange={(open) => {
        if (!open && !writing) props.onClose?.()
      }}
      footer={footer}
    >
      {content}
    </Dialog>
  )
}

function FeaturedLists(props: {
  gallery: ManagedFeaturedGallery
  disabled: boolean
  draft?: LayoutDraft
  onLayout: (draft?: LayoutDraft) => void
  onEdit: (type: ItemEdit['type'], item: ManagedFeaturedItem) => void
}) {
  const { t } = useTranslation()
  const gallery = props.gallery
  const published = new Map(
    gallery.items
      .filter((item) => item.published)
      .map((item) => [item.id, item])
  )
  const hidden = gallery.items.filter((item) => !item.published)
  const savedIDs = [...published.keys()]
  const ids = props.draft?.ids ?? savedIDs
  const defaultID = props.draft?.default_id ?? gallery.default_id
  const arrange = (next: string[], selected: string) => {
    if (props.disabled) return
    if (
      selected === gallery.default_id &&
      next.length === savedIDs.length &&
      next.every((id, i) => id === savedIDs[i])
    ) {
      props.onLayout()
      return
    }
    props.onLayout({
      ids: next,
      default_id: selected,
      revision: props.draft?.revision ?? gallery.revision,
    })
  }
  const move = (index: number, direction: 'up' | 'down') => {
    const target = index + (direction === 'up' ? -1 : 1)
    if (target < 0 || target >= ids.length) return
    const next = [...ids]
    next.splice(target, 0, ...next.splice(index, 1))
    arrange(next, defaultID)
  }
  const rename = (item: ManagedFeaturedItem) => (
    <Button
      size='xs'
      variant='ghost'
      disabled={Boolean(props.draft)}
      onClick={() => props.onEdit('rename', item)}
    >
      {t('Rename')}
    </Button>
  )

  if (gallery.items.length === 0) {
    return <EmptyState title={t('No data')} className='min-h-0' />
  }
  return (
    <div className='grid min-w-0 gap-5'>
      {ids.length > 0 && (
        <FieldSet disabled={props.disabled} className='min-w-0'>
          <FieldLegend>{t('Published')}</FieldLegend>
          <Reorder.Group
            axis='y'
            values={ids}
            onReorder={(next: string[]) => arrange(next, defaultID)}
            aria-label={t('Published')}
            className='grid gap-2'
          >
            {ids.map((id, index) => {
              const item = published.get(id)
              if (!item) return null
              const selected = id === defaultID
              return (
                <AutoGroupOrderItem
                  key={id}
                  group={item.title}
                  value={id}
                  index={index}
                  count={ids.length}
                  onMove={move}
                  onRemove={() => props.onEdit('visibility', item)}
                >
                  <span
                    className='text-muted-foreground min-w-0 truncate text-xs'
                    title={item.model}
                  >
                    {item.model}
                  </span>
                  <Button
                    variant={selected ? 'default' : 'outline'}
                    size='xs'
                    aria-pressed={selected}
                    className='h-auto max-w-full py-1 whitespace-normal'
                    onClick={() => {
                      if (!selected) arrange(ids, id)
                    }}
                  >
                    {selected ? t('Default') : t('Set as default')}
                  </Button>
                  {rename(item)}
                </AutoGroupOrderItem>
              )
            })}
          </Reorder.Group>
        </FieldSet>
      )}
      {hidden.length > 0 && (
        <FieldSet
          disabled={props.disabled || Boolean(props.draft)}
          className='min-w-0'
        >
          <FieldLegend>{t('Unpublished')}</FieldLegend>
          <ul
            className='divide-y rounded-lg border'
            aria-label={t('Unpublished')}
          >
            {hidden.map((item) => (
              <li
                key={item.id}
                className='flex flex-wrap items-center gap-2 p-2'
              >
                <div className='grid min-w-0 flex-1 gap-1'>
                  <span className='font-medium break-all'>{item.title}</span>
                  <span className='text-muted-foreground text-xs break-all'>
                    {item.model}
                  </span>
                </div>
                {rename(item)}
                <Button
                  size='sm'
                  variant='outline'
                  disabled={!item.can_publish}
                  onClick={() => props.onEdit('visibility', item)}
                >
                  {t('Republish')}
                </Button>
              </li>
            ))}
          </ul>
        </FieldSet>
      )}
    </div>
  )
}
