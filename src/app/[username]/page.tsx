import type { Metadata } from 'next'
import { buildBusinessMetadata } from '@/lib/seo-metadata'
import {
  getPreProfilePageDataServer,
  getStorePageDataServer,
} from '@/lib/store-server'
import PreProfilePublicView from '@/components/PreProfilePublicView'
import StorePageClient from './StorePageClient'
import StoreNotFoundView from './_components/StoreNotFoundView'

export const revalidate = 30

type Props = {
  params: Promise<{ username: string }>
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  try {
    const { username } = await params
    const { business } = await getStorePageDataServer(username)

    if (business) {
      return buildBusinessMetadata(business)
    }

    const preProfileData = await getPreProfilePageDataServer(username)
    if (preProfileData?.profile) {
      const preProfile = preProfileData.profile
      const description =
        preProfile.description ||
        [preProfile.category, preProfile.sector, preProfile.address]
          .filter(Boolean)
          .join(' · ') ||
        `Información, ubicación y contacto de ${preProfile.name} en Fuddi.`

      return {
        title: `${preProfile.name} | Fuddi`,
        description,
        openGraph: {
          title: `${preProfile.name} | Fuddi`,
          description,
          url: `https://fuddi.shop/${preProfile.slug}`,
          siteName: 'Fuddi',
          images: preProfile.image
            ? [{ url: preProfile.image, alt: preProfile.name }]
            : undefined,
        },
      }
    }

    return {
      title: 'Restaurante no encontrado',
      description: 'El restaurante que buscas no está disponible.',
      robots: { index: false, follow: true },
    }
  } catch (error) {
    console.error('Error generating metadata for store page:', error)
    return {}
  }
}

export default async function BusinessPage({ params }: Props) {
  const { username } = await params
  const { business, products, branches, otherBusinesses } =
    await getStorePageDataServer(username)

  if (!business) {
    const preProfileData = await getPreProfilePageDataServer(username)
    if (preProfileData?.profile) {
      return (
        <PreProfilePublicView
          profile={preProfileData.profile}
          suggestedProducts={preProfileData.suggestedProducts}
        />
      )
    }
    return <StoreNotFoundView />
  }

  return (
    <StorePageClient
      initialBusiness={business}
      initialProducts={products}
      initialBranches={branches}
      initialOtherBusinesses={otherBusinesses}
    />
  )
}
