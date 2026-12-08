import type { Metadata, Viewport } from 'next'
import { Plus_Jakarta_Sans, Poetsen_One } from 'next/font/google'
import './globals.css'
import 'bootstrap-icons/font/bootstrap-icons.css'
import { AuthProvider } from '@/contexts/AuthContext'
import LayoutWrapper from '@/components/LayoutWrapper'
import { Analytics } from "@vercel/analytics/next"
import { SpeedInsights } from "@vercel/speed-insights/next"

const plusJakartaSans = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700', '800'],
  variable: '--font-plus-jakarta-sans',
  display: 'swap',
})

const poetsenOne = Poetsen_One({
  subsets: ['latin'],
  weight: ['400'],
  variable: '--font-poetsen-one',
  display: 'swap',
})

export const metadata: Metadata = {
  metadataBase: new URL('https://fuddi.shop'),
  title: {
    default: 'Fuddi | Encuentra restaurantes y pide comida a domicilio',
    template: '%s | Fuddi',
  },
  description:
    'Descubre restaurantes, explora menús y encuentra qué comer. Pide comida online para delivery o retiro en Fuddi.',
  alternates: {
    canonical: '/',
  },
  openGraph: {
    title: 'Fuddi | Encuentra restaurantes y pide comida a domicilio',
    description:
      'Descubre restaurantes, explora menús y encuentra qué comer. Pide comida online para delivery o retiro en Fuddi.',
    url: 'https://fuddi.shop/',
    siteName: 'Fuddi',
    locale: 'es_EC',
    type: 'website',
    images: [
      {
        url: '/default-restaurant-og.svg',
        width: 1200,
        height: 630,
        alt: 'Fuddi: restaurantes y comida a domicilio',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Fuddi | Encuentra restaurantes y pide comida a domicilio',
    description:
      'Descubre restaurantes, explora menús y encuentra qué comer. Pide comida online para delivery o retiro en Fuddi.',
    images: ['/default-restaurant-og.svg'],
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      'max-image-preview': 'large',
      'max-snippet': -1,
      'max-video-preview': -1,
    },
  },
  manifest: '/manifest.json',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'Fuddi',
  },
  icons: {
    icon: '/favicon.svg',
    apple: '/icons/apple-icon-180x180.png',
  },
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
}

export default function RootLayout({
  children,
  modal,
}: {
  children: React.ReactNode
  modal: React.ReactNode
}) {
  return (
    <html lang="es" suppressHydrationWarning className={`${plusJakartaSans.variable} ${poetsenOne.variable}`}>
      <head>
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              '@context': 'https://schema.org',
              '@graph': [
                {
                  '@type': 'Organization',
                  '@id': 'https://fuddi.shop/#organization',
                  name: 'Fuddi',
                  url: 'https://fuddi.shop/',
                  description:
                    'Plataforma para descubrir restaurantes, explorar menús y pedir comida online.',
                },
                {
                  '@type': 'WebSite',
                  '@id': 'https://fuddi.shop/#website',
                  name: 'Fuddi',
                  url: 'https://fuddi.shop/',
                  inLanguage: 'es-EC',
                  publisher: { '@id': 'https://fuddi.shop/#organization' },
                },
              ],
            }),
          }}
        />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Material+Symbols+Rounded:opsz,wght,FILL,GRAD@20..48,100..700,0..1,-50..200&display=block" />
      </head>
      <body className={`${plusJakartaSans.className} bg-gray-50 min-h-screen`}>
        <AuthProvider>
          <LayoutWrapper>
            {children}
            {modal}
          </LayoutWrapper>
        </AuthProvider>
        <Analytics />
        <SpeedInsights />
      </body>
    </html>
  )
}
