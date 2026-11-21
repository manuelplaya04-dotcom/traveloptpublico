import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // APIs que Safari no tiene (o no tenía hasta la 17.4): solo a través de lib/browser.ts, que trae el reemplazo.
  // Usarlas directo mostró el Error Boundary en la página de resultados (producción, 2026-11-21).
  {
    ignores: ["lib/browser.ts"],
    rules: {
      "no-restricted-globals": ["error",
        { name: "requestIdleCallback", message: "Safari no lo tiene: usá onIdle de @/lib/browser." },
        { name: "cancelIdleCallback", message: "Safari no lo tiene: usá onIdle de @/lib/browser." }],
      "no-restricted-properties": ["error",
        { object: "AbortSignal", property: "any", message: "Safari < 17.4 no lo tiene: usá anySignal de @/lib/browser." },
        { object: "window", property: "requestIdleCallback", message: "Safari no lo tiene: usá onIdle de @/lib/browser." }],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
