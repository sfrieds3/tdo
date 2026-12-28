/**
 * Shell completion scripts for tdo. Kept dependency-free and self-contained:
 * each script only calls the tdo binary it is completing.
 */

export const COMPLETION_SHELLS = ["zsh", "bash", "fish"] as const;
export type CompletionShell = (typeof COMPLETION_SHELLS)[number];

/** Public subcommands and short, shell-safe summaries; keep in step with the CLI help. */
const COMMANDS = {
  add: "Add a backlog item",
  ls: "List backlog items",
  show: "Show item details",
  log: "Show item history",
  edit: "Edit an item",
  start: "Mark items as in progress",
  done: "Mark items as done",
  drop: "Drop items without completing them",
  reopen: "Reopen closed items",
  note: "Add a note to an item",
  merge: "Fold duplicate items into a keeper",
  rm: "Move an item to the trash",
  trash: "List trashed items",
  restore: "Restore an item from the trash",
  mv: "Move an item to another project",
  prune: "Archive old closed items",
  push: "File items as GitHub issues",
  sync: "Sync items with GitHub",
  tracker: "Manage issue tracker approval",
  pick: "Pick item refs with fzf",
  work: "Open an item in a Rex worktree tab",
  count: "Summarize open items",
  tags: "List or rename tags",
  projects: "List projects and active item counts",
  project: "Show the current project key",
  paths: "Show database and config paths",
  skill: "Install the agent skill",
  db: "Configure or check the database",
  migrate: "Upgrade an older database",
  export: "Export items as JSON or Markdown",
  import: "Import items from JSON or Markdown",
  browse: "Browse and act on items interactively",
  completion: "Print a shell completion script",
  help: "Show command help",
};

/** Commands whose arguments are item refs, so completions can offer ids and tags. */
const ITEM_COMMANDS = ["show", "edit", "start", "done", "drop", "reopen", "note", "rm", "push"];
/** Commands where a tag is a useful argument. */
const TAG_COMMANDS = ["ls", "tags", "add", "edit"];

const ZSH = `#compdef tdo
# tdo shell completion for zsh.
#
# Install for the current session:
#   source <(tdo completion zsh)
# Or save it on your fpath as _tdo (after compinit):
#   tdo completion zsh > "\${fpath[1]}/_tdo"

_tdo_flags=(--db --project -C --json --no-sync --no-float --all -a --help -h --version -v)
_tdo_item_commands=(${ITEM_COMMANDS.join(" ")})
_tdo_tag_commands=(${TAG_COMMANDS.join(" ")})

# Run tdo with a short timeout when one is available; print nothing on failure.
_tdo_query() {
  local output
  if (( $+commands[timeout] )); then
    output=$(command timeout 2 tdo "$@" 2>/dev/null)
  elif (( $+commands[gtimeout] )); then
    output=$(command gtimeout 2 tdo "$@" 2>/dev/null)
  else
    output=$(command tdo "$@" 2>/dev/null)
  fi
  (( $? == 0 )) || return 0
  print -r -- "$output"
}

_tdo_items() {
  _tdo_query ls --json | sed -n 's/.*"id": \\([0-9][0-9]*\\).*/\\1/p'
}

_tdo_tags() {
  _tdo_query tags | sed -n 's/^[[:space:]]*[0-9][0-9]*[[:space:]]*#//p'
}

_tdo() {
  local cur="\${words[CURRENT]}"
  local command="\${words[2]}"
  if (( CURRENT == 2 )); then
    if [[ $cur == -* ]]; then
      compadd -- "\${_tdo_flags[@]}"
    else
      local -a subcommands=(${Object.entries(COMMANDS).map(([name, summary]) => `'${name}:${summary}'`).join("\n                            ")})
      _describe -t commands 'tdo command' subcommands
    fi
    return
  fi
  if [[ $cur == -* ]]; then
    compadd -- "\${_tdo_flags[@]}"
    return
  fi
  local -a candidates
  if (( \${_tdo_item_commands[(Ie)$command]} )); then
    candidates=(\$(_tdo_items) \$(_tdo_tags))
  elif (( \${_tdo_tag_commands[(Ie)$command]} )); then
    candidates=(\$(_tdo_tags))
  fi
  (( \${#candidates} )) && compadd -- "\${candidates[@]}"
}

if [[ \${funcstack[1]} == _tdo ]]; then
  _tdo "$@"
elif (( $+functions[compdef] )); then
  compdef _tdo tdo
fi
`;

