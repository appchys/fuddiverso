import type { Metadata } from 'next'
import DownloadPageClient from './DownloadPageClient'

export const metadata: Metadata = {
  title: 'Descargar Fuddi para Android',
  description: 'Descarga la aplicación Android de Fuddi Tiendas y gestiona tus pedidos desde tu celular.',
}

export default function DownloadPage() {
  return <DownloadPageClient />
}
