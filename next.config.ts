import type { NextConfig } from "next";

const nextConfig: NextConfig = {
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
};

export default nextConfig;
