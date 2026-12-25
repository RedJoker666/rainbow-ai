import { useQueryClient } from '@tanstack/react-query'
import { Fingerprint, ImageIcon, LayoutList } from 'lucide-react'
import {
  useRef,
  useState,
  useLayoutEffect,
  useEffect,
  lazy,
  Suspense,
} from 'react'
import { useTranslation } from 'react-i18next'

import { SectionPageLayout } from '@/components/layout'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ROLE } from '@/lib/roles'
import { useAuthStore } from '@/stores/auth-store'

import { DetectionAnalysis, DrawingComparison } from './analysis'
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
import { ExecutionSettings } from './execution-settings'
import { useFeaturedScope } from './featured-api'
import {
  historyKey,
  useDrawingPresets,
  type HistoryFilters,
} from './history-api'
import { HistoryDetail } from './history-detail'
import { FingerprintWorkbench } from './index'

const FeaturedManagement = lazy(() => import('./featured-management'))

export function DetectionDashboard(props: {
  search: DashboardSearch
  onSearch: (patch: Partial<DashboardSearch>) => void
}) {
  const { t } = useTranslation()
  const client = useQueryClient()
  const isAdmin = useAuthStore(
    (state) => (state.auth.user?.role ?? ROLE.GUEST) >= ROLE.ADMIN
  )
  const scope = useFeaturedScope()
  const active = props.search.tab ?? 'all'
  const [mounted, setMounted] = useState<
    Partial<Record<DashboardTab, boolean>>
  >({ [active]: true })
  const focusTarget = useRef<HTMLElement | null>(null)
  const [filters, setFilters] = useState<HistoryFilters>()
  const list = useRef<HTMLDivElement>(null)
  const offset = useRef(0)
  const { view, round, model, compare } = props.search
  const group = props.search.analysisGroup ?? props.search.group
  const analyzing =
    view === 'analysis' || (view === 'compare' && !!props.search.analysisGroup)
  const analysisTrigger = useRef<HTMLElement | null>(null)
  const analysisOffset = useRef(0)
  const page = props.search.round || props.search.view
  function remember(trigger?: HTMLElement) {
    focusTarget.current = trigger ?? null
    offset.current = list.current?.parentElement?.scrollTop ?? 0
  }
  const back = () => {
    if (view === 'compare') {
      props.onSearch({
        view: analyzing ? 'analysis' : undefined,
        compare: undefined,
      })
      return
    }
    if (analyzing && round) {
      props.onSearch({ round: undefined })
      return
    }
    props.onSearch({
      round: undefined,
      view: undefined,
      compare: undefined,
      model: undefined,
      analysisGroup: undefined,
    })
  }
  useLayoutEffect(() => {
    const container = list.current?.parentElement
    if (!container) return
    if (page) {
      if (page === 'analysis' && analysisTrigger.current) {
        container.scrollTop = analysisOffset.current
        analysisTrigger.current.focus({ preventScroll: true })
        analysisTrigger.current = null
      } else container.scrollTop = 0
      return
    }
    if (focusTarget.current) {
      container.scrollTop = offset.current
      focusTarget.current.focus({ preventScroll: true })
      focusTarget.current = null
    }
  }, [page])
  useEffect(() => {
    if (!page) return
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('[role=dialog]')) back()
    }
    document.addEventListener('keydown', escape)
    return () => document.removeEventListener('keydown', escape)
  })
  const onDetail: OpenDetectionDetail = (round, trigger, filters) => {
    remember(trigger)
    setFilters(filters)
    props.onSearch({ round })
  }
  const invalidate = () =>
    void client.invalidateQueries({ queryKey: historyKey })
  return (
    <SectionPageLayout>
      <SectionPageLayout.Title>{t('Model detection')}</SectionPageLayout.Title>
      <SectionPageLayout.Actions>
        {isAdmin && !page && (
          <Button
            variant='outline'
            onClick={(e) => {
              remember(e.currentTarget)
              props.onSearch({ view: 'manage' })
            }}
          >
            {t('Manage')}
          </Button>
        )}
      </SectionPageLayout.Actions>
      <SectionPageLayout.Content>
        <div ref={list} hidden={Boolean(page)} key={scope}>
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
              variant='line'
              aria-label={t('Model detection')}
              className='w-full justify-start overflow-x-auto border-b sm:w-fit max-sm:[&_svg]:hidden max-sm:[&>button]:px-2 max-sm:[&>button]:text-xs'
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
                  active={active === 'all' && !page}
                  onAnalyze={(item, trigger) => {
                    remember(trigger)
                    props.onSearch({
                      view: 'analysis',
                      model: item.model,
                      analysisGroup: item.group,
                    })
                  }}
                  filters={{
                    group: props.search.group,
                    search: props.search.search,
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
                  <FingerprintWorkbench
                    embedded
                    onHistoryChanged={invalidate}
                  />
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
        </div>
        {view === 'manage' && <Management admin={isAdmin} back={back} />}
        {analyzing && model && group && (
          <div hidden={!!round}>
            <DetectionAnalysis
              model={model}
              group={group}
              back={back}
              onDetail={(id, trigger, filter) => {
                analysisTrigger.current = trigger ?? null
                analysisOffset.current =
                  list.current?.parentElement?.scrollTop ?? 0
                setFilters(filter)
                props.onSearch({ round: id })
              }}
            />
          </div>
        )}
        {view === 'compare' && round && (
          <DrawingComparison
            id={round}
            compare={compare}
            select={(id) => props.onSearch({ compare: id })}
            back={back}
          />
        )}
        {view !== 'manage' && view !== 'compare' && round && (
          <HistoryDetail
            key={round}
            id={round}
            filters={filters}
            onNavigate={(round) => props.onSearch({ round })}
            onClose={back}
            onRetry={(r) =>
              props.onSearch({
                view: undefined,
                model: undefined,
                analysisGroup: undefined,
                round: undefined,
                tab: r.kind,
                challenge: r.preset_id,
                job: undefined,
              })
            }
            onCompare={(round) => props.onSearch({ view: 'compare', round })}
          />
        )}
      </SectionPageLayout.Content>
    </SectionPageLayout>
  )
}

function Management({ admin, back }: { admin: boolean; back: () => void }) {
  const { t } = useTranslation()
  return (
    <section className='mx-auto grid w-full max-w-6xl min-w-0 grid-cols-1 gap-5'>
      <div className='flex items-center gap-4'>
        <Button variant='outline' onClick={back}>
          {t('Back')}
        </Button>
        <h2 className='text-xl font-semibold'>{t('Manage')}</h2>
      </div>
      {admin ? (
        <Tabs defaultValue='execution' className='min-w-0 gap-5'>
          <TabsList
            variant='line'
            className='h-auto w-full flex-wrap justify-start gap-y-3 border-b pb-1'
          >
            <TabsTrigger value='execution'>
              {t('Drawing execution')}
            </TabsTrigger>
            <TabsTrigger value='presets'>
              {t('Drawing prompt bank')}
            </TabsTrigger>
            <TabsTrigger value='settings'>
              {t('Detection dashboard settings')}
            </TabsTrigger>
            <TabsTrigger value='featured'>
              {t('Manage featured artwork')}
            </TabsTrigger>
            <TabsTrigger value='reference'>
              {t('Update reference bank')}
            </TabsTrigger>
          </TabsList>
          <TabsContent value='execution'>
            <ExecutionSettings />
          </TabsContent>
          <TabsContent value='presets'>
            <DrawingPresetSettings />
          </TabsContent>
          <TabsContent value='settings'>
            <DashboardSettings />
          </TabsContent>
          <TabsContent value='featured'>
            <Suspense fallback={t('Loading')}>
              <FeaturedManagement />
            </Suspense>
          </TabsContent>
          <TabsContent value='reference'>
            <ReferenceBankUpdate />
          </TabsContent>
        </Tabs>
      ) : (
        <p role='alert'>{t('Unauthorized, insufficient privileges')}</p>
      )}
    </section>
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
    <div data-drawing-panel className='grid min-w-0 gap-5'>
      <DrawingWorkbench
        search={props.search}
        onSearch={props.onSearch}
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
