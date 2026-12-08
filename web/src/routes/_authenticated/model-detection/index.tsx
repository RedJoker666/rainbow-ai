import { createFileRoute } from '@tanstack/react-router'

import { DetectionDashboard } from '@/features/model-detection/dashboard'
import { dashboardSearch } from '@/features/model-detection/dashboard-search'

export const Route = createFileRoute('/_authenticated/model-detection/')({
  validateSearch: (search) => dashboardSearch.parse(search),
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
          replace: !('tab' in patch || patch.round),
          resetScroll: false,
        })
      }}
    />
  )
}
