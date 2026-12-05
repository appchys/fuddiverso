'use client'

import { useEffect } from 'react'
import { useRouter } from 'next/navigation'

export default function AdminAiAgentPage() {
  const router = useRouter()

  useEffect(() => {
    router.replace('/admin/messages?tab=iris')
  }, [router])

  return (
    <div className="flex items-center justify-center py-32">
      <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-violet-600"></div>
    </div>
  )
}
