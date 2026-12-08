# 006 Deployment

Use this guide to install, configure and operate dsh-hll-superagent. It covers accounts, startup checks, upgrades and troubleshooting, building on [001 Domain model](001-domain.md) through [005 Panel](005-panel.md).

## What runs

- **A dedicated DeepSeek Harness profile**, called `superagent` in this guide. Create it from the Web profile template. It loads the bundle and serves its panel on `127.0.0.1`. Keep it separate from the profile you work in: the plugin changes process-wide `PATH` and git settings, and its process needs independent restarts and upgrades.
- **An agent account on the code host.** The agent comments, pushes branches and opens pull requests, or merge requests on GitLab, as this account, through a CLI signed in only as that account: `glab` for a project on a self-hosted GitLab, or the GitHub CLI for a github.com repository. An installation works on one code host, never both.
- **Optional:** a Feishu bot for chat requests.

Plugin configuration holds the state directory and machine limits. Use the panel for everything else: Sources for the repository and accounts, Policy for allowed lists, and Execution for worker directories and commands.

### Permissions and isolation

The bundle defines `dsh-hll-superagent-worker` for Executors and `dsh-hll-superagent-router` for the main Session. They appear in the DeepSeek Harness preset list but are intended only for dsh-hll-superagent. Do not select them for personal Sessions or disable their configuration rows. The application needs them to create and resume its Sessions.

Opening a blank managed Session in the Web UI can select the profile's default preset. dsh-hll-superagent restores its role-specific preset before the first turn.

Both presets run with `danger-full-access` as the operator's OS user and read messages from subscribed Threads. Account wrappers choose the agent's credentials by default; they do not isolate the process. A worker can execute programs by path and read the operator's home directory. For isolation, use a dedicated OS account containing only the agent's credentials. A machine that holds production CLIs, such as ones signed in to production systems, must run dsh-hll-superagent under such a dedicated account: the wrappers and shims choose the agent's CLIs by default, but do not hide the others from a worker, which can run them by absolute path.

## Choose the Sources

An installation works on at most one code host, a self-hosted GitLab or GitHub, and on the Feishu chat Source. This fork is developed and tested against a self-hosted GitLab with Feishu; GitHub remains supported but is optional. Set the Source of each one you use, and leave the others without a value; a Source counts as set once one of its account fields has a value.

| Source | Receives | Replies with | Needs |
| --- | --- | --- | --- |
| GitHub | The agent account's notifications, subscribed Issues and pull requests, and, where switched on, every new Issue, pull request and comment of the repository and the default branch's CI | Comments and review thread replies | A GitHub user with write access to a github.com repository, and `gh` signed in as it |
| GitLab | The agent account's Todos in the project, which it marks done once it has read their Thread, subscribed Issues and merge requests, and, where switched on, every new Issue, merge request and note of the project and the default branch's pipeline | Notes on the Issue or merge request | A GitLab user of its own with the Developer role in the project, and `glab` signed in as it |
| Feishu | The messages of the listed chats and direct messages, with history recovery and polling of subscribed topics | Topic replies | A Feishu bot, and `lark-cli` configured as it |
| Lone | Release success or failure (swim lanes included), Apollo configuration changes, and successful builds of the services it names, read-only through `lone-cli` | Nothing: it has no reply channel | `lone-cli` with access to the Lone platform; no account of this plugin |
| Monitor | Alarms that start firing and alarms that recover, read-only through `monitor-cli` | Nothing: it has no reply channel | `monitor-cli` with access to the alarm platform; no account of this plugin |
| PMIS | A story of the ones listed in the settings, or of the ones the account, and the people it names, take part in, that moved to another status, read-only through `pmis-cli` and, for those stories, PMIS MCP | Nothing: it has no reply channel | `pmis-cli` signed in on the machine, and, for the automatic watch, a `pmis-mcp` server in that machine's Qoder MCP config |

