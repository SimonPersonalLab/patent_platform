import parser from "@typescript-eslint/parser";
import typescript from "@typescript-eslint/eslint-plugin";
import hooks from "eslint-plugin-react-hooks";
import next from "@next/eslint-plugin-next";

export default [
  { ignores: [".next*/**", ".pnpm-store/**", "out/**", "output/**", "dist/**", "build/**",
    "coverage/**", "**/vendor/**", "**/node_modules/**", "next-env.d.ts", "public/**", "logs/**"] },
  {
    files: ["**/*.{js,cjs,mjs,ts,tsx}"],
    rules: {
      "no-async-promise-executor": "error",
      "no-dupe-else-if": "error",
      "no-func-assign": "error",
      "no-unsafe-finally": "error",
      "no-unreachable": "error",
      "no-self-assign": "error",
    },
  },
  {
    files: ["**/*.{ts,tsx}"],
    languageOptions: { parser },
    plugins: { "@typescript-eslint": typescript, "react-hooks": hooks, "@next/next": next },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
      "@next/next/no-img-element": "warn",
      "@typescript-eslint/no-unused-vars": ["warn", { args: "none", caughtErrors: "none",
        ignoreRestSiblings: true, varsIgnorePattern: "^_" }],
      "@typescript-eslint/no-import-type-side-effects": "warn",
      "@typescript-eslint/no-duplicate-enum-values": "error",
    },
  },
];
