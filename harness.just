set minimum-version := '1.58.0'
set default-list := true

[unix]
set shell := ['sh', '-cu']

[windows]
set shell := ['pwsh', '-NoLogo', '-NoProfile', '-Command', "& { Invoke-Expression ($args -join ' '); exit $LASTEXITCODE }"]

# Validate harness customization and tracking contracts
[group('harness')]
validate:
  @node harness-scripts/harness.mjs validate

# Apply the validator's safe repair subset
[group('mutating')]
validate-fix:
  @node harness-scripts/harness.mjs validate --fix

# Validate with brownfield checks downgraded to warnings
[group('harness')]
validate-baseline:
  @node harness-scripts/harness.mjs validate --baseline

# Emit repair directives without applying fixes
[group('harness')]
heal:
  @node harness-scripts/harness.mjs heal

# Apply safe fixes before reporting remaining directives
[group('mutating')]
heal-fix:
  @node harness-scripts/harness.mjs heal --fix

# Show the read-only independent tracking history
[group('harness')]
history:
  @node harness-scripts/harness.mjs tracking history --all --format markdown

# Check tools declared in harness/doctor.yml
[group('harness')]
doctor:
  @node harness-scripts/harness.mjs doctor

# Preview manifest-derived doctor entries
[group('harness')]
doctor-scan:
  @node harness-scripts/harness.mjs doctor --scan

# Append missing manifest-derived doctor entries
[group('mutating')]
doctor-write:
  @node harness-scripts/harness.mjs doctor --scan --write

# Report current guard state
[group('harness')]
guard:
  @node harness-scripts/harness.mjs guard

# Print the session-start banner
[group('session')]
session-start:
  @node harness-scripts/harness.mjs session-start

# Emit session-start context for an agent adapter
[group('session')]
session-start-context:
  @node harness-scripts/harness.mjs session-start --emit=additional-context

# Print the session-end checklist
[group('session')]
session-end:
  @node harness-scripts/harness.mjs session-end

# Emit session-end context for an agent adapter
[group('session')]
session-end-context:
  @node harness-scripts/harness.mjs session-end --emit=additional-context

# Summarize recurring backpressure incidents
[group('session')]
backpressure-stats:
  @node harness-scripts/harness.mjs backpressure-stats