- **One code host.** Set the GitLab Source or the GitHub Source, not both. An installation works on one repository, and a save that leaves both set is refused. On GitLab the GitHub plugin has nothing to do: disable the `dsh-hll-superagent-github` entry of the profile (see Machine configuration), or leave it on and its Source reports that it names no account.
- **The platform Sources.** Lone, Monitor and PMIS need no account of this plugin: their CLI runs with the permissions of the OS account that runs dsh-hll-superagent, and all three are read-only. They are inserted enabled by the bundle's patch and report `sourceOff` until their own switches and targets are configured. PMIS also reads over PMIS MCP when its automatic watch is on: the settings' own address and token, and otherwise the `pmis-mcp` server of that machine's `~/.qoder/mcp.json`, which is why a machine already using PMIS in its editor needs no extra configuration.
- **A chat Source alone.** An installation without a code host works on the clone its prepare command names, for investigations and other work that needs no pull request. It has no code host account, so a report cannot bind a pull request or a merge request, and git has no credential helper of its own: it reaches a remote with the credentials of the OS account that runs dsh-hll-superagent, a `.netrc` entry for HTTPS or an SSH key. Give that account only the access a Ticket needs, and see Permissions and isolation.
- **A chat Source that fails** leaves out only itself while another Source works. When it is the only one, setup stops.

### Platform limits

- **GitLab.** The Source was exercised against GitLab CE 11.7. It uses only `glab api`, over the v4 REST API, and no higher-level command such as `glab mr`, which fails on old instances. The CI result of a merge request is not delivered as a Trigger; the Executor reads it on demand, and only the default branch's pipeline arrives, where switched on.

## Prerequisites

- Node.js 22.19+ or 24+, pnpm, git 2.32+, Python 3.8+ and tmux
- For GitLab, the GitLab CLI (`glab`), of which the host uses only `glab api`; for GitHub, the GitHub CLI (`gh`) 2.48 or later. Source CLI fields must point to `gh`, `glab` or `lark-cli` wrappers; the host relies on their subcommands and output formats.
- A project on a self-hosted GitLab, or a repository on github.com (GitHub Enterprise Server is not supported), one of the two; see Choose the Sources. To create a checkout per Ticket, keep a local clone from which the prepare command can add worktrees. Install `git-lfs` if that repository uses Git LFS.
- A model provider configured for DeepSeek Harness. dsh-hll-superagent uses the profile's default model unless the Eval or Execution settings name another.
- For Feishu: `lark-cli` (tested with 1.0.90) and a Feishu or Lark app with a bot

## Accounts

Create the account of the code host you chose, and, if you use Feishu, its bot. The wrappers below run with the service's `PATH`, which can differ from a login shell's: where in doubt, write absolute paths.

### Agent GitLab account

1. Create a GitLab user for the agent and add it to the project as a Developer or higher, so that it can push branches and open merge requests. The instance must report an email address for it: setup fails without one.
2. Create a personal access token for the account with the `api` scope. That is all the Source needs, and an old GitLab has no narrower scopes to offer.
3. Give it a GitLab CLI that uses only its own credentials:

   ```sh
   mkdir -p ~/.local/bin
   cat > ~/.local/bin/glab-agent <<'EOF'
   #!/bin/sh
   export GITLAB_HOST="https://git.example.com"
   export GLAB_CONFIG_DIR="$HOME/.config/glab-agent"
   exec glab "$@"
   EOF
   chmod +x ~/.local/bin/glab-agent
   glab-agent auth login --hostname git.example.com
   glab-agent api user
   ```

   `GITLAB_HOST` names the instance, with its scheme: write `http://…` for one served without TLS, and pass `--api-protocol http --git-protocol http` to `auth login` then. `GLAB_CONFIG_DIR` keeps the agent's sign-in apart from any other `glab` configuration. Sign in as the agent account with its token; the last command prints its account, whose `username` dsh-hll-superagent reads the same way. The host and the workers use only `glab api`.

   If the machine reaches the network through a proxy that cannot reach an instance on a private address, make `glab` connect directly: put `unset HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy` before the `exec` line. Git reads the same variables from the environment dsh-hll-superagent starts in, so list the instance's host in `NO_PROXY` there.

### Agent GitHub account

1. Create a GitHub user account for the agent and give it write access to the repository. A GitHub App cannot be the agent, because dsh-hll-superagent reads the account's notifications.
2. Give it a GitHub CLI that uses only its own credentials:

   ```sh
   mkdir -p ~/.local/bin
   cat > ~/.local/bin/gh-agent <<'EOF'
   #!/bin/sh
   GH_CONFIG_DIR="$HOME/.config/gh-agent" exec gh "$@"
   EOF
   chmod +x ~/.local/bin/gh-agent
   gh-agent auth login
   gh-agent api user --jq .login
   ```

   Sign in as the agent account; the last command prints its login. dsh-hll-superagent reads the login the same way.

