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

type AndroidRelease = {
  versionCode: number
  versionName: string
  apkUrl: string
  releaseNotes: string
  updatedAt: Date | null
  previousReleases: PreviousRelease[]
}

type PreviousRelease = {
  versionCode: number
  apkUrl: string
}

export default function DownloadPageClient() {
  const [release, setRelease] = useState<AndroidRelease | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [previousReleasesLoading, setPreviousReleasesLoading] = useState(false)
  const [previousReleasesError, setPreviousReleasesError] = useState('')

  const loadRelease = useCallback(async () => {
    setLoading(true)
    setError('')
    setPreviousReleasesError('')

    try {
      const [{ db, storage }, { doc, getDoc, Timestamp }, { getDownloadURL, listAll, ref }] = await Promise.all([
        import('@/lib/firebase'),
        import('firebase/firestore'),
        import('firebase/storage'),
      ])
      const snapshot = await getDoc(doc(db, 'appConfig', 'tienda_android'))

      if (!snapshot.exists()) {
        setError('Todavía no hay una versión Android publicada.')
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
        setError('La información de descarga no es válida. Inténtalo más tarde.')
        return
      }

      const expectedPath = `/v0/b/multitienda-69778.firebasestorage.app/o/fuddi-tienda-v${versionCode}.apk`
      if (
        !Number.isSafeInteger(versionCode) ||
        versionCode < 1 ||
        !versionName ||
        parsedUrl.protocol !== 'https:' ||
        parsedUrl.hostname !== 'firebasestorage.googleapis.com' ||
        parsedUrl.pathname !== expectedPath ||
        !parsedUrl.searchParams.get('token')?.trim()
      ) {
        setError('La información de descarga no es válida. Inténtalo más tarde.')
        return
      }

      setRelease({
        versionCode,
        versionName,
        apkUrl: parsedUrl.toString(),
        releaseNotes: typeof data.releaseNotes === 'string' ? data.releaseNotes.trim() : '',
        updatedAt: data.updatedAt instanceof Timestamp ? data.updatedAt.toDate() : null,
        previousReleases: [],
      })
      setLoading(false)
      setPreviousReleasesLoading(true)

      try {
        const { items } = await listAll(ref(storage))
        const candidates = items.flatMap((item) => {
          const match = item.name.match(/^fuddi-tienda-v(\d+)\.apk$/)
          const code = match ? Number(match[1]) : 0
          return Number.isSafeInteger(code) && code > 0 && code < versionCode
            ? [{ item, versionCode: code }]
            : []
        })
          .sort((a, b) => b.versionCode - a.versionCode)
          .slice(0, 2)

        const previousReleases = await Promise.all(candidates.map(async ({ item, versionCode: previousVersionCode }) => {
          const previousUrl = new URL(await getDownloadURL(item))
          const previousExpectedPath = `/v0/b/multitienda-69778.firebasestorage.app/o/fuddi-tienda-v${previousVersionCode}.apk`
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
        setRelease((current) => current ? { ...current, previousReleases } : current)
      } catch (historyLoadError) {
        console.error('Error cargando versiones anteriores de Fuddi Tiendas:', historyLoadError)
        setPreviousReleasesError('No pudimos cargar las versiones anteriores.')
      } finally {
        setPreviousReleasesLoading(false)
      }
    } catch (loadError) {
      console.error('Error cargando la versión Android de Fuddi:', loadError)
      setError('No pudimos consultar la versión disponible. Revisa tu conexión e inténtalo de nuevo.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadRelease()
  }, [loadRelease])

  const updatedDate = release?.updatedAt
    ? new Intl.DateTimeFormat('es-EC', { day: 'numeric', month: 'long', year: 'numeric' }).format(release.updatedAt)
    : null

  return (
    <div className="min-h-screen overflow-hidden bg-[#fffaf6] text-slate-900">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-5 py-5 sm:px-8">
        <Link href="/" className="flex items-center gap-2 rounded-lg" aria-label="Fuddi, ir al inicio">
          <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[#a71919] text-lg font-black text-white">f</span>
          <span className="text-2xl font-black tracking-tight text-[#a71919]">fuddi</span>
        </Link>
        <Link href="/" className="inline-flex items-center gap-2 rounded-full border border-orange-100 bg-white px-4 py-2.5 text-sm font-bold text-slate-700 shadow-sm transition hover:border-orange-200 hover:text-[#a71919]">
          <Globe2 size={16} />
          <span className="hidden sm:inline">Ir a Fuddi web</span>
          <span className="sm:hidden">Web</span>
        </Link>
      </header>

      <div className="mx-auto max-w-6xl px-5 pb-20 pt-6 sm:px-8 sm:pt-12">
        <section className="grid items-center gap-12 lg:grid-cols-[1fr_0.88fr] lg:gap-16">
          <div>
            <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-orange-100 bg-white px-3.5 py-2 text-xs font-extrabold uppercase tracking-[0.12em] text-[#a71919] shadow-sm">
              <Smartphone size={15} />
              Fuddi también es Android
            </div>
            <h1 className="max-w-2xl text-4xl font-black leading-[1.08] tracking-tight sm:text-5xl lg:text-6xl">
              Tu tienda y tus pedidos, <span className="text-[#a71919]">siempre a mano.</span>
            </h1>
            <p className="mt-5 max-w-xl text-base leading-7 text-slate-600 sm:text-lg">
              Descarga la app Android de Fuddi Tiendas para recibir y gestionar pedidos desde tu celular. También puedes usar Fuddi desde la web.
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-x-5 gap-y-3 text-sm font-semibold text-slate-600">
              <span className="inline-flex items-center gap-2"><Check size={17} className="text-emerald-600" /> Descarga oficial</span>
              <span className="inline-flex items-center gap-2"><Check size={17} className="text-emerald-600" /> Actualizada desde Fuddi</span>
            </div>
          </div>

          <section aria-labelledby="android-download-title" className="relative">
            <div className="absolute -inset-5 rounded-[2.5rem] bg-orange-100/70 blur-2xl" aria-hidden="true" />
            <div className="relative overflow-hidden rounded-[2rem] bg-gradient-to-br from-[#951515] via-[#aa1919] to-[#cf3b20] p-6 text-white shadow-2xl shadow-red-950/15 sm:p-8">
              <div className="absolute -right-12 -top-14 h-48 w-48 rounded-full border-[28px] border-white/5" aria-hidden="true" />
              <div className="relative">
                <div className="flex items-start justify-between gap-4">
                  <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-white/15 ring-1 ring-white/20">
                    <Store size={27} />
                  </div>
                  <span className="rounded-full bg-white/15 px-3 py-1.5 text-[11px] font-extrabold uppercase tracking-wider ring-1 ring-white/15">
                    Android · Tiendas
                  </span>
                </div>

                <h2 id="android-download-title" className="mt-7 text-2xl font-black">Fuddi Tiendas</h2>
                <p className="mt-2 max-w-sm text-sm leading-6 text-red-50/90">
                  Administra pedidos y mantente al tanto de tu negocio estés donde estés.
                </p>

                <div className="mt-6 rounded-2xl bg-black/10 p-4 ring-1 ring-white/10" aria-live="polite">
                  {loading ? (
                    <div className="flex items-center gap-3 text-sm text-red-50">
                      <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white" />
                      Buscando la última versión…
                    </div>
                  ) : error ? (
                    <div>
                      <p className="text-sm leading-6 text-red-50">{error}</p>
                      <button
                        type="button"
                        onClick={() => void loadRelease()}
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
                        <span className="rounded-full bg-emerald-300/15 px-2.5 py-1 text-xs font-bold text-emerald-100 ring-1 ring-emerald-100/20">Disponible</span>
                      </div>
                      <p className="mt-1 text-xs text-red-100/80">Versión {release.versionCode}{updatedDate ? ` · Publicada el ${updatedDate}` : ''}</p>
                      {release.releaseNotes && (() => {
                        const items = release.releaseNotes
                          .split(/\r?\n/)
                          .map((line) => line.replace(/^\s*[-•*]\s*/, '').trim())
                          .filter(Boolean)
                        if (items.length > 1) {
                          return (
                            <ul className="mt-3 space-y-1.5 border-t border-white/15 pt-3 text-sm leading-5 text-red-50">
                              {items.map((item, idx) => (
                                <li key={idx} className="flex items-start gap-2">
                                  <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-red-200/90" aria-hidden="true" />
                                  <span>{item}</span>
                                </li>
                              ))}
                            </ul>
                          )
                        }
                        return (
                          <p className="mt-3 border-t border-white/15 pt-3 text-sm leading-5 text-red-50 whitespace-pre-line">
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
                      className="mt-5 flex min-h-14 w-full items-center justify-center gap-2.5 rounded-2xl bg-white px-5 py-3.5 text-base font-black text-[#a71919] shadow-lg transition hover:-translate-y-0.5 hover:bg-orange-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                    >
                      <ArrowDownToLine size={20} />
                      Descargar APK
                    </a>
                    <details className="group mt-3 overflow-hidden rounded-xl border border-white/15 bg-white/5">
                      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-4 py-2.5 text-sm font-bold text-red-50 marker:hidden [&::-webkit-details-marker]:hidden">
                        <span>Versiones anteriores</span>
                        <span className="flex items-center gap-2">
                          <span className="text-xs font-semibold text-red-100/75">{release.previousReleases.length}</span>
                          <ChevronDown size={16} className="transition-transform group-open:rotate-180" />
                        </span>
                      </summary>
                      <div className="border-t border-white/10 px-4 py-2">
                        {previousReleasesError ? (
                          <p className="py-2 text-xs leading-5 text-red-100">{previousReleasesError}</p>
                        ) : previousReleasesLoading ? (
                          <p className="py-2 text-xs leading-5 text-red-100">Buscando versiones anteriores…</p>
                        ) : release.previousReleases.length ? (
                          <ul className="divide-y divide-white/10">
                            {release.previousReleases.map((previousRelease) => (
                              <li key={previousRelease.versionCode}>
                                <a
                                  href={previousRelease.apkUrl}
                                  className="flex min-h-11 items-center justify-between gap-3 py-2 text-sm text-red-50 transition hover:text-white"
                                >
                                  <span>Fuddi Tiendas · código {previousRelease.versionCode}</span>
                                  <ArrowDownToLine size={16} />
                                </a>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="py-2 text-xs leading-5 text-red-100">No hay versiones anteriores disponibles.</p>
                        )}
                      </div>
                    </details>
                  </>
                )}
                <p className="mt-3 text-center text-xs leading-5 text-red-100/80">
                  Descarga el archivo e instala la app en tu dispositivo Android.
                </p>
              </div>
            </div>
          </section>
        </section>

        <section className="mt-20 sm:mt-24" aria-labelledby="apps-title">
          <div className="mb-7 max-w-xl">
            <p className="text-xs font-extrabold uppercase tracking-[0.15em] text-[#a71919]">Una app para cada experiencia</p>
            <h2 id="apps-title" className="mt-2 text-2xl font-black tracking-tight sm:text-3xl">Fuddi te acompaña en cada paso</h2>
          </div>

          <div className="grid gap-4 md:grid-cols-3">
            <article className="rounded-3xl border border-orange-100 bg-white p-6 shadow-sm">
              <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-red-50 text-[#a71919]"><Store size={21} /></div>
              <div className="mt-5 flex items-center gap-2">
                <h3 className="font-extrabold">Para Tiendas</h3>
                <span className="rounded-full bg-emerald-50 px-2 py-1 text-[10px] font-extrabold uppercase tracking-wide text-emerald-700">Disponible</span>
              </div>
              <p className="mt-2 text-sm leading-6 text-slate-600">Gestiona tus pedidos desde Android o inicia sesión en la web.</p>
              <Link href="/business/login" className="mt-4 inline-flex items-center gap-1.5 text-sm font-bold text-[#a71919] hover:underline">
                Acceder a mi tienda <ArrowRight size={15} />
              </Link>
            </article>

            <article className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
              <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-slate-100 text-slate-600"><Truck size={21} /></div>
              <div className="mt-5 flex items-center gap-2">
                <h3 className="font-extrabold">Para Repartidores</h3>
                <span className="rounded-full bg-amber-50 px-2 py-1 text-[10px] font-extrabold uppercase tracking-wide text-amber-700">Próximamente</span>
              </div>
              <p className="mt-2 text-sm leading-6 text-slate-600">Estamos preparando una experiencia dedicada para quienes llevan cada pedido.</p>
            </article>

            <article className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
              <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-slate-100 text-slate-600"><Users size={21} /></div>
              <div className="mt-5 flex items-center gap-2">
                <h3 className="font-extrabold">Para Clientes</h3>
                <span className="rounded-full bg-amber-50 px-2 py-1 text-[10px] font-extrabold uppercase tracking-wide text-amber-700">Próximamente</span>
              </div>
              <p className="mt-2 text-sm leading-6 text-slate-600">Mientras tanto, encuentra tus favoritos y pide directamente desde Fuddi web.</p>
              <Link href="/" className="mt-4 inline-flex items-center gap-1.5 text-sm font-bold text-[#a71919] hover:underline">
                Explorar Fuddi web <ExternalLink size={14} />
              </Link>
            </article>
          </div>
        </section>

        <section className="mt-12 flex flex-col gap-5 rounded-3xl border border-orange-100 bg-white p-6 sm:flex-row sm:items-center sm:justify-between sm:p-8">
          <div className="flex gap-4">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-orange-50 text-[#a71919]"><Clock3 size={21} /></div>
            <div>
              <h2 className="font-extrabold">¿Cómo instalar la app?</h2>
              <p className="mt-1 max-w-2xl text-sm leading-6 text-slate-600">Descarga el APK en tu dispositivo Android, ábrelo y sigue las instrucciones para completar la instalación. Es posible que Android te pida autorizar la instalación desde tu navegador.</p>
            </div>
          </div>
          <Link href="/" className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl border border-slate-200 px-4 py-3 text-sm font-bold text-slate-700 transition hover:border-orange-200 hover:text-[#a71919]">
            Usar Fuddi web <ArrowRight size={16} />
          </Link>
        </section>

        <footer className="mt-12 flex flex-col items-center justify-between gap-3 border-t border-orange-100 pt-6 text-xs text-slate-500 sm:flex-row">
          <span>Fuddi · Una experiencia web y Android</span>
          <a href="https://fuddi.shop" className="font-semibold hover:text-[#a71919]">fuddi.shop</a>
        </footer>
      </div>
    </div>
  )
}
