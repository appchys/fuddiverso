import type { Metadata } from 'next'
import type { Business, Product } from '@/types'
import { getProductPublicPrice, formatPrice } from '@/lib/price-utils'

const SITE_URL = 'https://fuddi.shop'
const FALLBACK_OG_IMAGE = `${SITE_URL}/icons/ms-icon-310x310.png`

function truncateClean(text: string, maxLength = 160): string {
  const normalized = text.replace(/\s+/g, ' ').trim()
  if (normalized.length <= maxLength) return normalized
  const cut = normalized.slice(0, maxLength - 1)
  const lastSpace = cut.lastIndexOf(' ')
  return `${(lastSpace > 80 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`
}

export function buildBusinessMetadata(business: Business): Metadata {
  const title = `${business.name} - Catálogo`
  const businessDescription = business.description?.trim()
  const description = truncateClean(
    businessDescription ||
      `Explora el menú de ${business.name} y pide comida online en Fuddi.`
  )
  // Siempre usar el logo de la tienda (business.image), nunca la portada
  const imageUrl = business.image?.trim() || FALLBACK_OG_IMAGE
  const url = `${SITE_URL}/${encodeURIComponent(business.username)}`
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
          alt: `Logo de ${business.name}`,
        },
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
      'whatsapp:title': title,
      'whatsapp:description': description,
      'whatsapp:image': imageUrl,
    },
  }
}

export function buildProductMetadata({
  username,
  product,
  business,
}: {
  username: string
  product: Product
  business?: Business | null
}): Metadata {
  const storeName = business?.name || 'Fuddi'
  const title = `${product.name} - ${storeName}`

  let descriptionPrefix = ''
  if (product.variants && product.variants.length > 0) {
    const basePrice = getProductPublicPrice(product, business)
    const displayPrice =
      basePrice > 0
        ? basePrice
        : Math.min(...product.variants.map((v) => getProductPublicPrice(v, business)))
    descriptionPrefix = `Desde ${formatPrice(displayPrice)} - `
  } else {
    descriptionPrefix = `${formatPrice(getProductPublicPrice(product, business))} - `
  }

  const description = truncateClean(
    `${descriptionPrefix}${product.description?.trim() || `Descubre ${product.name} en ${storeName}`}`
  )

  // Siempre priorizar la imagen del producto; si no tiene, el logo de la tienda
  const imageUrl =
    product.image?.trim() || business?.image?.trim() || FALLBACK_OG_IMAGE
  const canonicalUsername = business?.username || username
  const url = `${SITE_URL}/${encodeURIComponent(canonicalUsername)}/${encodeURIComponent(product.slug || product.id)}`
  const canIndex =
    product.isAvailable !== false &&
    (!business || (business.isActive !== false && !business.isHidden))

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
          alt: `Imagen de ${product.name}`,
        },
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
      'whatsapp:title': title,
      'whatsapp:description': description,
      'whatsapp:image': imageUrl,
    },
  }
}
