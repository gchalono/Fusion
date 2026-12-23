Add a `transliterate` option to this JavaScript slugify library.

- Type `boolean`, default `true`. The default behaviour must not change.
- With `transliterate: false`, non-ASCII letters are kept as they are instead of being transliterated to ASCII. They are still lowercased unless `lowercase: false` is set. So `slugify('Déjà Vu', {transliterate: false})` gives `'déjà-vu'`, and CJK and Arabic text is preserved.
- With `transliterate: false`, the built-in replacements (such as `&` → `and`) are not applied, but `customReplacements` still are. So `slugify('foo & bar', {transliterate: false})` gives `'foo-bar'`, while adding `customReplacements: [['&', ' and ']]` gives `'foo-and-bar'`.
- The option must work with the other options (`separator`, `lowercase`, …) and with `slugifyWithCounter()`.
- Document the option in the TypeScript definitions and the readme. Add tests.
