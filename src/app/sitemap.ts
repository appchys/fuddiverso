import type { MetadataRoute } from 'next';
import { getAllBusinesses } from '@/lib/database';

export const dynamic = 'force-dynamic';

const BASE_URL = 'https://fuddi.shop';

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const businesses = (await getAllBusinesses())
    .filter(
      (business) =>
        Boolean(business.username) &&
        business.isActive !== false &&
        !business.isHidden &&
        business.businessType !== 'distributor'
    )
    .sort((a, b) => a.name.localeCompare(b.name, 'es'));

  return [
    {
      url: `${BASE_URL}/`,
      changeFrequency: 'daily',
      priority: 1,
    },
    ...businesses.map((business) => ({
      url: `${BASE_URL}/${encodeURIComponent(business.username)}`,
      changeFrequency: 'weekly' as const,
      priority: 0.8,
    })),
  ];
}
