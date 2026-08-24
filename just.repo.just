[group('repository')]
lint:
  @npm run lint

[group('repository')]
test:
  @npm test

[group('repository')]
test-installer:
  @npm run test:installer

[group('repository')]
pack-check:
  @npm run pack:check

[group('repository')]
version-docs-check:
  @npm run version:docs:check

[group('repository')]
check: lint test validate doctor