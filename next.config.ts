import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  agentRules: false,
  // Magic-link verification query strings contain credentials.
  logging: { incomingRequests: false },
};

export default nextConfig;
