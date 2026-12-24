import { BotGallery } from 'loopzero-ui'

import type { BotRow } from '../../shared/bots'
import { GALLERY, STARTERS } from '../../shared/ready-made'
import { ScreenHeader } from './ScreenHeader'

/** Bots that come with the app, filed by what they do. */
export function Gallery({
  bots,
  onAdd,
  onBack,
}: {
  bots: readonly BotRow[]
  onAdd: (id: string) => Promise<void>
  onBack: () => void
}) {
  return (
    <>
      <ScreenHeader onBack={onBack}>
        <h2 className="font-medium">Ready-made bots</h2>
      </ScreenHeader>
      <BotGallery
        className="mx-auto w-full max-w-5xl flex-1 content-start overflow-y-auto px-4 py-6 md:px-6"
        bots={[...GALLERY, ...STARTERS].map(({ id, category, profile }) => ({
          id,
          category,
          name: profile.name,
          role: profile.role,
          face: profile.face,
          added: bots.some((one) => one.madeFrom === id),
        }))}
        onAdd={onAdd}
      />
    </>
  )
}
