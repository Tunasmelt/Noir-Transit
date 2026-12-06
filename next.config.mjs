import { fileURLToPath } from "node:url";
/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  output: "export",            // fully static: `next build` writes the site to out/, for GitHub Pages, S3, Netlify and the like
  images: { unoptimized: true },
  // Hosting under a subpath (a GitHub Pages project site)? Build with NEXT_PUBLIC_BASE_PATH=/Noir-Transit.
  // The game reads the same variable to prefix its audio and texture URLs.
  basePath: process.env.NEXT_PUBLIC_BASE_PATH || "",
  turbopack: { root: fileURLToPath(new URL(".", import.meta.url)) },
};
export default nextConfig;
