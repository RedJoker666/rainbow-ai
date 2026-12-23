import { useQueryClient } from '@tanstack/react-query'
import { Fingerprint, ImageIcon, LayoutList } from 'lucide-react'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { SectionPageLayout } from '@/components/layout'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ROLE } from '@/lib/roles'
import { useAuthStore } from '@/stores/auth-store'

import {
  DashboardOverview,
  type OpenDetectionDetail,
} from './dashboard-overview'
import {
  tabSchema,
  type DashboardSearch,
  type DashboardTab,
} from './dashboard-search'
import { DashboardSettings, ReferenceBankUpdate } from './dashboard-settings'
import { DetectionHistory } from './detection-history'
import { DrawingPresetSettings } from './drawing-preset-settings'
import { DrawingWorkbench } from './drawing-workbench'
import { historyKey, useDrawingPresets } from './history-api'
import { HistoryDetail } from './history-detail'
import { FingerprintWorkbench } from './index'

export function DetectionDashboard(props: {
  search: DashboardSearch
  onSearch: (patch: Partial<DashboardSearch>) => void
}) {
  const { t } = useTranslation()
  const client = useQueryClient()
  const isAdmin = useAuthStore(
    (state) => (state.auth.user?.role ?? ROLE.GUEST) >= ROLE.ADMIN
  )
  const active = props.search.tab ?? 'all'
  const [mounted, setMounted] = useState<
    Partial<Record<DashboardTab, boolean>>
  >({ [active]: true })
  const focusTarget = useRef<HTMLElement | null>(null)
  const tabList = useRef<HTMLDivElement>(null)
  const onDetail: OpenDetectionDetail = (round, trigger) => {
    focusTarget.current = trigger ?? null
    props.onSearch({ round })
  }
  const invalidate = () =>
    void client.invalidateQueries({ queryKey: historyKey })
  return (
    <SectionPageLayout>
      <SectionPageLayout.Title>{t('Model detection')}</SectionPageLayout.Title>
      <SectionPageLayout.Actions>
        {isAdmin && <ReferenceBankUpdate />}
        {isAdmin && <DrawingPresetSettings />}
        {isAdmin && <DashboardSettings />}
      </SectionPageLayout.Actions>
      <SectionPageLayout.Content>
        <Tabs
          value={active}
          onValueChange={(value) => {
            const next = tabSchema.parse(value)
            setMounted((previous) => ({
              ...previous,
              [active]: true,
              [next]: true,
            }))
            props.onSearch({ tab: next === 'all' ? undefined : next })
          }}
          className='mx-auto w-full max-w-7xl min-w-0 gap-5'
        >
          <TabsList
            ref={tabList}
            variant='line'
            aria-label={t('Model detection')}
            className='w-full justify-start overflow-x-auto border-b sm:w-fit'
          >
            <TabsTrigger value='all'>
              <LayoutList aria-hidden='true' />
              {t('All detections')}
            </TabsTrigger>
            <TabsTrigger value='fingerprint'>
              <Fingerprint aria-hidden='true' />
              {t('Fingerprint detection')}
            </TabsTrigger>
            <TabsTrigger value='drawing'>
              <ImageIcon aria-hidden='true' />
              {t('Drawing detection')}
            </TabsTrigger>
          </TabsList>
          <TabsContent value='all' keepMounted={Boolean(mounted.all)}>
            {(active === 'all' || mounted.all) && (
              <DashboardOverview
                active={active === 'all'}
                filters={{
                  group: props.search.group,
                }}
                onFilters={props.onSearch}
                onStart={() => {
                  setMounted((previous) => ({
                    ...previous,
                    all: true,
                    fingerprint: true,
                  }))
                  props.onSearch({ tab: 'fingerprint' })
                }}
                onDetail={onDetail}
              />
            )}
          </TabsContent>
          <TabsContent
            value='fingerprint'
            keepMounted={Boolean(mounted.fingerprint)}
          >
            {(active === 'fingerprint' || mounted.fingerprint) && (
              <div className='grid min-w-0 gap-5'>
                <FingerprintWorkbench embedded onHistoryChanged={invalidate} />
                <DetectionHistory
                  kind='fingerprint'
                  mine={Boolean(props.search.fingerprintMine)}
                  canViewAll={isAdmin}
                  onMine={(fingerprintMine) =>
                    props.onSearch({
                      fingerprintMine: fingerprintMine || undefined,
                    })
                  }
                  preset=''
                  onDetail={onDetail}
                />
              </div>
            )}
          </TabsContent>
          <TabsContent value='drawing' keepMounted={Boolean(mounted.drawing)}>
            {(active === 'drawing' || mounted.drawing) && (
              <DrawingPanel
                search={props.search}
                onSearch={props.onSearch}
                onDetail={onDetail}
                onHistoryChanged={invalidate}
                canViewAll={isAdmin}
              />
            )}
          </TabsContent>
        </Tabs>
        <HistoryDetail
          id={props.search.round ?? ''}
          onClose={() => props.onSearch({ round: undefined })}
          returnFocus={() =>
            focusTarget.current ??
            tabList.current?.querySelector<HTMLElement>(
              '[aria-selected="true"]'
            ) ??
            null
          }
        />
      </SectionPageLayout.Content>
    </SectionPageLayout>
  )
}

function DrawingPanel(props: {
  search: DashboardSearch
  onSearch: (patch: Partial<DashboardSearch>) => void
  onDetail: OpenDetectionDetail
  onHistoryChanged: () => void
  canViewAll: boolean
}) {
  const presets = useDrawingPresets()
  return (
    <div className='grid min-w-0 gap-5'>
      <DrawingWorkbench
        onComplete={props.onDetail}
        onHistoryChanged={props.onHistoryChanged}
      />
      <DetectionHistory
        kind='drawing'
        mine={Boolean(props.search.drawingMine)}
        canViewAll={props.canViewAll}
        onMine={(drawingMine) =>
          props.onSearch({ drawingMine: drawingMine || undefined })
        }
        preset={props.search.preset ?? ''}
        presets={presets.data ?? []}
        onPreset={(preset) => props.onSearch({ preset: preset || undefined })}
        onDetail={props.onDetail}
      />
    </div>
  )
}