### Feishu bot (optional)

1. Create a self-built app with the bot capability. Grant it the permissions to receive message events, read and send chat messages, and read chat members, then publish the app version.
2. Give the bot its own `lark-cli` configuration, restricted to the bot identity, and a wrapper:

   ```sh
   LARKSUITE_CLI_CONFIG_DIR="$HOME/.lark-cli-dsh-hll-superagent" lark-cli config init --app-id <cli_…> --app-secret-stdin
   LARKSUITE_CLI_CONFIG_DIR="$HOME/.lark-cli-dsh-hll-superagent" lark-cli config strict-mode bot --global
   cat > ~/.local/bin/lark-bot <<'EOF'
   #!/bin/sh
   export LARKSUITE_CLI_CONFIG_DIR="$HOME/.lark-cli-dsh-hll-superagent"
   exec lark-cli "$@"
   EOF
   chmod +x ~/.local/bin/lark-bot
   ```

   The first command reads the app secret from standard input. Use a separate configuration directory: `lark-cli` allows one profile per app id, and your personal configuration may already contain a user login for that app.

   The host refuses a CLI that can act as a user. It reads the app id, Feishu/Lark brand and bot `open_id` from the bot configuration.

   Both configurations share the keychain entry for the app secret. To remove only the bot configuration, delete its directory; do not run `lark-cli config remove`, which would affect the shared secret.

## Install

Run this block once, on a machine that has no `superagent` profile yet:

```sh
npm install -g @deepseek-ai/dsh@0.2.1-rc.3
git clone <this repository> dsh-hll-superagent && cd dsh-hll-superagent
pnpm install && pnpm build
dsh superagent --from-default-profile web --dump-config > /dev/null
dsh plugin --profile superagent add "link:$PWD"
```

The pinned version above is public; other versions must satisfy `engines.dsh` in `package.json`.

The fourth command creates `~/.dsh/profiles/superagent` from the DeepSeek Harness Web template. The fifth installs this bundle. Set `DSH_HOME` to relocate the default `~/.dsh` directory.

Run the profile-creation command only for a new installation. If the profile already exists, that command replaces it and deletes its `cordis.patch.yml`, including machine configuration. Do not use it for upgrades.

## Machine configuration

Copy [examples/profile.cordis.patch.yml](../examples/profile.cordis.patch.yml) to `~/.dsh/profiles/superagent/cordis.patch.yml`, replacing that file, and replace every `<placeholder>`. For Feishu or GitLab, also enable the `dsh-hll-superagent-feishu` or `dsh-hll-superagent-gitlab` entry there; for GitLab, also disable `dsh-hll-superagent-github`. The example file shows each entry. The `webserver` entry sets the panel's port.

| Key | Required | Meaning |
| --- | --- | --- |
| `stateDir` | yes | Absolute path: the database, the lock, the command shims in `worker-bin`, the agent's git configuration and, by default, the Ticket directories in `work`. Back it up before upgrades |
| `promptMaxChars`, `admissionContextMaxPages`, `admissionContextTimeoutMs` | no | The largest saved prompt configuration, and how many Thread pages one assessment reads within what time |

After the first start, edit machine limits in **Settings → Deployment** or the DeepSeek Harness Plugin Manager. Changes apply without restart. `stateDir` cannot be changed there. Invalid values or unknown configuration keys prevent startup; the log identifies the key.

## Start and stop

```sh
scripts/dsh-hll-superagent start
scripts/dsh-hll-superagent status
```

`start` runs `dsh --profile superagent` in tmux session `dsh-hll-superagent`, or `dsh-<profile>` for another profile. It waits up to one minute for the runtime to become ready or report a setup requirement. On a first run it prints the missing setup information. It refuses duplicate instances, including ones started outside this script.

`stop` and `restart` request graceful shutdown and wait up to five minutes for Executors. They never force-kill the process or touch other tmux sessions.

