# Security hardening and scan review

Review security against the exact source commit and image digest you run.
Results for the default branch can refer to an older released build.
Code-quality counts are separate from security findings, and a passing
functional test suite is not a security review.

## Dependency and build controls

Runtime dependencies are pinned. `urllib3` must be at least 2.8.0 for
[CVE-2026-97687](https://github.com/urllib3/urllib3/security/advisories/GHSA-8988-9cw3-xx77),
[CVE-2026-97688](https://github.com/urllib3/urllib3/security/advisories/GHSA-gh4c-6fx4-qh6g),
and [CVE-2026-97689](https://github.com/urllib3/urllib3/security/advisories/GHSA-vxq7-64xx-v4gw).
Check the installed image version as well as `requirements.txt`. Static and
runtime reports can describe the same advisory and must not be added as unique
vulnerabilities. Every GitHub Action in the repository workflows is pinned to a
full commit SHA, with the upstream release series recorded beside each pin.
Workflows run with read-only repository access by default. Package-write
permission is granted only where images or registry tags are published: the
image-publishing job of `ci.yml`, and the `promote-stage.yml` and `release.yml`
workflows, which also need repository write access for tags and releases.

Both container images default to a non-root UID and include an HTTP healthcheck.
Existing volume ownership and deployment-level user/capability overrides must
also be checked; changing Dockerfile defaults does not change those overrides.
See [deployment and ownership migration](deployment.md).

## Error messages and email links

The browser displays bounded, credential-redacted API client-error messages or
fixed recovery guidance. Unexpected exceptions and HTTP 500 diagnostic messages
are not displayed. Resource-list failures identify the affected resource using a
stable error code without returning internal exception text. API status, path,
code and reference remain available as structured diagnostics.

Email provider links are checked in both the backend and browser. Only HTTPS
URLs without embedded credentials are accepted; invalid links have no action.
Links open with `noopener noreferrer`.

## Context-specific scan results

`src/storage/mfa.py` deliberately uses HMAC-SHA1 for the
[RFC 6238 TOTP protocol](https://www.rfc-editor.org/rfc/rfc6238.html).
It is not password hashing or unkeyed SHA1. Changing it would invalidate enrolled
authenticator configurations. The single weak-hash scanner finding there is
annotated in the code with that rationale, and the code is covered by the RFC
test vectors. Recovery
codes use SHA256 and remain independent one-time credentials. No broad SAST
ruleset is disabled.

SMTP protocol tests generate an ephemeral certificate and private key in pytest's
temporary directory, trust that certificate explicitly, and verify its hostname.
No private TLS fixture key is committed or included in either image.

NFS/SMB shares must be mounted by the Docker host and bound into the container.
Nowlert never mounts or unmounts shares and requires no NAS passwords or Linux
mount capabilities. Remote targets verify the mounted filesystem before use;
a missing NAS mount must never redirect backups onto local disk. See the
[host-mount migration guide](deployment.md#host-mounted-nas-backups).

External backup listing checks manifest metadata, supported schema bounds, file
names, types and sizes without hashing archive contents or opening SQLite over
the share. A listed archive is not proof of content integrity. Restore verifies
all file digests and database integrity on the staged local copy before changing
live state; local listing, backup creation and mirroring retain full checks.

## Reviewing a version

Keep the source commit, image digest, scan timestamps and the decision on each
finding together. Check SMTP TLS, authentication and MFA, validation messages,
email links, backups, and startup on migrated volumes. Do not treat a version as
security-cleared while dependency findings, unreviewed code alerts or deployment
privilege decisions remain open.
