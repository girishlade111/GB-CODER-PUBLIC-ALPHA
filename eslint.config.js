import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      'dist',
      'dist-staging',
      '**/dist/**',
      '**/dist-staging/**',
      'apps/marketing/.astro',
      'apps/marketing/dist',
      'apps/marketing/node_modules',
      'server/node_modules',
      'standalone',
      'node_modules',
      '**/node_modules/**',
      '.tmp-*',
      '**/.tmp-*',
      '**/.tmp-*/**',
      'scripts/.tmp-*',
      '.delta',
      '.delta/**',
      '.vercel',
      'reports',
      'diagnostics',
      'supabase/.temp',
      '.perch',
    ],
  },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': [
        'warn',
        { allowConstantExport: true },
      ],
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      'no-empty': ['warn', { allowEmptyCatch: true }],
    },
  }
);
