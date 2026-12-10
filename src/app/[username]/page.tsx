import type { Metadata } from 'next'
import { getBusinessByUsername, getProduct, getProductBySlug } from '@/lib/database'
import { buildBusinessMetadata, buildProductMetadata } from '@/lib/seo-metadata'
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

    if (!business) {
      return {
        title: 'Restaurante no encontrado',
        description: 'El restaurante que buscas no está disponible.',
        robots: { index: false, follow: true },
      }
    }

    return buildBusinessMetadata(business)
  } catch (error) {
    console.error('Error generating metadata for store page:', error)
    return {}
  }
}

export default function BusinessPage() {
  return <StorePageClient />
}
