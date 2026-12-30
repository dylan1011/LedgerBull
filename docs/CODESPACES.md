# Run and verify LedgerBull in a GitHub Codespace

1. Open the repo on GitHub, then Code → Codespaces → Create codespace on main.
   Pick a 4-core / 16 GB machine. The dev container installs Java 21, Maven, Python 3.13,
   Docker, CMake and gRPC on first start (about 5-10 minutes).
2. Start everything in order: `tools/stack.sh up`
3. Check ports: `tools/stack.sh status`
4. Run the Phase 0-6 check: `tools/verify-all.sh`
5. After about 60 minutes of live data, run it again so the signal check sees `OK`, then
   `tools/verify-all.sh --disruptive` to prove signals fail closed when the feed stops.
6. Stop: `tools/stack.sh down`

Logs are in `logs/` (`tools/stack.sh logs signal`). Your original `scripts/` folder is gitignored;
copy it into the codespace if you also want to run `scripts/verify-phase5f.sh`.

## If the container was not rebuilt

If `java -version` shows something other than 21, or `command -v grpc_cpp_plugin` prints nothing,
the Codespace is on GitHub's default image. Fix it without a rebuild:

```bash
bash .devcontainer/post-create.sh
v=$(ls /usr/local/sdkman/candidates/java/ | grep '^21' | head -1)
[ -z "$v" ] && v=$(sdk list java | grep -oE '21\.[0-9.]+-tem' | head -1) && sdk install java "$v" <<< "y"
sdk default java "$v"
```

## Phase 12: container stack, backups, hosted demo

- Container stack: `tools/stack.sh down`, then `tools/deploy.sh up` (first build takes 10-15 minutes),
  then `tools/deploy.sh verify`. Stop with `tools/deploy.sh down`. Do not run both stacks at once.
- Backup drill (dev stack running): `tools/verify-all.sh --skip-build --backup`.
- Manual backup and restore: `tools/backup.sh`, then `tools/restore.sh latest --yes`.
- Hosted demo: on vercel.com choose Add New, Project, import the GitHub repo, set Root Directory to
  `frontend`, keep the Next.js defaults, Deploy. No environment variables are needed. Put the
  Vercel URL in the repo's About section (Website field).
