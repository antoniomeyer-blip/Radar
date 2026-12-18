import type { NextConfig } from "next";

const config: NextConfig = {
  transpilePackages: ["@radar/shared", "@radar/db", "@radar/providers"],
  serverExternalPackages: ["postgres", "@aws-sdk/client-sesv2"],
  poweredByHeader: false,
  experimental: { serverActions: { bodySizeLimit: "8mb" } },
};

export default config;
