import type { Metadata } from 'next'
import DownloadPageClient from './DownloadPageClient'

export const metadata: Metadata = {
  title: 'Descargar Fuddi para Android',
  description: 'Descarga las aplicaciones Android oficiales de Fuddi Tiendas y Fuddi Delivery para gestionar y entregar pedidos desde tu celular.',
}

export default function DownloadPage() {
  return <DownloadPageClient />
}
