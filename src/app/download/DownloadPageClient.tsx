'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import {
  ArrowDownToLine,
  ArrowRight,
  Check,
  ChevronDown,
  Clock3,
  ExternalLink,
  Globe2,
  RefreshCw,
  Smartphone,
  Store,
  Truck,
  Users,
} from 'lucide-react'

type PreviousRelease = {
  versionCode: number
  apkUrl: string
}

type AndroidRelease = {
  versionCode: number
  versionName: string
  apkUrl: string
  releaseNotes: string
  updatedAt: Date | null
  previousReleases: PreviousRelease[]
}

type ReleaseCardState = {
  release: AndroidRelease | null
  loading: boolean
  error: string
  previousReleasesLoading: boolean
  previousReleasesError: string
}

const INITIAL_RELEASE_STATE: ReleaseCardState = {
  release: null,
  loading: true,
  error: '',
  previousReleasesLoading: false,
  previousReleasesError: '',
}

function useAndroidAppRelease(docId: 'tienda_android' | 'delivery_android', filePrefix: 'fuddi-tienda' | 'fuddi-delivery', label: string) {
  const [state, setState] = useState<ReleaseCardState>(INITIAL_RELEASE_STATE)

  const loadRelease = useCallback(async () => {
    setState({
      release: null,
      loading: true,
      error: '',
      previousReleasesLoading: false,
      previousReleasesError: '',
    })

    try {
      const [{ db, storage }, { doc, getDoc, Timestamp }, { getDownloadURL, listAll, ref }] = await Promise.all([
        import('@/lib/firebase'),
        import('firebase/firestore'),
        import('firebase/storage'),
      ])
      const snapshot = await getDoc(doc(db, 'appConfig', docId))

      if (!snapshot.exists()) {
        setState((prev) => ({
          ...prev,
          loading: false,
          error: `Todavía no hay una versión Android publicada para ${label}.`,
        }))
        return
      }

      const data = snapshot.data()
      const versionCode = Number(data.versionCode)
      const versionName = typeof data.versionName === 'string' ? data.versionName.trim() : ''
      const apkUrl = typeof data.apkUrl === 'string'
        ? data.apkUrl.trim()
        : typeof data.downloadUrl === 'string'
          ? data.downloadUrl.trim()
          : ''

      let parsedUrl: URL
      try {
        parsedUrl = new URL(apkUrl)
      } catch {
        setState((prev) => ({
          ...prev,
          loading: false,
          error: 'La información de descarga no es válida. Inténtalo más tarde.',
        }))
        return
      }

      const expectedPath = `/v0/b/multitienda-69778.firebasestorage.app/o/${filePrefix}-v${versionCode}.apk`
      if (
        !Number.isSafeInteger(versionCode) ||
        versionCode < 1 ||
        !versionName ||
        parsedUrl.protocol !== 'https:' ||
        parsedUrl.hostname !== 'firebasestorage.googleapis.com' ||
        parsedUrl.pathname !== expectedPath ||
        !parsedUrl.searchParams.get('token')?.trim()
      ) {
        setState((prev) => ({
          ...prev,
          loading: false,
          error: 'La información de descarga no es válida. Inténtalo más tarde.',
        }))
        return
      }

      setState({
        release: {
          versionCode,
          versionName,
          apkUrl: parsedUrl.toString(),
          releaseNotes: typeof data.releaseNotes === 'string' ? data.releaseNotes.trim() : '',
          updatedAt: data.updatedAt instanceof Timestamp ? data.updatedAt.toDate() : null,
          previousReleases: [],
        },
        loading: false,
        error: '',
        previousReleasesLoading: true,
        previousReleasesError: '',
      })

      try {
        const { items } = await listAll(ref(storage))
        const regex = new RegExp(`^${filePrefix}-v(\\d+)\\.apk$`)
        const candidates = items.flatMap((item) => {
          const match = item.name.match(regex)
          const code = match ? Number(match[1]) : 0
          return Number.isSafeInteger(code) && code > 0 && code < versionCode
            ? [{ item, versionCode: code }]
            : []
        })
          .sort((a, b) => b.versionCode - a.versionCode)
          .slice(0, 2)

        const previousReleases = await Promise.all(candidates.map(async ({ item, versionCode: previousVersionCode }) => {
          const previousUrl = new URL(await getDownloadURL(item))
          const previousExpectedPath = `/v0/b/multitienda-69778.firebasestorage.app/o/${filePrefix}-v${previousVersionCode}.apk`
          if (
            previousUrl.protocol !== 'https:' ||
            previousUrl.hostname !== 'firebasestorage.googleapis.com' ||
            previousUrl.pathname !== previousExpectedPath ||
            !previousUrl.searchParams.get('token')?.trim()
          ) {
            throw new Error(`Enlace no válido para la versión ${previousVersionCode}`)
          }

          return { versionCode: previousVersionCode, apkUrl: previousUrl.toString() }
        }))

        setState((prev) => ({
          ...prev,
          release: prev.release ? { ...prev.release, previousReleases } : prev.release,
          previousReleasesLoading: false,
        }))
      } catch (historyLoadError) {
        console.error(`Error cargando versiones anteriores de ${label}:`, historyLoadError)
        setState((prev) => ({
          ...prev,
          previousReleasesLoading: false,
          previousReleasesError: 'No pudimos cargar las versiones anteriores.',
        }))
      }
    } catch (loadError) {
      console.error(`Error cargando la versión Android de ${label}:`, loadError)
      setState((prev) => ({
        ...prev,
        loading: false,
        error: 'No pudimos consultar la versión disponible. Revisa tu conexión e inténtalo de nuevo.',
      }))
    }
  }, [docId, filePrefix, label])

  useEffect(() => {
    void loadRelease()
  }, [loadRelease])

  return { ...state, reload: loadRelease }
}

