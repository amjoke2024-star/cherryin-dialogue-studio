import type { NextConfig } from "next";

const nextConfig: NextConfig =
  process.env.NEXT_OUTPUT_STANDALONE === "1" || process.platform === "win32"
    ? { output: "standalone" }
    : {};

export default nextConfig;
