const globals = require("globals");

module.exports = [
  {
    ignores: ["vendor/**", "raw/**", "node_modules/**", "test/**"],
  },
  {
    files: ["src/**/*.js"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "script",
      globals: {
        ...globals.browser,
        chrome: "readonly",
      },
    },
    rules: {
      "no-unused-vars": [
        "warn",
        { argsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" },
      ],
      "no-undef": "error",
    },
  },
  {
    files: ["src/background/**/*.js"],
    languageOptions: {
      globals: {
        ...globals.serviceworker,
      },
    },
  },
  {
    // Vendored libraries + shared/convert.js are loaded as classic scripts in
    // the offscreen document, so these are real globals there.
    files: ["src/offscreen/**/*.js", "src/shared/**/*.js"],
    languageOptions: {
      globals: {
        JSZip: "readonly",
        pdfMake: "readonly",
        XCONVERT: "readonly",
      },
    },
  },
];
