import ClientProfilePageClient from './ClientProfilePageClient'

type Props = {
  params: Promise<{ clientId: string }>
}

export default async function ClientProfilePage({ params }: Props) {
  const { clientId } = await params
  return <ClientProfilePageClient clientId={clientId} />
}
