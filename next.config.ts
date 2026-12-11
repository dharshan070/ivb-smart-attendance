import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Permit an isolated build output when cloud-sync software holds the default .next tree.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  /**
   * `next dev` otherwise appends a delimited block into CLAUDE.md on every run, and
   * re-adds it if removed.
   *
   * CLAUDE.md in this repo is not a scratch file — it is the project's standing rules, the
   * document that says attendance is credited only up to the last confirmed heartbeat and
   * that an unimplemented check must never return a synthetic pass. A build tool writing
   * into it is a build tool editing the spec. Off.
   */
   agentRules: false,
  allowedDevOrigins: ["192.168.1.172"],
};

export default nextConfig;