`status` prints process ids, health and setup problems. For a different profile or port, use `--profile` and `--url`, or set `DSH_HLL_SUPERAGENT_PROFILE` and `DSH_HLL_SUPERAGENT_URL`.

`status`, `start` and `restart` exit with one of four codes:

| Code | Meaning |
| --- | --- |
| 0 | The service runs normally |
| 1 | It does not run, runs twice, does not answer, or its runtime reports an error; a restart may fix it |
| 2 | It runs, but a part other than the runtime, such as a Source or a Policy sync (`sync:<source id>`), reports an error; a restart does not fix it |
| 3 | It runs and waits for setup; a restart does not fix it |

A Source that is still starting counts as normal operation. So does a Feishu bot that setup could not check, while another Source works.

`status` returns failed parts and their details under `errors`, and setup requirements under `setup`. The problem of a chat bot that setup could not check shows under `feishu`. `start` and `restart` print those problems as lines; they exit 1 if the service never comes up. Only an intentional `stop` pauses automatic recovery.

Each profile stores logs and control files under `.artifacts/`:

- Startup logs: `dsh-hll-superagent-<profile>-<date>-<time>-<pid>.log`, where the pid belongs to the script. The newest 20 are kept.
- Control files: `control/profiles/<profile>/`, containing the stop marker, lock and process id.

Open the URL printed in the log, then choose **Superagent** in the sidebar.

### Hourly check

Create the hourly check in the DeepSeek Harness profile you normally use, not in `superagent`. It must keep running when the agent service is down. Ask an agent in that profile to create an hourly schedule using this prompt, with the checkout path filled in:

```text
Check dsh-hll-superagent: run `scripts/dsh-hll-superagent --profile superagent status` in <checkout>. Exit 0: do nothing and say nothing. Exit 2: do not restart; tell me each part under `errors` with its detail, unless you already told me about the same ones. Exit 3: do not restart; tell me what `setup` says setup needs, unless you already told me. If it reports manually_stopped: true, leave it stopped. Otherwise (exit 1) run `scripts/dsh-hll-superagent --profile superagent --respect-stop restart`, which exits the same way: 0 means it recovered, so say nothing; 2 and 3 are reported as above; if it exits 1 or fails otherwise, read the newest .artifacts/dsh-hll-superagent-superagent-*.log and the Troubleshooting section of docs/006-deployment.md, fix what you can, and tell me what was wrong and what you did.
```

`--respect-stop` preserves an intentional stop. Only `stop` writes the marker; `start` clears it. `restart` writes no marker, so the check can recover a restart whose shutdown timed out.

## Settings

Setup must succeed before polling or work starts. Overview lists missing requirements and links to their settings. A settings change runs setup again. If you fix something outside the application, such as CLI authentication, choose **Check again**.

1. **Sources.** Set the GitLab project (`namespace/project`, with any subgroups) and agent CLI, for example `/home/me/.local/bin/glab-agent`, or the GitHub repository (`owner/name`) and agent CLI, for example `/home/me/.local/bin/gh-agent`, and leave the other code host empty. Requests normally arrive through the agent account's Todos on GitLab, which GitLab creates when the account is mentioned or assigned, and as its notifications on GitHub. A new Issue or comment mentioning the account arrives on the next poll; adding a mention by editing an existing Issue body or merge request description does not. Post a new comment instead. For Feishu, set the bot CLI, chats, each chat's receive-all or mentions-only mode, and whether to receive direct messages.
2. **Policy.** The two example rules can be edited or removed. Under **On each Source**, add the GitHub accounts, GitLab usernames and Feishu users who may ask for work; until a list has someone, no request can become a Ticket. With Feishu, a chat can be chosen to sync the list from, at startup and on **Sync now**.
3. **Execution.** The directory root and a prepare command. To give each Ticket a checkout of the repository, on GitHub:

   ```sh
   git -C /home/me/src/widgets fetch --no-tags "https://github.com/$DSH_HLL_SUPERAGENT_GITHUB_REPOSITORY.git" "${DSH_HLL_SUPERAGENT_GITHUB_PR_HEAD:-HEAD}:refs/dsh-hll-superagent/$DSH_HLL_SUPERAGENT_TICKET" &&
   git -C /home/me/src/widgets worktree add -b "agent/$DSH_HLL_SUPERAGENT_NAME" "$DSH_HLL_SUPERAGENT_DIR" "refs/dsh-hll-superagent/$DSH_HLL_SUPERAGENT_TICKET"
   ```

   On GitLab, fetch from the clone's own `origin`: the agent's git configuration answers a request for the instance with the agent account and rewrites an SSH address of the instance to its HTTP(S) address, so the fetch does not use your SSH keys.

   ```sh
   git -C /home/me/src/widgets fetch --no-tags origin "${DSH_HLL_SUPERAGENT_GITLAB_MR_HEAD:-HEAD}:refs/dsh-hll-superagent/$DSH_HLL_SUPERAGENT_TICKET" &&
   git -C /home/me/src/widgets worktree add -b "agent/$DSH_HLL_SUPERAGENT_NAME" "$DSH_HLL_SUPERAGENT_DIR" "refs/dsh-hll-superagent/$DSH_HLL_SUPERAGENT_TICKET"
   ```

   With a chat Source alone no repository variable has a value, so the command names the clone itself.

   List personal CLIs, such as one signed in to your own account, as blocked commands. The agent's own `gh`, `glab`, `lark-cli` and `git` need no entry and cannot be blocked.
