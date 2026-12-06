import { fileURLToPath } from "node:url";
/** @type {import('next').NextConfig} */
const nextConfig = { reactStrictMode: true, poweredByHeader: false, turbopack: { root: fileURLToPath(new URL(".", import.meta.url)) } };
export default nextConfig;
