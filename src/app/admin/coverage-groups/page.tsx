import { redirect } from 'next/navigation'

export default function CoverageGroupsRedirectPage() {
  redirect('/admin/coverage-zones?view=groups')
}