4. **Prompts.** Set the team sections: the disclosure line, review bots, the commit author and the auto-merge condition.

### Management API

The panel uses a local HTTP API that agents can also call. `SETUP.md` uses it to save settings, and the service script reads `GET state`.

Send requests to `http://127.0.0.1:<port>/hll-superagent/api/` with `x-hll-superagent-request: 1`. The host must be `127.0.0.1:<port>` or `localhost:<port>`. Missing headers or an `Origin` from another site receive 403.

API saves have the panel's permissions. They can change execution environment and setup account fields, unlike saves made through the main Session's tools.

Agents may rely on these routes and fields. The other routes in `src/app/api.ts` serve the panel and change with it.

| Request | Answer |
| --- | --- |
| `GET state` | What every page reads: `setup`, with `problem` and `feishuProblem`, each `null` or a setup problem with `place`, `code`, `values` and `detail`, and `accounts` once setup resolved them, with the code host's `repository` and `agent` when there is one, and `feishu` when set; `health`, an entry per part, below, with `state` (`starting`, `ready`, `paused` or `error`), `detail` and `at`; `load`, the Executor Sessions `running`, the Tickets `queued` and `maxWorkers`; `paused`; and `masterId` |
| `GET settings` | `blocks`: `policy`, `eval` and `executor`, each with its `value` and its `revision`; `sources`: the Source instances, each with `id`, `kind`, `installed`, its block's `value`, `{"enabled": …, "config": {…}}`, and `revision`, its kind's form, the display `labels` of its rows' ids, such as the names of Feishu chats, and its setup `problem` when it has one; `policyVersion`; and `environment`, the execution environment's `root` and `variables` |
| `GET sources` | Each Source's status: `state` (`missing`, `off`, `error`, `setup`, `starting`, `paused` or `ready`), the `health` of its parts, its setup `problem`, the last day's `stats`, the Triggers it `filtered` in that day, and the messages it `dropped` in that day, newest drop first, each with its `channel`, `preview`, `ticket` (`id` and `title`) when it was for one, its `thread` when the store has it, and `dropped.at` and `dropped.reason`, `channelGone` or `channelIgnored` |
| `PUT settings/<block>` with `{"value": …, "revision": n}` | Saves one block: `saved`, the block's new `revision`, `policy_changed` and `restarting`. `value` is the whole block, as `GET settings` holds it; a missing key takes its default |
| `POST executor/pause` with `{"paused": true}` or `false` | Pauses or resumes processing: `paused` |
| `POST setup/check` | Runs setup again by restarting dsh-hll-superagent: `restarting: true`. Refused when setup has nothing to fix |
| `POST policy-sync/<source id>` | Syncs that Source's allowed list now: `policy`, the Source's part as saved |
| `GET prompts`, `PUT prompts` with `{"config", "baseRevision"}` | Reads the prompt configuration: `current`, with its `revision` and `config`, `defaults`, `sections`, the team sections in the order Sessions read them, `skillName`, the pattern of a team skill's name, `builtin`, the names a team skill cannot take, and `skillPrefix`, which Sessions load a skill's name under. Or saves it: the new `revision` |
| `POST tickets/<id>/retry`, `POST tickets/<id>/stop` | Retries or stops a Ticket, as the panel does |

