import { createFileRoute } from '@tanstack/react-router'

import { DetectionDashboard } from '@/features/model-detection/dashboard'
import { dashboardSearch } from '@/features/model-detection/dashboard-search'
import { prefetchFeaturedGallery } from '@/features/model-detection/featured-api'

export const Route = createFileRoute('/_authenticated/model-detection/')({
  validateSearch: (search) => dashboardSearch.parse(search),
  // Entering from a link or tab switch should not start featured requests
  // while the reader is only hovering over the navigation item.
  preload: false,
  beforeLoad: ({ context, preload, search, abortController }) => {
    if (preload || (search.tab ?? 'all') !== 'all') return
    void prefetchFeaturedGallery(context.queryClient, abortController.signal)
  },
  component: ModelDetectionRoute,
})

function ModelDetectionRoute() {
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  return (
    <DetectionDashboard
      search={search}
      onSearch={(patch) => {
        void navigate({
          search: (previous) => ({ ...previous, ...patch }),
          replace:
            Boolean(search.round || search.view) ||
            !('tab' in patch || patch.round || patch.view || patch.challenge),
          resetScroll: false,
        })
      }}
    />
  )
}
