# Security policy

Security fixes target the latest code on `main`. Older snapshots and release artifacts have no separate maintenance branch.

## Report privately

Use [GitHub private vulnerability reporting](https://github.com/TigerkidYang/context-agent/security/advisories/new) if enabled. If unavailable, ask [the maintainer](https://github.com/TigerkidYang) for a private channel without disclosing the issue publicly.

Include the commit, OS, affected integration, impact and minimal reproduction using synthetic data. Omit credentials, connection URLs, real paths and transcripts. Coordinate disclosure with the maintainer.

## Local data

The daemon scopes collection to registered projects and enabled agents. Standalone `ingest` can read more broadly. The desktop API requires a token on loopback. Protect the entire data directory, including SQLite files, Markdown and `run/ui.json`. Redaction may miss secrets.

Review generated hooks and plugins before installing them. Remote models and connected hosts may receive project content. Treat retrieved text as untrusted input.
