#!/usr/bin/env bash
# Fails when generated translations changed without a cause.
#
# Everything under documentation/translations/output/ is written by the
# translation pipeline. A change there is only real when something the
# pipeline reads changed with it: the English source, the corpus, or the
# pipeline itself. Anything else is a hand edit, and the next run throws
# it away.
#
# A translated page that was behind its English page on the base branch
# may catch up on its own, without the English changing again.
#
# Usage, from anywhere in the repository:
#
#   documentation/translations/pipeline/check-output-untouched.sh [base-ref]
#
# Needs git and jq. Compares the working tree against the point where it
# left the base ref (default: origin/main). Untracked files are not seen,
# so stage or commit new files first.
set -euo pipefail

base_ref="${1:-origin/main}"

output_directory="documentation/translations/output/"

# What can legitimately make the output change.
cause_directories=(
  "documentation/content/"
  "documentation/locales/"
  "documentation/translations/corpus/"
  "documentation/translations/pipeline/"
)

cd "$(git rev-parse --show-toplevel)"

if ! merge_base="$(git merge-base "${base_ref}" HEAD)"; then
  echo "Could not find where this branch left '${base_ref}'." >&2
  echo "Is the ref fetched? A shallow clone does not have it." >&2
  exit 2
fi

changed_output=()
has_cause=false

# NUL-separated, so a path with odd characters in it cannot dodge the match.
while IFS= read -r -d '' path; do
  if [[ "${path}" == "${output_directory}"* ]]; then
    changed_output+=("${path}")
    continue
  fi

  for cause_directory in "${cause_directories[@]}"; do
    if [[ "${path}" == "${cause_directory}"* ]]; then
      has_cause=true
    fi
  done
done < <(git diff --name-only --no-renames -z "${merge_base}")

if [[ "${#changed_output[@]}" -eq 0 ]]; then
  echo "No generated translations changed. Nothing to check."
  exit 0
fi

if [[ "${has_cause}" == true ]]; then
  echo "Generated translations changed, together with their source. Fine."
  exit 0
fi

# A translated page may also catch up on its own: its English page changed
# on the base branch after the translation was last made, and this brings
# the translation along. A page whose translation is up to date has nothing
# to catch up on, so a change to it is still a hand edit.
# The locks are JSON. Without jq a catch-up would be taken for a hand edit.
if ! command -v jq >/dev/null; then
  echo "This check needs jq to read the translation locks: https://jqlang.org" >&2
  exit 2
fi

