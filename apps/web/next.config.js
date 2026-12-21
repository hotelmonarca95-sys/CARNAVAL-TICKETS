/** @type {import('next').NextConfig} */
const nextConfig = {
  // No anunciar "X-Powered-By: Next.js".
  poweredByHeader: false,
  // Cabeceras de seguridad para todas las páginas y rutas.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          // Nadie puede meter la app dentro de otro sitio para engañar clics.
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          // La cámara solo la usa esta misma app (pantalla de verificación).
          { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=(self), payment=()" },
          { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
        ],
      },
    ];
  },
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'upload.wikimedia.org',
      },
    ],
  },
};

export default nextConfig;