const BASH = `# tdo shell completion for bash.
#
# Install for the current session:
#   source <(tdo completion bash)
# Or save it where bash-completion looks:
#   tdo completion bash > ~/.local/share/bash-completion/completions/tdo

_tdo_commands="${Object.keys(COMMANDS).join(" ")}"
_tdo_flags="--db --project -C --json --no-sync --no-float --all -a --help -h --version -v"

# Run tdo with a short timeout when one is available; print nothing on failure.
_tdo_query() {
  local output
  if command -v timeout >/dev/null 2>&1; then
    output=$(command timeout 2 tdo "$@" 2>/dev/null)
  elif command -v gtimeout >/dev/null 2>&1; then
    output=$(command gtimeout 2 tdo "$@" 2>/dev/null)
  else
    output=$(command tdo "$@" 2>/dev/null)
  fi || return 0
  printf '%s\\n' "$output"
}

_tdo_items() {
  _tdo_query ls --json | sed -n 's/.*"id": \\([0-9][0-9]*\\).*/\\1/p'
}

_tdo_tags() {
  _tdo_query tags | sed -n 's/^[[:space:]]*[0-9][0-9]*[[:space:]]*#//p'
}

_tdo() {
  local cur="\${COMP_WORDS[COMP_CWORD]}"
  local command="\${COMP_WORDS[1]}"
  COMPREPLY=()
  if (( COMP_CWORD == 1 )); then
    COMPREPLY=( $(compgen -W "$_tdo_commands $_tdo_flags" -- "$cur") )
    return 0
  fi
  if [[ $cur == -* ]]; then
    COMPREPLY=( $(compgen -W "$_tdo_flags" -- "$cur") )
    return 0
  fi
  case "$command" in
    ${ITEM_COMMANDS.join("|")})
      COMPREPLY=( $(compgen -W "$(_tdo_items) $(_tdo_tags)" -- "$cur") )
      ;;
    ${TAG_COMMANDS.join("|")})
      COMPREPLY=( $(compgen -W "$(_tdo_tags)" -- "$cur") )
      ;;
  esac
  return 0
}

complete -F _tdo tdo
`;

const FISH = `# tdo shell completion for fish.
#
# Install for all sessions:
#   tdo completion fish > ~/.config/fish/completions/tdo.fish
# Or for the current session:
#   tdo completion fish | source

# Run tdo with a short timeout when one is available; print nothing on failure.
function __tdo_query
    if command -sq timeout
        command timeout 2 tdo $argv 2>/dev/null
    else if command -sq gtimeout
        command gtimeout 2 tdo $argv 2>/dev/null
    else
        command tdo $argv 2>/dev/null
    end
end

function __tdo_items
    set -l json (__tdo_query ls --json)
    or return
    for line in $json
        string match -qr '"id": [0-9]+' -- $line; or continue
        string replace -r '.*"id": ([0-9]+).*' '$1' -- $line
    end
end

function __tdo_tags
    set -l out (__tdo_query tags)
    or return
    for line in $out
        string match -qr '^[[:space:]]*[0-9]+[[:space:]]+#' -- $line; or continue
        string replace -r '^[[:space:]]*[0-9]+[[:space:]]+#(.*)$' '$1' -- $line
    end
end

complete -c tdo -f
${Object.entries(COMMANDS).map(([name, summary]) => `complete -c tdo -n '__fish_use_subcommand' -a '${name}' -d '${summary}'`).join("\n")}
complete -c tdo -s h -l help -d 'Show help'
complete -c tdo -s v -l version -d 'Show the version'
complete -c tdo -l db -r -d 'Database target'
complete -c tdo -l project -r -d 'Project key'
complete -c tdo -s C -r -d 'Resolve the project from this directory'
complete -c tdo -l json -d 'Machine-readable output'
complete -c tdo -l no-sync -d 'Do not contact GitHub'
complete -c tdo -l no-float -d 'Keep the browser inline'
complete -c tdo -s a -l all -d 'Across all projects'
complete -c tdo -n '__fish_seen_subcommand_from ${ITEM_COMMANDS.join(" ")}' -a '(__tdo_items)'
complete -c tdo -n '__fish_seen_subcommand_from ${ITEM_COMMANDS.join(" ")} ${TAG_COMMANDS.join(" ")}' -a '(__tdo_tags)'
`;

const SCRIPTS: Record<CompletionShell, string> = { zsh: ZSH, bash: BASH, fish: FISH };

const HINTS: Record<CompletionShell, string> = {
  zsh: "install: source <(tdo completion zsh)  ·  or save it as _tdo on your fpath",
  bash: "install: source <(tdo completion bash)  ·  or save it to ~/.local/share/bash-completion/completions/tdo",
  fish: "install: tdo completion fish > ~/.config/fish/completions/tdo.fish",
};

export function isCompletionShell(value: string): value is CompletionShell {
  return (COMPLETION_SHELLS as readonly string[]).includes(value);
}

/** The completion script for a shell, or undefined when the shell is unsupported. */
export function completionScript(shell: string): string | undefined {
  return isCompletionShell(shell) ? SCRIPTS[shell] : undefined;
}

/** A one-line installation hint, printed to stderr so it never pollutes the script on stdout. */
export function completionHint(shell: CompletionShell): string {
  return HINTS[shell];
}
