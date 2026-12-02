/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: {
    instrumentationHook: true,
    outputFileTracingIncludes: {
      "/api/**/*": ["./public/**/*"],
    },
  },
  typescript: {
    ignoreBuildErrors: false,
  },
  allowedDevOrigins: [
    "http://192.168.1.37:3000",
    "192.168.1.37",
    "http://192.168.1.39:3000",
    "192.168.1.39",
    "http://localhost:3000",
    "localhost",
  ],
  eslint: {
    ignoreDuringBuilds: false,
  },
  // Webpack configuration to prevent bundling Node core modules in client builds.
  // Handles both "fs"/"net"/etc. and the "node:" URI scheme (e.g., node:fs, node:buffer)
  // that firebase-admin and google-auth-library use.
  webpack: (config, { isServer }) => {
    if (!isServer) {
      const coreModules = [
        "net", "fs", "tls", "child_process", "path", "crypto",
        "buffer", "events", "http", "https", "stream", "util",
        "url", "zlib", "process", "console", "dgram", "dns",
        "readline", "repl", "v8", "vm", "worker_threads", "perf_hooks",
        "async_hooks", "assert", "os", "querystring", "domain",
      ];

      // 1. Empty fallbacks for all bare module names.
      config.resolve.fallback = {
        ...(config.resolve.fallback || {}),
        ...coreModules.reduce((acc, m) => ({ ...acc, [m]: false }), {}),
      };

      // 2. Alias every "node:<module>" import directly to false.
      //    This resolves the UnhandledSchemeError in Next.js 14 / webpack 5.
      config.resolve.alias = {
        ...(config.resolve.alias || {}),
        ...coreModules.reduce((acc, m) => ({ ...acc, [`node:${m}`]: false }), {}),
      };
    }
    return config;
  },
};

module.exports = nextConfig;