function AndroidReleaseCard({
  id,
  title,
  badge,
  description,
  icon,
  variant,
  state,
  onRetry,
}: {
  id: string
  title: string
  badge: string
  description: string
  icon: React.ReactNode
  variant: 'crimson' | 'forest'
  state: ReleaseCardState
  onRetry: () => void
}) {
  const { release, loading, error, previousReleasesLoading, previousReleasesError } = state

  const updatedDate = release?.updatedAt
    ? new Intl.DateTimeFormat('es-EC', { day: 'numeric', month: 'long', year: 'numeric' }).format(release.updatedAt)
    : null

  const gradientClass = variant === 'crimson'
    ? 'from-[#A31135] via-[#C11640] to-[#D43254] shadow-[#C11640]/20'
    : 'from-[#374736] via-[#465945] to-[#587056] shadow-[#465945]/20'

  const ctaTextColor = variant === 'crimson' ? 'text-[#C11640]' : 'text-[#374736]'
  const mutedTextColor = variant === 'crimson' ? 'text-rose-50/90' : 'text-emerald-50/90'
  const subtleTextColor = variant === 'crimson' ? 'text-rose-100/80' : 'text-emerald-100/80'

  return (
    <section aria-labelledby={id} className="relative flex flex-col">
      <div className={`relative flex flex-1 flex-col overflow-hidden rounded-[2rem] bg-gradient-to-br ${gradientClass} p-6 text-white shadow-xl sm:p-8`}>
        <div className="absolute -right-12 -top-14 h-48 w-48 rounded-full border-[28px] border-white/5" aria-hidden="true" />
        <div className="relative flex flex-1 flex-col">
          <div className="flex items-start justify-between gap-4">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-white/15 ring-1 ring-white/20">
              {icon}
            </div>
            <span className="rounded-full bg-white/15 px-3 py-1.5 text-[11px] font-extrabold uppercase tracking-wider ring-1 ring-white/15">
              {badge}
            </span>
          </div>

          <h2 id={id} className="mt-6 text-2xl font-black tracking-tight">{title}</h2>
          <p className={`mt-2 text-sm leading-6 ${mutedTextColor}`}>
            {description}
          </p>

          <div className="mt-6 flex-1 rounded-2xl bg-black/15 p-4 ring-1 ring-white/10" aria-live="polite">
            {loading ? (
              <div className={`flex items-center gap-3 text-sm ${mutedTextColor}`}>
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white" />
                Buscando la última versión…
              </div>
            ) : error ? (
              <div>
                <p className={`text-sm leading-6 ${mutedTextColor}`}>{error}</p>
                <button
                  type="button"
                  onClick={onRetry}
                  className="mt-3 inline-flex items-center gap-2 rounded-lg px-1 py-1 text-sm font-bold text-white underline decoration-white/50 underline-offset-4 hover:decoration-white"
                >
                  <RefreshCw size={15} />
                  Intentar de nuevo
                </button>
              </div>
            ) : release ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-extrabold">Versión {release.versionName}</span>
                  <span className="rounded-full bg-emerald-300/20 px-2.5 py-1 text-xs font-bold text-emerald-100 ring-1 ring-emerald-100/25">
                    Disponible
                  </span>
                </div>
                <p className={`mt-1 text-xs ${subtleTextColor}`}>
                  Compilación {release.versionCode}{updatedDate ? ` · Publicada el ${updatedDate}` : ''}
                </p>
                {release.releaseNotes && (() => {
                  const items = release.releaseNotes
                    .split(/\r?\n/)
                    .map((line) => line.replace(/^\s*[-•*]\s*/, '').trim())
                    .filter(Boolean)
                  if (items.length > 1) {
                    return (
                      <ul className={`mt-3 space-y-1.5 border-t border-white/15 pt-3 text-sm leading-5 ${mutedTextColor}`}>
                        {items.map((item, idx) => (
                          <li key={idx} className="flex items-start gap-2">
                            <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-white/80" aria-hidden="true" />
                            <span>{item}</span>
                          </li>
                        ))}
                      </ul>
                    )
                  }
                  return (
                    <p className={`mt-3 border-t border-white/15 pt-3 text-sm leading-5 whitespace-pre-line ${mutedTextColor}`}>
                      {items[0] || release.releaseNotes}
                    </p>
                  )
                })()}
              </>
            ) : null}
          </div>

          {release && !loading && !error && (
            <>
              <a
                href={release.apkUrl}
                className={`mt-5 flex min-h-14 w-full items-center justify-center gap-2.5 rounded-full bg-white px-5 py-3.5 text-base font-black ${ctaTextColor} shadow-lg transition hover:-translate-y-0.5 hover:bg-[#F9F5E9] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white`}
              >
                <ArrowDownToLine size={20} />
                Descargar APK
              </a>
              <details className="group mt-3 overflow-hidden rounded-xl border border-white/15 bg-white/5">
                <summary className={`flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-4 py-2.5 text-sm font-bold ${mutedTextColor} marker:hidden [&::-webkit-details-marker]:hidden`}>
                  <span>Versiones anteriores</span>
                  <span className="flex items-center gap-2">
                    <span className={`text-xs font-semibold ${subtleTextColor}`}>{release.previousReleases.length}</span>
                    <ChevronDown size={16} className="transition-transform group-open:rotate-180" />
                  </span>
                </summary>
                <div className="border-t border-white/10 px-4 py-2">
                  {previousReleasesError ? (
                    <p className={`py-2 text-xs leading-5 ${subtleTextColor}`}>{previousReleasesError}</p>
                  ) : previousReleasesLoading ? (
                    <p className={`py-2 text-xs leading-5 ${subtleTextColor}`}>Buscando versiones anteriores…</p>
                  ) : release.previousReleases.length ? (
                    <ul className="divide-y divide-white/10">
                      {release.previousReleases.map((previousRelease) => (
                        <li key={previousRelease.versionCode}>
                          <a
                            href={previousRelease.apkUrl}
                            className={`flex min-h-11 items-center justify-between gap-3 py-2 text-sm ${mutedTextColor} transition hover:text-white`}
                          >
                            <span>{title} · versión {previousRelease.versionCode}</span>
                            <ArrowDownToLine size={16} />
                          </a>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className={`py-2 text-xs leading-5 ${subtleTextColor}`}>No hay versiones anteriores disponibles.</p>
                  )}
                </div>
              </details>
            </>
          )}
          <p className={`mt-3 text-center text-xs leading-5 ${subtleTextColor}`}>
            Descarga el archivo e instala la app en tu dispositivo Android.
          </p>
        </div>
      </div>
    </section>
  )
}

export default function DownloadPageClient() {
  const tiendaRelease = useAndroidAppRelease('tienda_android', 'fuddi-tienda', 'Fuddi Tiendas')
  const deliveryRelease = useAndroidAppRelease('delivery_android', 'fuddi-delivery', 'Fuddi Delivery')

  return (
    <div className="min-h-screen overflow-hidden bg-[#F9F5E9] text-[#1F1A17]">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-5 py-5 sm:px-8">
        <Link href="/" className="flex items-center gap-2 rounded-lg" aria-label="Fuddi, ir al inicio">
          <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[#C11640] text-lg font-black text-white">f</span>
          <span className="text-2xl font-black tracking-tight text-[#C11640]">fuddi</span>
        </Link>
        <Link href="/" className="inline-flex items-center gap-2 rounded-full border border-[#E8E1D3] bg-white px-4 py-2.5 text-sm font-bold text-[#1F1A17] shadow-sm transition hover:bg-[#F2ECE0] hover:text-[#C11640]">
          <Globe2 size={16} />
          <span className="hidden sm:inline">Ir a Fuddi web</span>
          <span className="sm:hidden">Web</span>
        </Link>
      </header>

      <div className="mx-auto max-w-6xl px-5 pb-20 pt-6 sm:px-8 sm:pt-10">
        <section className="max-w-3xl">
          <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-[#E8E1D3] bg-white px-3.5 py-2 text-xs font-extrabold uppercase tracking-[0.12em] text-[#C11640] shadow-sm">
            <Smartphone size={15} />
            Apps oficiales de Fuddi para Android
          </div>
          <h1 className="text-4xl font-black leading-[1.08] tracking-tight sm:text-5xl">
            Tu tienda y tus entregas, <span className="text-[#C11640]">siempre a mano.</span>
          </h1>
          <p className="mt-4 max-w-2xl text-base leading-7 text-[#6E655D] sm:text-lg">
            Descarga las aplicaciones Android oficiales de Fuddi para gestionar pedidos en tu negocio o entregar órdenes en tiempo real desde tu celular.
          </p>

          <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm font-semibold text-[#6E655D]">
            <span className="inline-flex items-center gap-2"><Check size={17} className="text-[#465945]" /> Descarga oficial</span>
            <span className="inline-flex items-center gap-2"><Check size={17} className="text-[#465945]" /> Actualizaciones automáticas</span>
            <span className="inline-flex items-center gap-2"><Check size={17} className="text-[#465945]" /> Alertas en tiempo real</span>
          </div>
        </section>

        <section className="mt-10 grid gap-6 lg:grid-cols-2" aria-label="Descargas disponibles para Android">
          <AndroidReleaseCard
            id="android-tienda-download-title"
            title="Fuddi Tiendas"
            badge="Android · Tiendas"
            description="Recibe pedidos al instante, imprime tickets térmicos y administra tu negocio estés donde estés."
            icon={<Store size={27} />}
            variant="crimson"
            state={tiendaRelease}
            onRetry={() => void tiendaRelease.reload()}
          />

          <AndroidReleaseCard
            id="android-delivery-download-title"
            title="Fuddi Delivery"
            badge="Android · Repartidores"
            description="Recibe avisos de nuevos envíos al instante, abre la ruta en GPS y actualiza el estado de cada entrega."
            icon={<Truck size={27} />}
            variant="forest"
            state={deliveryRelease}
            onRetry={() => void deliveryRelease.reload()}
          />
        </section>

        <section className="mt-20 sm:mt-24" aria-labelledby="apps-title">
          <div className="mb-7 max-w-xl">
            <p className="text-xs font-extrabold uppercase tracking-[0.15em] text-[#C11640]">Una app para cada experiencia</p>
            <h2 id="apps-title" className="mt-2 text-2xl font-black tracking-tight sm:text-3xl">Fuddi te acompaña en cada paso</h2>
          </div>

          <div className="grid gap-4 md:grid-cols-3">
            <article className="rounded-3xl border border-[#E8E1D3] bg-white p-6 shadow-sm">
              <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#FCE8ED] text-[#C11640]"><Store size={21} /></div>
              <div className="mt-5 flex items-center gap-2">
                <h3 className="font-extrabold">Para Tiendas</h3>
                <span className="rounded-full bg-[#EBF2EA] px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wide text-[#465945]">Disponible</span>
              </div>
              <p className="mt-2 text-sm leading-6 text-[#6E655D]">Gestiona tus pedidos desde Android o inicia sesión en la web.</p>
              <Link href="/business/login" className="mt-4 inline-flex items-center gap-1.5 text-sm font-bold text-[#C11640] hover:underline">
                Acceder a mi tienda <ArrowRight size={15} />
              </Link>
            </article>

            <article className="rounded-3xl border border-[#E8E1D3] bg-white p-6 shadow-sm">
              <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#EBF2EA] text-[#465945]"><Truck size={21} /></div>
              <div className="mt-5 flex items-center gap-2">
                <h3 className="font-extrabold">Para Repartidores</h3>
                <span className="rounded-full bg-[#EBF2EA] px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wide text-[#465945]">Disponible</span>
              </div>
              <p className="mt-2 text-sm leading-6 text-[#6E655D]">Lleva cada entrega al día desde la app Android o el panel web de repartidores.</p>
              <Link href="/delivery/login" className="mt-4 inline-flex items-center gap-1.5 text-sm font-bold text-[#465945] hover:underline">
                Acceder como repartidor <ArrowRight size={15} />
              </Link>
            </article>

            <article className="rounded-3xl border border-[#E8E1D3] bg-white p-6 shadow-sm">
              <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#F2ECE0] text-[#6E655D]"><Users size={21} /></div>
              <div className="mt-5 flex items-center gap-2">
                <h3 className="font-extrabold">Para Clientes</h3>
                <span className="rounded-full bg-[#FEF3E2] px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wide text-[#D57713]">Próximamente</span>
              </div>
              <p className="mt-2 text-sm leading-6 text-[#6E655D]">Mientras tanto, encuentra tus favoritos y pide directamente desde Fuddi web.</p>
              <Link href="/" className="mt-4 inline-flex items-center gap-1.5 text-sm font-bold text-[#C11640] hover:underline">
                Explorar Fuddi web <ExternalLink size={14} />
              </Link>
            </article>
          </div>
        </section>

        <section className="mt-12 flex flex-col gap-5 rounded-3xl border border-[#E8E1D3] bg-white p-6 sm:flex-row sm:items-center sm:justify-between sm:p-8">
          <div className="flex gap-4">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[#FCE8ED] text-[#C11640]"><Clock3 size={21} /></div>
            <div>
              <h2 className="font-extrabold">¿Cómo instalar la app?</h2>
              <p className="mt-1 max-w-2xl text-sm leading-6 text-[#6E655D]">Descarga el APK en tu dispositivo Android, ábrelo y sigue las instrucciones para completar la instalación. Es posible que Android te pida autorizar la instalación desde tu navegador.</p>
            </div>
          </div>
          <Link href="/" className="inline-flex shrink-0 items-center justify-center gap-2 rounded-full border border-[#E8E1D3] bg-[#F9F5E9] px-5 py-3 text-sm font-bold text-[#1F1A17] transition hover:bg-[#F2ECE0] hover:text-[#C11640]">
            Usar Fuddi web <ArrowRight size={16} />
          </Link>
        </section>

        <footer className="mt-12 flex flex-col items-center justify-between gap-3 border-t border-[#E8E1D3] pt-6 text-xs text-[#6E655D] sm:flex-row">
          <span>Fuddi · Una experiencia web y Android</span>
          <a href="https://fuddi.shop" className="font-semibold hover:text-[#C11640]">fuddi.shop</a>
        </footer>
      </div>
    </div>
  )
}