Health entries are grouped by responsibility:

| Entry | Reports |
| --- | --- |
| `runtime` | The application itself |
| `models` | Sessions waiting on a model-budget retry |
| `evals` | Unavailable Evals from the last hour with no later judgement or dismissal |
| `assessment`, `launch`, `delivery`, `relay`, `notice`, `reply` | Stored work described in [003 Execution](003-execution.md); delivery counts waiting work, while reply covers Channel messages |
| `worker` | Executor Session event handling; appears after its first failure |
| `github`, `gitlab`, `feishu`, `history` | Source polling and events, and Feishu's history recovery |
| `sync:<source id>` | Allowed-list synchronization |

A refusal has a status and `error`, its English text:

- 400: an invalid value (`issues`, each with its `path`), a failed account check (`setup`), a fixed refusal (`code` and `values`), or a body that is not JSON or is too large.
- 404: something that does not exist.
- 409: a stale revision.
- 500: anything else.

The blocks:

- `source:github`, `source:gitlab`, `source:feishu`: `{"enabled": true, "config": {…}}`. GitHub's config has `repository` and `cli`, and the switches `observeIssues`, `observePulls`, `observeComments` and `observeCi`, off by default, which receive every new Issue, new pull request and comment in the repository and the default branch's CI; GitLab's has `project` and `cli`, `pollSeconds`, `failuresBeforeError`, and the switches `observeIssues`, `observeMergeRequests`, `observeNotes` and `observePipelines`, off by default, which receive every new Issue, new merge request and note in the project and the default branch's pipeline; Feishu's has `cli`, `chats` as `[{"chatId": "oc_…", "name": "…", "listen": "mentions"}]` (or `"all"`), `directMessages`, and `otherChats` as `"none"` or `"mentions"`.
- `policy`: `{"rules": […], "sources": {"github": {"allowed": [{"id": "<login>"}], "bots": [{"id": "dependabot[bot]"}]}, "gitlab": {"allowed": [{"id": "<username>"}]}, "feishu": {"allowed": [{"id": "ou_…", "name": "…"}], "syncChat": "oc_…", "admission": {"oc_…": {"unlistedAddressed": "explicit"}}}}}`. `bots` lists the bots whose messages may become inferred candidates; GitLab has none. An `admission` row is keyed by chat id, `other` or `direct` for Feishu, by `issues`, `pulls`, `comments` or `ci` for GitHub, and by `issues`, `mergeRequests`, `notes` or `pipelines` for GitLab; an unset cell takes its default (see [002 Authorization](002-authorization.md)).
- `eval`: `mode`, `timeoutSeconds` and `model`.
- `executor`: `model`, `maxWorkers`, `directory`, `prepare` and `blockedCommands`. The processing pause is a setting of its own, `paused`, which `POST executor/pause` sets.

Changing a repository or CLI runs the corresponding setup check first. A failed check returns 400 with details in `setup`. A successful account change, or any save while setup is pending, returns `restarting: true`. The API is temporarily unavailable while the application restarts.

```sh
api=http://127.0.0.1:3082/hll-superagent/api
rev=$(curl -s -H 'x-hll-superagent-request: 1' $api/settings | jq '.sources[] | select(.id == "github") | .revision')
curl -s -X PUT -H 'x-hll-superagent-request: 1' -H 'content-type: application/json' $api/settings/source:github \
  -d "{\"value\": {\"enabled\": true, \"config\": {\"repository\": \"acme/widgets\", \"cli\": \"$HOME/.local/bin/gh-agent\"}}, \"revision\": $rev}"
```

A GitLab installation saves `source:gitlab` the same way, with `{"project": "acme/widgets", "cli": "$HOME/.local/bin/glab-agent"}` as its config.

## Setup checks

Setup uses the DeepSeek Harness subprocess service, as worker shells do. It removes environment variables whose names contain KEY, PASSWORD, SECRET or TOKEN.

