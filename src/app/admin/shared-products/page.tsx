'use client'

import { useEffect } from 'react'
import SharedProductsManager from '@/components/admin/SharedProductsManager'

export default function AdminSharedProductsPage() {
  useEffect(() => {
    document.title = 'Productos Compartidos - Panel Admin - Fuddi'
  }, [])

  return (
    <div className="max-w-5xl mx-auto pb-12">
      <SharedProductsManager />
    </div>
  )
}
