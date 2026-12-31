#!/usr/bin/env bash
# PreToolUse(Bash): no commit, merge, rebase, cherry-pick, revert, am or reset --hard on a
# protected branch, no push to one, no moving one by hand (branch -f, update-ref).
# Work happens on a task branch; the trunk changes only through a PR that a human merges.
# The branch is followed through the command itself: `git switch main && git commit` is judged
# on main, `git switch -c feat/x && git commit` on feat/x. A `cd` or `git -C` into a linked
# worktree is judged on that worktree's branch.
set -uf # -f: command words must never glob-expand here
. "$(dirname "$0")/_lib.sh"
# A session that has left every repository can still commit in this one (`cd <repo> && git commit`).
git rev-parse --git-dir >/dev/null 2>&1 || FACTORY_ROOT="$GUARDED_ROOT"
factory_load_config >/dev/null 2>&1 || exit 0

payload_require cmd tool_input.command
case "$cmd" in *git*) ;; *) exit 0 ;; esac
start="$(payload_get cwd 2>/dev/null)"
start="${start:-$PWD}"
branch="$(git -C "$start" rev-parse --abbrev-ref HEAD 2>/dev/null)" || branch=""
tree="$(git -C "$start" rev-parse --show-toplevel 2>/dev/null)" || tree="(none)"
declare -A tree_branch=() # branch of each work tree as this command leaves it (switch/checkout)
stuck=""    # a protected branch that some tree may still be on, whatever tree_branch says
exported="" # GIT_DIR exported earlier in the command

# A `cd` or `git -C` into another work tree (a linked worktree) is judged on that tree's branch:
# the one this command already switched it to, else the one on disk.
follow_tree() {
  local t
  t="$(git -C "$1" rev-parse --show-toplevel 2>/dev/null)" || return 0
  [ "$t" = "$tree" ] && return 0
  tree_branch["$tree"]="$branch"
  tree="$t"
  if [ -n "${tree_branch["$t"]:-}" ]; then
    branch="${tree_branch["$t"]}"
  else
    branch="$(git -C "$1" rev-parse --abbrev-ref HEAD 2>/dev/null)" || branch=""
  fi
}

is_protected() {
  local b
  for b in $FACTORY_PROTECTED_BRANCHES; do [ "$1" = "$b" ] && return 0; done
  return 1
}

# Exit 0 and set `hit` when the command may be running on a protected branch. Once the parser
# lost track of the directory (CMD_UNSURE), every directory it may run in counts (judge's `dirs`),
# with the branch this command left that tree on (else the one on disk). A git directory named
# by hand (judge's `git_dir`) counts too.
on_protected() {
  local d t b
  hit="$stuck"
  [ -n "$hit" ] && return 0
  if is_protected "$branch"; then hit="$branch"; return 0; fi
  if [ -n "$git_dir" ]; then
    for d in "${dirs[@]}"; do
      b="$(git -C "$d" --git-dir="$git_dir" rev-parse --abbrev-ref HEAD 2>/dev/null)"
      if is_protected "$b"; then hit="$b"; return 0; fi
    done
  fi
  for d in "${dirs[@]}"; do
    t="$(git -C "$d" rev-parse --show-toplevel 2>/dev/null)" || continue
    if [ "$t" = "$tree" ]; then b="$branch"
    elif [ -n "${tree_branch["$t"]:-}" ]; then b="${tree_branch["$t"]}"
    else b="$(git -C "$d" rev-parse --abbrev-ref HEAD 2>/dev/null)" || b=""; fi
    if is_protected "$b"; then hit="$b"; return 0; fi
  done
  return 1
}

# Exit 0 when the command may run in more than one work tree.
several_trees() {
  local d t
  for d in "${dirs[@]}"; do
    t="$(git -C "$d" rev-parse --show-toplevel 2>/dev/null)" || continue
    [ "$t" = "$tree" ] || return 0
  done
  return 1
}

explain() {
  block "Blocked: $1" \
    "" \
    "Protected branches ($FACTORY_PROTECTED_BRANCHES) change only through a PR that a human merges." \
    "Do this instead: git switch -c <type>/<short-slug>, commit there, push that branch, open a draft PR." \
    "Local commits on a protected branch move with: git switch -c <branch> (the commits come along)."
}

