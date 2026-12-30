import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { buildProductMetadata } from '@/lib/seo-metadata'
import {
  getProductMetadataServer,
  getStorePageDataServer,
} from '@/lib/store-server'
import StorePageClient from '../StorePageClient'
import StoreNotFoundView from '../_components/StoreNotFoundView'

export const revalidate = 30

type ProductPageParams = {
  params: Promise<{
    username: string
    productSlug: string
  }>
}

export async function generateMetadata({ params }: ProductPageParams): Promise<Metadata> {
  const { username, productSlug } = await params

  try {
    const { product, business } = await getProductMetadataServer(username, productSlug)

    if (!product) {
      return {
        title: 'Producto no encontrado',
        description: 'El producto que buscas no está disponible.',
        robots: { index: false, follow: true },
      }
    }

    return buildProductMetadata({ username, product, business })
  } catch (error) {
    console.error('Error generating metadata for product page:', error)
    return {
      title: 'Error al cargar el producto',
      description: 'Hubo un error al cargar la información del producto.',
      robots: { index: false, follow: false },
    }
  }
}

export default async function ProductPageByUsername({ params }: ProductPageParams) {
  const { username, productSlug } = await params
  const { business, products, branches, otherBusinesses } =
    await getStorePageDataServer(username)

  if (!business) {
    const meta = await getProductMetadataServer(username, productSlug)
    if (meta.business?.username && meta.business.username !== username) {
      redirect(
        `/${encodeURIComponent(meta.business.username)}/${encodeURIComponent(productSlug)}`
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
      initialOpenSlug={productSlug}
    />
  )
}
