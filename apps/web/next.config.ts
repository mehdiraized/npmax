import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          // The landing page is framed by our own origin only.
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'self'; object-src 'none'; base-uri 'self'" },
        ],
      },
    ];
  },
  experimental: {
    // TypeScript 7 (native) has no JS compiler API; use local `tsc` instead.
    useTypeScriptCli: true,
  },
  transpilePackages: [
    "@npmax/ui",
    "@npmax/core",
    "@npmax/types",
    "@npmax/api-client",
    "@npmax/app-shell",
  ],
};

export default nextConfig;
