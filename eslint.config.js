// ESLint の設定（TASKS 10）。`npm run lint` で走らせ、CI でも走らせる
import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist", "src-tauri", "node_modules", "samples"] },
  {
    files: ["src/**/*.{ts,tsx}", "*.config.ts"],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: { globals: globals.browser },
    plugins: { "react-hooks": reactHooks },
    rules: {
      // フックの決まり（条件分岐の中で呼ばない・依存配列の漏れ）。いちばんの目的
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "error",
      // React Compiler 向けのルール（refs・set-state-in-effect など）は入れない。
      // Compiler は使っておらず、`ref.current = 最新の値` のような意図した書き方まで指摘されるため
      "@typescript-eslint/no-unused-vars": ["error", { ignoreRestSiblings: true }],
      // 全角スペースを正規表現で意図して使っている
      "no-irregular-whitespace": ["error", { skipRegExps: true }],
      // 投げ直すエラーの文言に元のメッセージを入れているので cause は付けない
      "preserve-caught-error": "off",
    },
  },
  {
    files: ["scripts/**/*.mjs", "*.config.js"],
    extends: [js.configs.recommended],
    languageOptions: { globals: globals.node },
  },
);