Setup verifies the account of each Source that is set. For GitHub that is the repository and the agent's push access. For GitLab it is the agent account, read with `glab api user`, which must report an email address, and the project, read with `glab api projects/<project>`, where the account needs the Developer role in the project or its group; the project's `web_url` gives the instance's origin. For Feishu it is the bot. Setup then writes the worker environment, and checks that git reads the configuration it writes: the credential helper for github.com, or for the GitLab instance's origin. A Feishu setup failure disables only that Source while another Source works; a code host that fails stops setup.

The process environment that setup writes:

- **Command shims** in `<stateDir>/worker-bin`, first on `PATH`: `gh` runs the agent's GitHub CLI, `glab` its GitLab CLI and `lark-cli` the bot's CLI; blocked commands fail. The shim of a CLI whose Source is not set fails and says so. These four names cannot be blocked, and an entry of `glab` in the blocked commands, which an older list may hold, is ignored. A shim removes its own directory from `PATH` before it runs its target.
- **git configuration** in `<stateDir>/worker-gitconfig`: replaces the operator's global and system git configuration. With a GitHub account it selects the agent CLI as the github.com credential helper and rewrites the GitHub SSH addresses `git@github.com:` and `ssh://git@github.com/` to HTTPS. With a GitLab account it selects the agent's `glab` as the credential helper for the instance's origin, and rewrites the instance's SSH addresses `git@<host>:`, `ssh://git@<host>/` and the one GitLab names for the project in `ssh_url_to_repo` (which may carry another user or port, such as `ssh://git@<host>:2222/`) to its HTTP(S) root, so a clone in either form uses the agent account and not the operator's SSH keys. It defines Git LFS filters. Personal git settings such as an HTTP proxy do not apply. No commit identity is set here, git never prompts for credentials, and `GH_TOKEN`, `GITHUB_TOKEN`, `GITLAB_TOKEN`, `GITLAB_ACCESS_TOKEN` and `OAUTH_TOKEN` are removed.

  Only those spellings are rewritten. An SSH address of the instance in another spelling, such as a port GitLab does not report, is left as it is, and git then uses the operator's SSH keys for it: clone and fetch over HTTP(S), or in one of the forms above.

  With no GitHub account the file instead rewrites github.com's SSH addresses, `git@github.com:`, `ssh://git@github.com/`, `ssh://github.com/` and `github.com:`, to HTTPS, so git never reaches GitHub with the operator's SSH keys, and sends `https://github.com/` and those SSH addresses to `github.invalid` when they are pushed to, so a worker's git cannot push there by accident. A remote with an explicit `pushurl` escapes the second rule, which git does not apply to it, but not the first: its push goes to github.com over HTTPS with no credential helper and no prompt, and fails. This guards the usual spellings and is no boundary: an address with a port or another user, or credentials written into an address, are not stopped. Isolation takes a dedicated OS account.

A file in `worker-bin` or `worker-gitconfig` that dsh-hll-superagent did not write stops setup. A Ticket directory inside a git repository whose own configuration adds credentials fails the Ticket.

## Try it

From an allowed GitLab account, comment on an Issue or merge request of the project containing `@<agent login> <request>`; on GitHub, open an Issue or post a comment the same way. Within a polling interval (one minute by default), Overview should show a Ticket. The agent acknowledges the request, works in its own Session and directory, and delivers in the original conversation. For Feishu, mention the bot in a configured chat.

## Upgrade

1. Wait until no Executor is in the middle of a turn.
2. Back up `<stateDir>/orchestrator.sqlite`.
3. Run `git pull && pnpm install && pnpm build`.
4. Run `scripts/dsh-hll-superagent restart` and inspect its status.

A restart ends running Assignments and starts replacements with recovery notes. Team text and overridden prompt parts are retained; parts without overrides follow the new defaults. Review parts marked **Default updated** after upgrading.

A database migrated by a newer version cannot be opened by an older one. Rollback therefore requires the pre-upgrade backup. After upgrading DeepSeek Harness itself, restart the running instance so the panel loads matching artifacts.

### Agent presets

The worker and router presets move shell commands to the background after 5 seconds. A Session cannot load without its preset. Keep the `dsh-hll-superagent-worker` and `dsh-hll-superagent-router` rows in `cordis.patch.yml` while their Sessions are in use; otherwise resume fails with `agent-preset/not-found`.

