#!/usr/bin/env bash
# Says whether the commit this run is for is the head of main now. The head is read through the API
# as the step runs, so a job run again reads it afresh rather than keeping the answer an earlier job
# gave. It writes head=true or head=false to the step's outputs. Given --fail, a commit that is no
# longer the head fails the step instead, for a job that would otherwise record a deployment that
# did nothing.
set -euo pipefail

head=$(gh api "repos/$GITHUB_REPOSITORY/commits/main" -q .sha)
if [ "$head" = "$GITHUB_SHA" ]; then
    echo "head=true" >> "$GITHUB_OUTPUT"
elif [ "${1:-}" = "--fail" ]; then
    echo "::error::A newer commit, $head, is on main, so this run of $GITHUB_SHA deploys nothing."
    exit 1
else
    echo "head=false" >> "$GITHUB_OUTPUT"
    echo "::notice::A newer commit, $head, is on main, so $GITHUB_SHA is left out."
fi