catch_up_pattern="^${output_directory}([^/]+)/content/(.+)\.(md|lock\.json)$"
unexplained_output=()
for path in "${changed_output[@]}"; do
  # A deleted translation is not a catch-up: its readers lose the page.
  if [[ ! -f "${path}" ]] || [[ ! "${path}" =~ ${catch_up_pattern} ]]; then
    unexplained_output+=("${path}")
    continue
  fi

  language="${BASH_REMATCH[1]}"
  page="${BASH_REMATCH[2]}"
  source_path="documentation/content/${page}.md"
  lock_path="${output_directory}${language}/content/${page}.lock.json"
  if [[ ! -f "${source_path}" ]]; then
    unexplained_output+=("${path}")
    continue
  fi

  # Catching up writes the lock file again, with the English it was made
  # from now. A page changed without its lock was not made again.
  lock_changed=false
  for changed in "${changed_output[@]}"; do
    if [[ "${changed}" == "${lock_path}" ]]; then
      lock_changed=true
    fi
  done
  if [[ "${lock_changed}" == false ]]; then
    unexplained_output+=("${path}")
    continue
  fi

  # The lock file holds a fingerprint of the English each section was made
  # from. Making the translation again after the English changed always
  # changes it, also when the wording stays the same. So the last change
  # to the lock file is when the translation was last made.
  source_commit="$(git rev-list -1 "${merge_base}" -- "${source_path}")"
  lock_commit="$(git rev-list -1 "${merge_base}" -- "${lock_path}")"
  if [[ -z "${source_commit}" ]] || [[ -z "${lock_commit}" ]]; then
    unexplained_output+=("${path}")
    continue
  fi

  # A section the pipeline could not translate stays English, with an
  # empty fingerprint in the lock. A page with one is behind too.
  # A lock the base branch does not have, like one deleted there, has
  # nothing to catch up on.
  if ! base_lock="$(git show "${merge_base}:${lock_path}" 2>/dev/null)"; then
    unexplained_output+=("${path}")
    continue
  fi

  # Making the page again writes new fingerprints into its sections. A lock
  # with the same sections as on the base branch was only touched, like a
  # bumped date next to a hand edit.
  base_sections="$(jq --sort-keys --compact-output '.sections' <<<"${base_lock}")"
  current_sections="$(jq --sort-keys --compact-output '.sections' "${lock_path}")"
  if [[ "${base_sections}" == "${current_sections}" ]]; then
    unexplained_output+=("${path}")
    continue
  fi

  if jq --exit-status 'any(.sections[]; .hash == "")' \
    <<<"${base_lock}" >/dev/null; then
    continue
  fi

  # The order of the commits misses one case: a translation made on a branch
  # that was merged after the English changed once more. The lock knows: it has
  # a fingerprint of the English each section was made from. This branch leaves
  # the English alone, so a section made from other English than on the base
  # branch, or not there at all, was behind. Unless the fingerprint was in the
  # lock before: that is an old translation put back. The hash has to be new as
  # well: the pipeline goes by that one, and makes a section with a made up
  # hash again.
  new_fingerprints="$(
    jq --raw-output --argjson base "${base_sections}" \
      '.sections[]
        | select((.source | IN($base[].source) | not) and (.hash | IN($base[].hash) | not))
        | .source' "${lock_path}"
  )"
  put_back=false
  while IFS= read -r fingerprint; do
    if [[ -n "$(git log -1 --format=%H -S"\"source\": \"${fingerprint}\"" \
      "${merge_base}" -- "${lock_path}")" ]]; then
      put_back=true
    fi
  done <<<"${new_fingerprints}"
  if [[ -n "${new_fingerprints}" ]] && [[ "${put_back}" == false ]]; then
    continue
  fi

  if git merge-base --is-ancestor "${source_commit}" "${lock_commit}"; then
    unexplained_output+=("${path}")
  fi
done

if [[ "${#unexplained_output[@]}" -eq 0 ]]; then
  echo "Generated translations caught up with English that changed before. Fine."
  exit 0
fi
changed_output=("${unexplained_output[@]}")

if [[ "${GITHUB_ACTIONS:-}" == "true" ]]; then
  echo "::error title=Machine-translated files were edited by hand::See the log of this step for what to do instead."
fi

{
  echo
  echo "👻 This changes machine-translated files, and nothing they are made from:"
  echo

  for path in "${changed_output[@]}"; do
    # A file name is somebody else's text: keep control characters out of the log.
    echo "  - ${path//[[:cntrl:]]/?}"
  done

  cat <<'MESSAGE'

Thanks for wanting to make a translation better! Sadly, this is not the
way to do it. The files in documentation/translations/output/ are
machine-translated and regenerated whenever the English text changes.
An edit made there is overwritten on the next run, so it cannot be merged.

What does work:

  - Spotted a mistake? Report it, that takes a minute:
    https://github.com/frenck/spook/issues/new?template=translation.yml

  - Want to fix it for good? Change what the translator works from: the
    style guides, glossaries and corrections in
    documentation/translations/corpus/. The pipeline picks those up and
    regenerates the pages.

  - Is the English text itself wrong? Fix it in documentation/content/.

Please take the changes to documentation/translations/output/ out of
this pull request.
MESSAGE
} >&2

exit 1
