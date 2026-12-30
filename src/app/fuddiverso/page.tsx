import type { Metadata } from 'next'
import { getFuddiversoInitialPageServer } from '@/lib/fuddiverso-server'
import FuddiversoClient from './FuddiversoClient'

export const revalidate = 60

export const metadata: Metadata = {
  title: 'Fuddiverso | Comunidad | Fuddi',
  description:
    'Descubre el top de clientes, opiniones y fotos reales de la comunidad gastronómica en Fuddiverso.',
  openGraph: {
    title: 'Fuddiverso | Comunidad | Fuddi',
    description:
      'Descubre el top de clientes, opiniones y fotos reales de la comunidad gastronómica en Fuddiverso.',
    url: 'https://fuddi.shop/fuddiverso',
    siteName: 'Fuddi',
    type: 'website',
  },
}

export default async function FuddiversoPage() {
  const { topClients, feed } = await getFuddiversoInitialPageServer(10)

  return (
    <FuddiversoClient
      initialReviews={feed.reviews}
      initialHasMore={feed.hasMore}
      initialNextOffset={feed.nextOffset}
      initialTopClients={topClients}
    />
  )
}
