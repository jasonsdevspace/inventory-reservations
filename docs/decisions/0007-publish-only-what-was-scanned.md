# 7. Publish only the image that was scanned

**Status:** accepted

**Note, 2026-12-20.** The consequences below say the lint tooling carries a moderate finding in
minimatch. It no longer does, and `npm audit` reports nothing in either lockfile. A moderate finding
still does not fail the build.

## Context

The service ships as a container image, and the image is the thing an operator runs. Its contents
come from three places this repository does not write: the base images it is built on, the npm
packages in the lockfile, and the operating system packages inside the base images. Any of them
can carry a known vulnerability, and any of them can change without a line changing here, because
a tag such as `node:24-bookworm-slim` names whatever was pushed under it most recently.

Three questions follow. Which bytes does a build start from? Which findings stop a release, and
which are accepted, by whom and for how long? And is the image that was checked the image that
ships?

## Options

**A. Tags and a periodic audit.** Build from tags, run `npm audit` now and then, and fix what it
reports. Simple, and common. A build on Monday and a build on Tuesday can differ with nothing in
the repository recording why, and nothing stops a release between audits.

**B. Pin, scan in CI, and fail on everything.** Pin each base image by digest and fail the build on
any finding at all. Strict, and unworkable. A finding with no fix yet would block every merge until
an upstream release arrived, and the only way through would be to switch the scan off.

**C. Pin, scan in CI, fail on what can be fixed, and publish the scanned bytes.** Pin by digest,
fail on a high or critical finding that has a fix, list the rest without failing, accept a finding
only with a reason, a package and an expiry, and publish the exact image that was scanned.

## Decision

Option C.

**The bytes are pinned.** Each base image is named by digest, with its tag beside it for the
reader. Dependabot proposes a new digest as a pull request, which CI builds and scans like any
other change, so a base image moves only by review.

**A finding stops the build when someone can act on it.** A high or critical finding with a fix
available fails the scan job, in the image or in either lockfile, dev dependencies included since
they run on every laptop and in CI. A finding with no fix yet is listed in its own step and does
not fail, because the fix is an upstream release, which Dependabot brings.

**An acceptance is narrow, explained and temporary.** The only way past a failing finding is an
entry in `.trivyignore.yaml`: one advisory, scoped to the one package its reason covers, with the
reason and a date. Trivy stops honoring it on that date. A check in CI warns thirty days ahead and
fails on an entry that no longer matches anything in its package, so the pull request that brings
the fix also removes the excuse. The same check runs weekly on a schedule against the published
image, where a warning fails the run, so a week with no pushes still hears about a date coming up.

**What ships is what was scanned.** On main the image is pushed once, by digest and untagged, with a
bill of materials and build provenance attached, and that pushed image is the one scanned.
BuildKit's provenance is unsigned, so a job of its own adds a provenance GitHub writes and signs
through Sigstore with the workflow's own identity, so no key is kept, and pushes it to the registry
beside the image as well as to GitHub's store of attestations, which `gh attestation verify` reads,
or the registry's copy with `--bundle-from-oci`. That job runs only GitHub's own actions, so the
identity that signs never reaches Docker's actions. A publish job tags that digest only after the
tests, the demo, the signing and the scan have all passed.

**The scans run where nothing can be written.** The image job holds the token that pushes, so it
runs only GitHub's own actions and Docker's build actions. The scans run in a job of their own that
can only read packages, which reads the pushed image by its digest on main, and on a pull request,
where nothing is pushed, the image the build wrote to a file. Any step of any job can write the
Actions cache, so the image that ships on main is built from its pinned base images with nothing
read from that cache. A compromised scanner can read an image, and cannot change the one that ships,
in the registry or through the cache. A release scans the same digest again against the day's
vulnerability data, gives it the version as a further tag in a job that can write packages alone,
and attaches the same bill of materials to the release on GitHub in a job that can write the
repository alone, so no job holds both. Nothing is rebuilt along the way.

## Consequences

- The first scan found OpenSSL advisories in Debian's `libssl3` in the distroless runtime. Nothing
  in the image loads that library, because Node links its own OpenSSL, so they are accepted with
  that reason, scoped to `libssl3`, until the next distroless rebuild ships the fix. That rebuild
  never came, because distroless had stopped building its Debian 12 Node images. The runtime moved
  to Debian 13 in December 2026, which carries the fixes, and every acceptance was removed.
- Trivy does not see Node in the runtime image, which is a binary rather than a package. The Debian
  12 image had kept a Node from February 2026 through several security releases, and nothing here
  reported it. Grype identifies the binary by its version, so since December 2026 it scans the image
  published as `main` and the latest released version every week, and fails on a high or critical
  finding in Node. It leaves Debian's packages and the npm ones to Trivy, and runs weekly rather
  than in CI, so an advisory published overnight never blocks a merge. A released version is never
  rebuilt, so its failure lasts until the next release.
- Nothing reports that a base image is no longer built. An old Node is the sign of it, and the
  Dockerfile says how to move.
- Every acceptance has a deadline someone has to meet. That is the point, and it is also work: an
  entry that lapses fails CI on main and stops publishing until it is fixed or reviewed.
- A pull request that bumps a base image can fail because it fixed something, when an acceptance
  stops matching. The message names the entry to remove.
- Moderate findings do not fail the build. The lint tooling carries one, in minimatch, whose fix
  is a major version ESLint does not support. The demo's Lighthouse tooling carried another, in
  glob, lifted to its fixed version by an override.
- An untagged image exists in the registry for every commit pushed to main, including any that
  failed a check. Only a tag says an image passed, which is why the release looks for the commit's
  tag rather than its digest.
- The release never rebuilds, so it cannot release a commit the deploy workflow did not publish. A
  tag on a commit that was never the tip of a push to main is refused with that reason.

## How it is tested

- The image and scan jobs run on every pull request, so the pinning, both scans and the acceptance
  check run before any merge.
- `scripts/workflows.test.ts` fails on a third-party action in any CI job that can write, other than
  Docker's actions to set up the builder, sign in and build, and on any action but GitHub's own in a
  release job that can write. It also finds the signing job alone holding the identity that signs,
  running only GitHub's own actions and attesting the pushed digest with its provenance kept in the
  registry, and the version tag and the release on GitHub written by jobs that hold one write each.
- The acceptance check has unit tests for each verdict: still matching, matching nothing, matching
  only another package, near its date, past it, an unreadable date and none.
- The acceptance file was checked against a real scan in both directions: scoped to `libssl3` it
  passes, and scoped to another package the same findings fail.
- The first release, 0.5.0, ran the release workflow end to end and tagged the digest CI had
  published for its commit.