judge() {
  local git_dir="$exported" w k
  if [ "${CMD_WORDS[0]:-}" = export ]; then
    for w in "${CMD_WORDS[@]:1}"; do case "$w" in GIT_DIR=*) exported="${w#*=}" ;; esac; done
    return 0
  fi
  [ "${CMD_WORDS[0]:-}" = git ] || return 0
  for w in "${CMD_ASSIGNS[@]}"; do case "$w" in GIT_DIR=*) git_dir="${w#*=}" ;; esac; done
  local -a a=("${CMD_WORDS[@]:1}")
  local -a dirs=("$CMD_CWD") # where it runs: the followed directory, then every other candidate
  [ "$CMD_UNSURE" = 1 ] && dirs+=("${CMD_CWDS[@]}")
  # Global options come before the subcommand: -C <dir> -c <k=v> take a value, the rest do not.
  while [ ${#a[@]} -gt 0 ]; do
    case "${a[0]}" in
      -C)
        for k in "${!dirs[@]}"; do
          case "${a[1]:-.}" in /* | [A-Za-z]:*) dirs[k]="${a[1]}" ;; *) dirs[k]="${dirs[k]}/${a[1]:-.}" ;; esac
        done
        a=("${a[@]:2}") ;;
      --git-dir) git_dir="${a[1]:-}"; a=("${a[@]:2}") ;;
      --git-dir=*) git_dir="${a[0]#--git-dir=}"; a=("${a[@]:1}") ;;
      -c | --work-tree | --namespace) a=("${a[@]:2}") ;;
      -*) a=("${a[@]:1}") ;;
      *) break ;;
    esac
  done
  [ ${#a[@]} -gt 0 ] || return 0
  follow_tree "${dirs[0]}"
  local sub="${a[0]}"
  local -a args=("${a[@]:1}") pos=()
  local after_dashdash=false
  for w in "${args[@]}"; do
    if [ "$after_dashdash" = true ]; then continue; fi
    case "$w" in --) after_dashdash=true ;; -*) ;; *) pos+=("$w") ;; esac
  done

  case "$sub" in
    switch | checkout)
      # Unsure which tree this switches: one on a protected branch may stay there, and a switch to
      # a protected branch may land in any of them.
      if [ "$after_dashdash" = false ] && several_trees; then
        on_protected && stuck="$hit"
        for w in "${pos[@]}"; do is_protected "$w" && stuck="$w"; done
      fi
      for ((k = 0; k < ${#args[@]}; k++)); do
        case "${args[k]}" in
          -c | -C | -b | -B | --create | --force-create | --orphan) branch="${args[k + 1]:-$branch}"; return 0 ;;
          --detach | -d) branch="(detached)"; return 0 ;;
        esac
      done
      # `checkout <tree-ish> -- <paths>` restores files and leaves the branch alone.
      [ "$after_dashdash" = true ] && return 0
      if [ ${#pos[@]} -gt 0 ]; then
        if [ "$sub" = switch ] || git -C "$CMD_CWD" rev-parse --verify -q "refs/heads/${pos[0]}" >/dev/null 2>&1 ||
          is_protected "${pos[0]}"; then
          branch="${pos[0]}"
        fi
      fi ;;
    commit | merge | rebase | cherry-pick | revert | am)
      on_protected && explain "git $sub on protected branch '$hit'." ;;
    reset)
      case " ${args[*]} " in *" --hard "*) on_protected && explain "git reset --hard on protected branch '$hit'." ;; esac ;;
    branch)
      local force=false
      for w in "${args[@]}"; do case "$w" in -f | --force | -D | -d | --delete | -m | -M | --move | -c | -C) force=true ;; esac; done
      if [ "$force" = true ]; then
        for w in "${pos[@]}"; do is_protected "$w" && explain "git branch ${args[*]} rewrites protected branch '$w'."; done
      fi ;;
    update-ref)
      for w in "${pos[@]}"; do is_protected "${w#refs/heads/}" && explain "git update-ref on protected branch '${w#refs/heads/}'."; done ;;
    push)
      local tags_only=false
      for w in "${args[@]}"; do
        case "$w" in
          --all | --mirror) explain "git push $w would push protected branches." ;;
          --tags) tags_only=true ;;
        esac
      done
      # Refspecs after the remote: [+]<src>:<dst>, a bare name, or a glob.
      for w in "${pos[@]:1}"; do
        local dest="${w##*:}"
        dest="${dest#+}"
        dest="${dest#refs/heads/}"
        if [ "$dest" = HEAD ]; then on_protected && dest="$hit" || dest="$branch"; fi
        case "$dest" in *'*'*) explain "git push with a glob refspec ($w) can reach protected branches." ;; esac
        is_protected "$dest" && explain "git push to protected branch '$dest'."
      done
      if [ ${#pos[@]} -le 1 ] && [ "$tags_only" = false ] && on_protected; then
        explain "git push from protected branch '$hit'."
      fi ;;
  esac
  return 0
}

for_each_command judge "$cmd" "$start"
exit 0
