import type { Metadata } from 'next'
import { getBusinessByUsername, getProduct, getProductBySlug } from '@/lib/database'
import { buildBusinessMetadata, buildProductMetadata } from '@/lib/seo-metadata'
import {
  getPreProfileBySlugServer,
  getSuggestedFuddiProductsServer,
} from '@/lib/pre-profiles-server'
import PreProfilePublicView from '@/components/PreProfilePublicView'
import StorePageClient from './StorePageClient'

type Props = {
  params: Promise<{ username: string }>
  searchParams: Promise<{ open?: string | string[] }>
}

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  try {
    const [{ username }, resolvedSearchParams] = await Promise.all([params, searchParams])
    const openParam = resolvedSearchParams?.open
    const openSlug = Array.isArray(openParam) ? openParam[0] : openParam

    const business = await getBusinessByUsername(username)

    if (openSlug) {
      let product = await getProductBySlug(openSlug)
      if (!product) {
        product = await getProduct(openSlug)
      }
      if (product) {
        return buildProductMetadata({ username, product, business })
      }
    }

    if (business) {
      return buildBusinessMetadata(business)
    }

    const preProfile = await getPreProfileBySlugServer(username)
    if (preProfile) {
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
          images: preProfile.image ? [{ url: preProfile.image, alt: preProfile.name }] : undefined,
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
  const business = await getBusinessByUsername(username)

  if (!business) {
    const preProfile = await getPreProfileBySlugServer(username)
    if (preProfile) {
      const suggestedProducts = await getSuggestedFuddiProductsServer(8)
      return (
        <PreProfilePublicView
          profile={preProfile}
          suggestedProducts={suggestedProducts}
        />
      )
    }
  }

  return <StorePageClient />
}
