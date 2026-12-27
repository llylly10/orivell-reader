/**
 * Starts the local Neo4j used as the graph index, in the foreground.
 * Ctrl-C stops it. The data lives in .neo4j/neo4j-community-<version>/data and is
 * disposable — `npm run graph:sync` rebuilds all of it from Postgres.
 *
 * Why not `bin/neo4j console`: Neo4j's Windows launcher goes through a
 * PowerShell module that trips over duplicate environment variable names in
 * Git Bash ("An item with the same key has already been added"). Calling the
 * launcher jar directly is the same thing with fewer moving parts.
 */

import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { connect } from "node:net";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const base = join(root, ".neo4j");
const home = existsSync(base)
  ? readdirSync(base)
      .filter((d) => d.startsWith("neo4j-community-"))
      .map((d) => join(base, d))
      .find((d) => existsSync(join(d, "lib")))
  : null;

if (!home) {
  console.error(
    [
      "No local Neo4j found under .neo4j/.",
      "",
      "Download it once (Java 17 or 21 must be on PATH):",
      "  curl -L -o .neo4j/neo4j.zip https://dist.neo4j.org/neo4j-community-5.26.12-windows.zip",
      "  cd .neo4j && unzip neo4j.zip",
      "",
      "Then set the password before the first start:",
      '  java -cp "lib/*;plugins/*;conf" org.neo4j.server.startup.Neo4jAdminCommand dbms set-initial-password <password>',
      "",
      "Or point NEO4J_URI at a hosted instance (Neo4j Aura) instead.",
    ].join("\n")
  );
  process.exit(1);
}

function portOpen(port, host = "127.0.0.1") {
  return new Promise((done) => {
    const socket = connect({ port, host });
    socket.setTimeout(600);
    socket.once("connect", () => {
      socket.destroy();
      done(true);
    });
    socket.once("timeout", () => {
      socket.destroy();
      done(false);
    });
    socket.once("error", () => done(false));
  });
}

if (await portOpen(7687)) {
  console.log("Neo4j is already listening on 127.0.0.1:7687 — nothing to do.");
  console.log("Browser console: http://127.0.0.1:7474");
  process.exit(0);
}

console.log(`Starting ${home.split(/[\\/]/).pop()} — Ctrl-C to stop.`);
console.log("Browser console: http://127.0.0.1:7474\n");

const java = spawn("java", ["-cp", "lib/*;plugins/*;conf", "org.neo4j.server.startup.Neo4jCommand", "console"], {
  cwd: home,
  env: { ...process.env, NEO4J_HOME: home },
  stdio: "inherit",
});

java.on("exit", (code) => process.exit(code ?? 0));
process.on("SIGINT", () => {
  java.kill("SIGINT");
});
