import type { Metadata } from 'next'
import Link from 'next/link'
import { cache } from 'react'
import { getBusinessByUsername, getProductsByBusiness } from '@/lib/database'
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

    const title = `${business.name} | Menú y pedidos online`
    const businessDescription = business.description?.trim()
    const description = (
      businessDescription
        ? `${businessDescription} Explora el menú y pide online en Fuddi.`
        : `Explora el menú de ${business.name}, descubre sus platos y pide comida online en Fuddi.`
    ).slice(0, 160)
    const imageUrl =
      business.coverImage ||
      business.image ||
      'https://fuddi.shop/default-restaurant-og.svg'
    const url = `https://fuddi.shop/${encodeURIComponent(business.username)}`
    const canIndex = business.isActive !== false && !business.isHidden

    return {
      title,
      description,
      openGraph: {
        title,
        description,
        type: 'website',
        url,
        siteName: 'Fuddi',
        images: [
          {
            url: imageUrl,
            alt: `Menú de ${business.name} en Fuddi`,
          }
        ],
        locale: 'es_EC',
      },
      twitter: {
        card: 'summary_large_image',
        title,
        description,
        images: [imageUrl],
      },
      robots: {
        index: canIndex,
        follow: true,
      },
      alternates: {
        canonical: url,
      },
      other: {
        'application-name': 'Fuddi',
        'apple-mobile-web-app-title': title,
        'theme-color': '#ef4444',
      }
    }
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
    .slice(0, 8)
  const businessUrl = `/${encodeURIComponent(username)}`

  return (
    <>
      <section className="border-b border-gray-100 bg-white">
        <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
          <p className="text-sm font-bold uppercase tracking-wide text-[#aa1918]">
            Menú en Fuddi
          </p>
          <h1 className="mt-1 text-2xl font-black tracking-tight text-gray-900 sm:text-3xl">
            {business.name}: menú y pedidos online
          </h1>
          <p className="mt-3 max-w-3xl text-sm leading-6 text-gray-600 sm:text-base">
            {business.description?.trim() ||
              `Descubre los platos de ${business.name} y revisa sus opciones para pedir.`}
          </p>
          {business.categories?.length ? (
            <p className="mt-2 text-sm font-medium text-gray-500">
              Tipo de comida: {business.categories.join(', ')}
            </p>
          ) : null}
          {availableProducts.length > 0 ? (
            <div className="mt-5">
              <h2 className="text-sm font-bold text-gray-900">
                Platos disponibles
              </h2>
              <ul className="mt-2 flex flex-wrap gap-2">
                {availableProducts.map((product) => (
                  <li key={product.id}>
                    <Link
                      href={`${businessUrl}?open=${encodeURIComponent(product.slug || product.id)}`}
                      className="inline-flex rounded-full border border-gray-200 bg-gray-50 px-3 py-1.5 text-sm text-gray-700 hover:border-[#aa1918] hover:text-[#aa1918]"
                    >
                      {product.name}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      </section>
      {children}
    </>
  )
}
