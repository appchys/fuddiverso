import type { Metadata } from 'next'
import { cache } from 'react'
import { getBusinessByUsername, getProductsByBusiness } from '@/lib/database'
import { buildBusinessMetadata } from '@/lib/seo-metadata'
import type { Product } from '@/types'

const getBusinessByUsernameCached = cache(getBusinessByUsername)

type Props = {
  params: Promise<{ username: string }>
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  try {
    const { username } = await params
    const business = await getBusinessByUsernameCached(username)
    
    if (!business) {
      return {
        title: 'Restaurante no encontrado',
        description: 'El restaurante que buscas no está disponible.',
        robots: { index: false, follow: true },
      }
    }

    return buildBusinessMetadata(business)
  } catch (error) {
    console.error('Error generating metadata for business:', error)
    return {
      title: 'Error al cargar el restaurante',
      description: 'Hubo un error al cargar la información del restaurante.',
      robots: { index: false, follow: false },
    }
  }
}

export default async function BusinessLayout({
  children,
  params,
}: Props & {
  children: React.ReactNode
}) {
  const { username } = await params
  const business = await getBusinessByUsernameCached(username)

  if (!business || business.isActive === false || business.isHidden) {
    return children
  }

  let products: Product[] = []
  try {
    products = await getProductsByBusiness(business.id)
  } catch (error) {
    console.error('Error loading public menu for restaurant page:', error)
  }

  const availableProducts = products
    .filter(
      (product) =>
        product.isAvailable !== false &&
        !(product.autoHideByStock && product.isStockAvailable === false)
    )
    .slice(0, 20)

  const businessUrl = `https://fuddi.shop/${encodeURIComponent(username)}`
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Restaurant',
    name: business.name,
    url: businessUrl,
    ...(business.description?.trim() ? { description: business.description.trim() } : {}),
    ...(business.image ? { image: business.image } : {}),
    ...(business.categories?.length ? { servesCuisine: business.categories } : {}),
    ...(availableProducts.length > 0
      ? {
          hasMenu: {
            '@type': 'Menu',
            name: `Menú de ${business.name}`,
            hasMenuSection: [
              {
                '@type': 'MenuSection',
                name: 'Platos disponibles',
                hasMenuItem: availableProducts.map((product) => ({
                  '@type': 'MenuItem',
                  name: product.name,
                  url: `${businessUrl}/${encodeURIComponent(product.slug || product.id)}`,
                  ...(typeof product.price === 'number' && product.price > 0
                    ? {
                        offers: {
                          '@type': 'Offer',
                          price: product.price.toFixed(2),
                          priceCurrency: 'USD',
                        },
                      }
                    : {}),
                })),
              },
            ],
          },
        }
      : {}),
  }

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />
      {children}
    </>
  )
}
