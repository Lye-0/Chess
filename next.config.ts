import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  allowedDevOrigins: ["172.30.160.1", "172.31.203.56"],
  distDir:
    process.env.CHESS_SECURITY_VERIFICATION === "true"
      ? ".next-security"
      : process.env.NODE_ENV === "development" && process.env.CHESS_EMULATOR_DEV === "true"
        ? ".next-emulator"
        : ".next",
};

export default nextConfig;
