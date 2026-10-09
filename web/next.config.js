/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  output: 'standalone',
  // Keep native/binary deps (Playwright, better-sqlite3) out of the server bundler.
  serverExternalPackages: ['playwright', 'playwright-core', 'better-sqlite3', '@anthropic-ai/claude-agent-sdk'],
  // Proxy the backend under the same origin so the browser never needs to reach
  // 127.0.0.1:8080 directly — works on localhost and over Tailscale alike.
  async rewrites() {
    const backend = process.env.BACKEND_URL ?? 'http://127.0.0.1:8080';
    return [{ source: '/api/v1/:path*', destination: `${backend}/api/v1/:path*` }];
  },
};
module.exports = nextConfig;
