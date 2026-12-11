import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    // Next's configured distDir and isolated validation builds.
    ".next-build/**",
    ".next-trial-build/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // The native shell. Everything we author in there is Kotlin, Gradle or XML, none of
    // which ESLint reads. What it WOULD read is Capacitor's generated `native-bridge.js`
    // and whatever Gradle leaves in `android/app/build/` — third-party output that we do
    // not edit and cannot fix, reported as warnings against our own name.
    "android/**",
  ]),
]);

export default eslintConfig;
