import { getStorePageDataServer } from '@/lib/store-server'

type Props = {
  params: Promise<{ username: string }>
  children: React.ReactNode
}

export default async function BusinessLayout({ children, params }: Props) {
  const { username } = await params
  const { business, products } = await getStorePageDataServer(username)

  if (!business || business.isActive === false || business.isHidden) {
    return children
  }

  const availableProducts = products
    .filter(
      (product) =>
        product.isAvailable !== false &&
        !(product.autoHideByStock && product.isStockAvailable === false)
    )
    .slice(0, 20)

  const businessUrl = `https://fuddi.shop/${encodeURIComponent(business.username || username)}`
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Restaurant',
    name: business.name,
    url: businessUrl,
    currenciesAccepted: 'USD',
    ...(business.description?.trim() ? { description: business.description.trim() } : {}),
    ...(business.image ? { image: business.image } : {}),
    ...(business.phone ? { telephone: business.phone } : {}),
    ...(business.categories?.length ? { servesCuisine: business.categories } : {}),
    menu: businessUrl,
    potentialAction: {
      '@type': 'OrderAction',
      target: {
        '@type': 'EntryPoint',
        urlTemplate: businessUrl,
        actionPlatform: [
          'http://schema.org/DesktopWebPlatform',
          'http://schema.org/MobileWebPlatform',
        ],
      },
    },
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
