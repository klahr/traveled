import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

// Deliberately narrow: only the React Hooks correctness rules, not a style
// config. Those rules catch a class of bug that neither tsc nor the test suite
// can see — a hook called conditionally or after an early return changes the
// hook count between renders, which React rejects at runtime with a blank screen
// and a minified error code.
//
// This was not hypothetical: CompareView had its `compare` useMemo below the
// loading/error early returns, so the head-to-head view threw React #310 and
// never rendered for anyone. `rules-of-hooks` flags exactly that, at lint time.
export default [
  {
    files: ["src/**/*.{ts,tsx}"],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { ecmaFeatures: { jsx: true }, sourceType: "module" },
    },
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      // Advisory only: a stale closure in a dependency array is a real bug
      // source, but the existing effects have deliberate omissions, so this
      // reports without failing the build.
      "react-hooks/exhaustive-deps": "warn",
    },
  },
];
