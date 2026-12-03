#!/usr/bin/env bash
# Only the protected publisher branch calls this check. Standard output is
# empty for a superseded run, or contains the single approved source SHA.
set -Eeuo pipefail

[[ "$VALIDATION_RUN_ID" =~ ^[1-9][0-9]*$ && "$VALIDATION_ATTEMPT" =~ ^[1-9][0-9]*$ ]]
api="repos/$GITHUB_REPOSITORY"
workflow=$(gh api "$api/actions/workflows/deploy.yml" --jq .id)
attempt="$api/actions/runs/$VALIDATION_RUN_ID/attempts/$VALIDATION_ATTEMPT"
run=$(gh api "$attempt")
sha=$(jq -er --arg repo "$GITHUB_REPOSITORY" --argjson workflow "$workflow" '
  select(.workflow_id == $workflow and .path == ".github/workflows/deploy.yml"
    and .head_branch == "main" and .head_repository.full_name == $repo
    and (.event == "push" or .event == "workflow_dispatch"))
  | .head_sha | select(test("^[a-f0-9]{40}$"))
' <<< "$run")

main=$(gh api "$api/git/ref/heads/main" --jq .object.sha)
[[ "$sha" == "$main" ]] || exit 0

# Trust the definitions reviewed on the protected branch, even though the
# owner can push application and workflow changes directly to main.
candidate=$(gh api "$api/contents/.github/workflows?ref=$sha")
expected=$(gh api "$api/contents/.github/workflows?ref=$GITHUB_SHA")
for path in deploy.yml validate.yml publish-vps-release.yml; do
  workflow_blob=$(jq -er --arg path "$path" '.[] | select(.name == $path) | .sha' <<< "$candidate")
  trusted_blob=$(jq -er --arg path "$path" '.[] | select(.name == $path) | .sha' <<< "$expected")
  [[ "$workflow_blob" == "$trusted_blob" ]] ||
    { echo "Main changed the protected workflow definition: $path" >&2; exit 1; }
done

jobs=$(gh api "$attempt/jobs?per_page=100")
jq -e --arg sha "$sha" '
  [.jobs[] | select(.name == "validate / validate" and .head_sha == $sha
    and .status == "completed" and .conclusion == "success")] | length == 1
' <<< "$jobs" >/dev/null
printf '%s\n' "$sha"
