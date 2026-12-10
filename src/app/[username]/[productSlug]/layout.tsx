import type { Metadata } from 'next'
import { getProduct, getProductBySlug, getBusinessByProduct, getBusinessByUsername } from '@/lib/database'
import { buildProductMetadata } from '@/lib/seo-metadata'

type ProductPageParams = {
  params: Promise<{
    username: string
    productSlug: string
  }>
}

export async function generateMetadata({ params }: ProductPageParams): Promise<Metadata> {
  const { username, productSlug } = await params

  try {
    let product = await getProductBySlug(productSlug)

    // Fallback para IDs antiguos
    if (!product) {
      product = await getProduct(productSlug)
    }

    if (!product) {
      return {
        title: 'Producto no encontrado',
        description: 'El producto que buscas no está disponible.',
        robots: { index: false, follow: true },
      }
    }

    // Obtener información de la tienda para el nombre, precios públicos y fallback de imagen
    const business =
      (await getBusinessByProduct(product.id)) ||
      (await getBusinessByUsername(username))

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

export default function ProductLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return children
}
