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
