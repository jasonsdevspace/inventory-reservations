# Build the application in a full Node image, then ship only what runs.
#
# The runtime stage is distroless: no shell, no package manager, no busybox.
# There is nothing in the image to pivot to if the process is compromised, and
# the attack surface is the Node runtime and this application rather than a
# general purpose Linux userland.

# Built on Debian 13, the release the distroless runtime is based on. Alpine
# uses musl rather than glibc, and a native dependency compiled against one
# fails to load against the other. Nothing here is native today, which is why
# the mismatch worked, and why it would have broken the day something was.
#
# Each base image is pinned by digest, so the bytes the build runs on are the
# bytes that were reviewed, and a tag that moves under a release cannot change
# what ships. The tag stays beside the digest for the reader. Dependabot
# refreshes the digests weekly, as a pull request that CI builds and scans
# before anyone merges it.
#
# Distroless names the Debian release in the image, and its support policy ends a Node image three
# months after Debian's next release. The tag stays up with nothing new under it, so Dependabot has
# nothing to propose, and the Node inside it stops getting fixes, which the weekly Grype scan
# reports. Moving to the next Debian release is done by hand, in all three stages at once.
FROM node:24-trixie-slim@sha256:dba4ec110a0d6a2f5c030319586a231e634325e344b80577e25f9cbf303aa6f7 AS build
WORKDIR /app
# The repository's .npmrc comes in with the package files, so npm in the image runs no install
# script and fetches no git or URL dependency, as it does in the checkout.
COPY .npmrc package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

# Production dependencies only, resolved separately so the dev toolchain never
# reaches the final image.
FROM node:24-trixie-slim@sha256:dba4ec110a0d6a2f5c030319586a231e634325e344b80577e25f9cbf303aa6f7 AS dependencies
WORKDIR /app
COPY .npmrc package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

FROM gcr.io/distroless/nodejs24-debian13:latest@sha256:51e7a46572a894c9c7be64145d557fc3f9ae167d52b86aa9dcf8daea99d06e55 AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY --from=dependencies /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# Declares the compiled output as ES modules. Without it Node has to detect the
# module type from syntax on every load rather than being told.
COPY package.json ./

# Distroless provides this unprivileged user. Running as root in a container
# that needs no privileges is a habit worth not having.
USER nonroot
EXPOSE 8080

# The distroless entrypoint is already node, so this is the script to run.
CMD ["dist/http/main.js"]
