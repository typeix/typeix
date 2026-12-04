const tsParser = require("@typescript-eslint/parser");
const tsPlugin = require("@typescript-eslint/eslint-plugin");

module.exports = [
  {
    ignores: ["dist/**", "node_modules/**"]
  },
  {
    files: ["**/*.ts"],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        project: "./tsconfig.json",
        sourceType: "module"
      },
      ecmaVersion: 2020,
      globals: {
        NodeJS: true,
        jest: true,
        jasmine: true
      }
    },
    plugins: {
      "@typescript-eslint": tsPlugin
    },
    rules: {
      "@typescript-eslint/dot-notation": "error",
      "@typescript-eslint/explicit-member-accessibility": [
        "off",
        {
          accessibility: "explicit"
        }
      ],
      "indent": [
        "error",
        2,
        {
          SwitchCase: 1,
          flatTernaryExpressions: false,
          ignoredNodes: [
            "PropertyDefinition[decorators]",
            "ClassProperty[decorators]",
            "PropertyDefinition",
            "ClassProperty",
            "TSUnionType",
            "FunctionExpression[params]:has(Identifier[decorators])"
          ]
        }
      ],
      "@typescript-eslint/member-ordering": "error",
      "@typescript-eslint/naming-convention": [
        "error",
        {
          selector: ["function", "parameter"],
          format: ["camelCase", "PascalCase"],
          leadingUnderscore: "allow",
          trailingUnderscore: "allow"
        },
        {
          selector: ["class", "interface", "enum", "typeAlias", "typeParameter"],
          format: ["PascalCase"],
          leadingUnderscore: "forbid",
          trailingUnderscore: "forbid"
        }
      ],
      "@typescript-eslint/no-empty-function": "error",
      "@typescript-eslint/no-inferrable-types": "error",
      "@typescript-eslint/no-unused-expressions": "error",
      "@typescript-eslint/no-unused-vars": "error",
      "@typescript-eslint/no-use-before-define": "warn",
      "quotes": [
        "error",
        "double",
        {
          avoidEscape: true
        }
      ],
      "semi": [
        "error",
        "always"
      ],
      "array-bracket-spacing": [
        "error",
        "never"
      ],
      "brace-style": [
        "error",
        "1tbs"
      ],
      "comma-dangle": "error",
      "curly": "error",
      "eol-last": "error",
      "eqeqeq": [
        "off",
        "smart"
      ],
      "guard-for-in": "error",
      "max-len": [
        "error",
        {
          code: 140,
          ignoreComments: true,
          ignoreUrls: true,
          ignoreRegExpLiterals: true
        }
      ],
      "no-bitwise": "off",
      "no-caller": "error",
      "no-console": "off",
      "no-debugger": "error",
      "no-empty": "error",
      "no-eval": "error",
      "no-fallthrough": "error",
      "no-new-wrappers": "error",
      "no-redeclare": "error",
      "no-shadow": [
        "error",
        {
          hoist: "all"
        }
      ],
      "no-unused-labels": "error",
      "no-var": "error",
      "radix": "error",
      "spaced-comment": [
        "error",
        "always",
        {
          markers: ["/"]
        }
      ]
    }
  },
  {
    files: ["**/*-spec.ts", "**/*.spec.ts"],
    rules: {
      "@typescript-eslint/no-unused-vars": "off",
      "@typescript-eslint/no-empty-function": "off",
      "max-len": "off",
      "no-shadow": "off"
    }
  }
];
