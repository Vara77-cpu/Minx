
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  turbopack: {
    root: process.cwd(),
  },

  // Allow the local development host used by your network
  allowedDevOrigins: ["172.26.128.1"],
};

export default nextConfig;
