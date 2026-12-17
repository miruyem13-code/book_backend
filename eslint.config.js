const nodeGlobals = Object.fromEntries(
  [
    'require', 'module', 'exports', '__dirname', '__filename', 'process', 'console', 'Buffer',
    'setTimeout', 'setInterval', 'setImmediate', 'clearTimeout', 'clearInterval',
    'URL', 'URLSearchParams', 'fetch', 'AbortSignal', 'AbortController', 'TextEncoder', 'TextDecoder',
  ].map((name) => [name, 'readonly']),
)

const jestGlobals = Object.fromEntries(
  ['describe', 'test', 'it', 'expect', 'jest', 'beforeAll', 'beforeEach', 'afterAll', 'afterEach'].map(
    (name) => [name, 'readonly'],
  ),
)

module.exports = [
  { ignores: ['node_modules/', 'public/', 'coverage/'] },
  {
    files: ['**/*.js'],
    languageOptions: { ecmaVersion: 'latest', sourceType: 'commonjs', globals: nodeGlobals },
    rules: {
      'no-undef': 'error',
      'no-unused-vars': ['error', { argsIgnorePattern: '^_|^next$', caughtErrors: 'none' }],
      'no-unreachable': 'error',
      'no-dupe-keys': 'error',
    },
  },
  {
    files: ['test/**/*.js'],
    languageOptions: { globals: jestGlobals },
  },
]
