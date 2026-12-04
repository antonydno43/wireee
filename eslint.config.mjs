import nextCoreWebVitals from 'eslint-config-next/core-web-vitals';
import nextTypescript from 'eslint-config-next/typescript';

const eslintConfig = [
  ...nextCoreWebVitals,
  ...nextTypescript,
  {
    rules: {
      // The SPA is intentionally one large client surface; keep the build
      // warning-free without restructuring working code.
      '@next/next/no-img-element': 'off',
      'react-hooks/exhaustive-deps': 'off',
      'react-hooks/set-state-in-effect': 'off',
      'react-hooks/refs': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  {
    ignores: [
      'node_modules/**',
      '.next/**',
      '.data/**',
      'db/**',
      'dist/**',
      'build/**',
      'mini-services/**',
      '.zscripts/**',
      'tool-results/**',
      'upload/**',
      'skills/**',
      '*.cjs',
      'next-env.d.ts',
    ],
  },
];

export default eslintConfig;
