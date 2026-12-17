/** @type {import('next').NextConfig} */
const withPWA = require('@ducanh2912/next-pwa').default({
  dest: 'public',
  register: true,
  disable: process.env.NODE_ENV === 'development',
  cacheOnFrontEndNav: false,
  aggressiveFrontEndNavCaching: false,
  extendDefaultRuntimeCaching: true,
  workboxOptions: {
    skipWaiting: true,
    clientsClaim: true,
    cleanupOutdatedCaches: true,
    exclude: [
      /middleware-manifest\.json$/,
      /_middleware\.js$/,
      /_middleware\.js\.map$/
    ],
    runtimeCaching: [
      // Nunca interceptar streams ni APIs en tiempo real de Firebase/Google (evita colgar Firestore en móvil/PWA)
      {
        urlPattern: /^https:\/\/(?:firestore|identitytoolkit|securetoken|firebaseinstallations|fcmregistrations)\.googleapis\.com\/.*/i,
        handler: 'NetworkOnly',
      },
      // Nunca cachear endpoints /api/ (admin, whatsapp, auth, pagos)
      {
        urlPattern: ({ sameOrigin, url: { pathname } }) => sameOrigin && pathname.startsWith('/api/'),
        handler: 'NetworkOnly',
        options: {
          cacheName: 'apis',
        },
      },
      // Nunca cachear rutas del panel /admin
      {
        urlPattern: ({ sameOrigin, url: { pathname } }) => sameOrigin && pathname.startsWith('/admin'),
        handler: 'NetworkOnly',
      },
      {
        urlPattern: /^https:\/\/firebasestorage\.googleapis\.com\/.*/i,
        handler: 'StaleWhileRevalidate',
        options: {
          cacheName: 'firebase-image-cache',
          expiration: {
            maxEntries: 200,
            maxAgeSeconds: 30 * 24 * 60 * 60, // 30 días
          },
        },
      },
      {
        urlPattern: /\.(?:png|jpg|jpeg|svg|gif|webp|ico)(?:\?.*)?$/i,
        handler: 'CacheFirst',
        options: {
          cacheName: 'image-cache',
          expiration: {
            maxEntries: 100,
            maxAgeSeconds: 30 * 24 * 60 * 60, // 30 días
          },
        },
      },
      // Sobrescribir la regla 'cross-origin' por defecto para no interceptar streams externos ni imponer timeout de 10s
      {
        urlPattern: ({ sameOrigin, url }) =>
          !sameOrigin &&
          !url.hostname.startsWith('fonts.') &&
          !url.hostname.includes('firebasestorage'),
        handler: 'NetworkOnly',
        options: {
          cacheName: 'cross-origin',
        },
      },
    ],
  },
});

const nextConfig = {
  serverExternalPackages: ['firebase-admin', '@whiskeysockets/baileys', 'pino', 'qrcode', 'ws'],
  outputFileTracingIncludes: {
    '/api/whatsapp/bridge': [
      './node_modules/@whiskeysockets/baileys/**/*',
    ],
  },
  images: {
    unoptimized: true,
    remotePatterns: [
      {
        protocol: 'https',
        hostname: '**',
      },
    ],
  },
  // Optimize loading to reduce preload warnings
  experimental: {
    optimizePackageImports: ['@react-google-maps/api', 'bootstrap-icons', 'lucide-react', 'firebase/firestore', 'firebase/auth'],
  },
  // Reduce resource preloading for better performance
  webpack: (config, { isServer }) => {
    if (!isServer) {
      config.resolve.fallback = {
        ...config.resolve.fallback,
        fs: false,
        net: false,
        tls: false,
      };
    }
    return config;
  },
}

module.exports = withPWA(nextConfig)