## Troubleshooting

Setup problems appear on the overview with a link to the fix, in the panel's language; the log and the API show the English text below.

| Symptom | Cause and fix |
| --- | --- |
| `The agent GitHub CLI is not set.` | Set the agent's CLI on the GitHub card |
| `The agent GitHub CLI was not found.` | Set the wrapper's absolute path, or a command name on `PATH` |
| `The agent GitHub CLI cannot read its account` | Sign the wrapper in with `auth login` |
| `@… cannot read …` or `@… cannot push to …` | Give the agent account write access to the repository; on GitLab, the Developer role in the project or its group. For `cannot read`, also check the path of the repository or project |
| `The GitHub Source names no repository.` | Set the repository, `owner/name`, on the GitHub card |
| `The GitLab Source names no project.` | Set the project, `namespace/project`, on the GitLab card |
| `The agent GitLab CLI is not set.` | Set the agent's CLI on the GitLab card |
| `The agent GitLab CLI was not found.` | Set the wrapper's absolute path, or a command name on `PATH` |
| `The agent GitLab CLI cannot read its account` | Sign the wrapper in with `auth login` and a token with the `api` scope; the instance must also report an email address for the account |
| `Set the GitHub or the GitLab Source, not both: one installation works on one repository.` | Empty the repository and CLI of the GitHub Source, or the project and CLI of the GitLab Source |
| `Saving this would leave no Source set; an installation needs at least one.` | Set another Source first, then clear this one |
| A Ticket fails with `The prepare command failed: …` | The output names the cause, such as a wrong clone path; fix the command, then retry the Ticket |
| `git does not read the github.com credential configuration dsh-hll-superagent writes`, or the same without `github.com` | Install git 2.32 or later |
| A Ticket fails with `The git configuration of the repository in … sets …` | Remove the named credential or `http.*.extraheader` settings from the clone's `.git/config` |
| `… was not written by dsh-hll-superagent` | Move the named file out of `<stateDir>/worker-bin` or `<stateDir>/worker-gitconfig`, or choose another `stateDir` |
| A clone over SSH on a custom port uses the operator's SSH keys, or fails | Only `git@<host>:` and `ssh://git@<host>/` are rewritten to the agent account; clone over HTTP(S) or in one of those forms |
| A push fails with `Could not resolve host: github.invalid` | The installation has no GitHub account, so a push to the usual github.com addresses is sent there on purpose; push to the code host the installation works on |
| `The bot lark-cli allows user identities` | Point the Feishu Source at a bot-only configuration, as in Feishu bot above |
| `The bot lark-cli does not work.` or `The bot identity of app … is …` | Check the configuration's app id and secret |
| `The Feishu bot is not a member of the chat.` | Add the bot to the chat in the chat's settings; the next attempt succeeds |
| `The Source names no account`, a Source paused | The Source is on, but the installation has no account for it: set its account, or turn the Source off or disable its plugin entry. The GitHub Source shows this on a GitLab installation |
| `status` exits 2 | A part reports an error, which a restart does not fix: `errors` names each part, as listed under Management API, with its detail; each part clears its own entry once it works again |
| `status` exits 3 | Setup waits: `setup` says what is missing, and the overview links to the setting that fixes it |
| `status` exits 1 | The service does not run, runs twice, does not answer, or its runtime reports an error; the output and the newest log say which |
| `… timed out after 90 s`, `… was stopped by …`, `… exited with code …` or `… could not run: …` | A CLI failed without printing why; run the named program by hand as the operator's user to see its own message |
| The panel says dsh-hll-superagent is not answering | It is restarting, or did not start because of its configuration; the DeepSeek Harness log names the cause |
| `dsh-hll-superagent configuration has keys it does not use` (log) | Remove the named keys; the message says where each value lives now |
| The log says the plugin is incompatible with the running dsh | Install a DeepSeek Harness version within the `engines.dsh` range |
| The panel shows "Failed to load plugins" after a DeepSeek Harness upgrade | Restart the running instance |
| Nothing happens after a mention | Check that the author is on the Source's allowed list, the Source is on, and processing is not paused. On GitHub and GitLab, a mention added by editing the body of an Issue, or the description of a merge request, is not received; mention the agent in a comment or note |
